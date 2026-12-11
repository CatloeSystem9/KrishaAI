/**
 * Self-Learning Capabilities Verification Suite
 * Tests universal verifiers, implicit feedback, reflective consolidation,
 * UCB1 bandit strategy selection + Wilson calibration, and safe skill promotion.
 */
import assert from 'node:assert/strict';
import {
  EpisodeLogger,
  buildEpisodeRecord,
  buildImplicitFeedback,
  LearningStore,
  LearningToLearn,
  LearningOrchestrator,
  ProblemSolver,
  ReflectiveConsolidator,
  SkillPromotionGate,
} from '../src/agent/learning';
import { hybridSimilarity, similarity } from '../src/agent/memory/similarity';
import { ToolRegistry } from '../src/agent/toolRegistry';
import { selectToolForCapability } from '../src/agent/toolSelector';
import { AgentCore } from '../src/agent/agentCore';
import { AgentEventBus } from '../src/agent/events';
import { TaskStore } from '../src/agent/taskState';
import type { EpisodeSink } from '../src/agent/learning';
import type {
  AcquiredConcept,
  LearnedWorkflow,
} from '../src/agent/learning/learningTypes';
import type { StorageAdapter } from '../src/agent/taskState';
import { fail, ok } from '../src/agent/types';
import type { AgentGoal, AgentPlan, AgentTask, PlanStep } from '../src/agent/types';

function createMemoryStorage(): StorageAdapter {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

function createMemorySink(): EpisodeSink {
  const lines: string[] = [];
  return {
    append: (line: string) => {
      lines.push(line.trimEnd());
    },
    readLines: () => [...lines],
  };
}

function makeTask(
  id: string,
  rawInput: string,
  status: AgentTask['status'],
  toolName: string,
  error?: string
): AgentTask {
  const now = Date.now();
  return {
    id,
    goal: {
      id: `goal_${id}`,
      rawInput,
      intent: 'general',
      createdAt: now - 500,
    },
    status,
    createdAt: now - 500,
    updatedAt: now,
    completedAt: now,
    error,
    plan: {
      id: `plan_${id}`,
      goalId: `goal_${id}`,
      createdAt: now - 400,
      steps: [
        {
          id: `step_${id}_1`,
          order: 1,
          toolName,
          description: rawInput,
          input: {},
          status: status === 'completed' ? 'completed' : 'failed',
        },
      ],
    },
  };
}

let passed = 0;
function check(cond: boolean, label: string): void {
  assert.ok(cond, label);
  console.log(`  ✓ ${label}`);
  passed += 1;
}

async function run(): Promise<void> {
  console.log('\nTest 1 — Universal Verifiers & Implicit Feedback');
  const sink = createMemorySink();
  const logger = new EpisodeLogger(sink);

  const fileTask = makeTask('ep_1', 'Archive old installers in Downloads', 'completed', 'fs.move');
  const ep1 = buildEpisodeRecord(fileTask, undefined, {
    verifier: { domain: 'file', method: 'checksum_exists', verified: true },
    implicitFeedback: buildImplicitFeedback('accepted'),
  });
  logger.record(ep1);

  const cmdTask = makeTask('ep_2', 'Archive installers in Downloads folder', 'completed', 'fs.move');
  const ep2 = buildEpisodeRecord(cmdTask, undefined, {
    verifier: { domain: 'file', method: 'checksum_exists', verified: true },
    implicitFeedback: buildImplicitFeedback('accepted'),
  });
  logger.record(ep2);

  const failTask1 = makeTask('ep_3', 'Click submit button in settings', 'failed', 'computer.click', 'Element not found');
  logger.record(
    buildEpisodeRecord(failTask1, undefined, {
      implicitFeedback: buildImplicitFeedback('corrected'),
    })
  );

  const failTask2 = makeTask('ep_4', 'Click submit button in settings dialog', 'failed', 'computer.click', 'Element not found');
  logger.record(
    buildEpisodeRecord(failTask2, undefined, {
      implicitFeedback: buildImplicitFeedback('safety_stopped'),
    })
  );

  // Transient network failure should be ignored by consolidator
  const netTask1 = makeTask('ep_5', 'Fetch weather', 'failed', 'web.fetch', 'ETIMEDOUT network error');
  logger.record(buildEpisodeRecord(netTask1));
  const netTask2 = makeTask('ep_6', 'Fetch weather', 'failed', 'web.fetch', 'ETIMEDOUT network error');
  logger.record(buildEpisodeRecord(netTask2));

  const allEps = logger.readAll();
  check(allEps.length === 6, 'all 6 episodes persisted and readable');
  check(allEps[0].verified === true && allEps[0].domain === 'file', 'universal file verifier marks episode verified');
  check(allEps[0].implicitFeedback?.reward === 1.0, 'accepted implicit feedback has reward +1.0');
  check(allEps[3].implicitFeedback?.reward === -1.0, 'safety_stopped implicit feedback has reward -1.0');

  console.log('\nTest 2 — Reflective Consolidation & Stale Pruning');
  const store = new LearningStore(createMemoryStorage());
  const oldTime = Date.now() - 40 * 24 * 60 * 60 * 1000;
  const staleConcept: AcquiredConcept = {
    id: 'c_stale',
    label: 'OldBrokenRule',
    normalizedLabel: 'oldbrokenrule',
    definition: 'outdated rule',
    category: 'fact',
    confidence: 0.2,
    sources: ['task_outcome'],
    provenance: [{ source: 'task_outcome', summary: 'old', recordedAt: oldTime, rawText: 'oldbrokenrule' }],
    contradictions: [{ id: 'x1', conflictingDefinition: 'new rule', source: 'correction', recordedAt: oldTime, resolved: false }],
    relatedConceptIds: [],
    version: 1,
    createdAt: oldTime,
    updatedAt: oldTime,
  };
  const strongConcept: AcquiredConcept = {
    ...staleConcept,
    id: 'c_strong',
    label: 'TrustedRule',
    normalizedLabel: 'trustedrule',
    confidence: 0.9,
    contradictions: [],
  };
  store.saveConcept(staleConcept);
  store.saveConcept(strongConcept);

  const consolidator = new ReflectiveConsolidator();
  const report = await consolidator.consolidate(logger, store, { minClusterSize: 2 });
  check(report.inspectedEpisodes === 6, 'consolidated 6 episodes');
  check(report.lessons.some((l) => l.kind === 'verified_pattern' && l.route === 'fs.move'), 'synthesized verified_pattern lesson for fs.move');
  check(report.lessons.some((l) => l.kind === 'failure_pattern' && l.route === 'computer.click'), 'synthesized failure_pattern lesson for computer.click');
  check(!report.lessons.some((l) => l.route === 'web.fetch'), 'transient network errors did not create false failure lesson');
  check(report.revisionsFlagged === 1, 'flagged 1 revision requirement from failure cluster');
  check(report.staleConceptsPruned === 1, 'pruned 1 stale contradicted low-confidence concept');
  check(store.getConcept('c_strong') !== undefined, 'kept high-confidence concept intact');

  console.log('\nTest 3 — Bandit Strategy Selection & Confidence Calibration');
  const l2l = new LearningToLearn();
  for (let i = 0; i < 6; i++) l2l.trackAttempt('dom_action', 'tool_result', true, 'c_browser', store);
  for (let i = 0; i < 4; i++) l2l.trackAttempt('vision_click', 'tool_result', i === 0, 'c_browser', store);

  const untriedChoice = l2l.selectBestStrategy('tool_result', store, ['dom_action', 'vision_click', 'keyboard_shortcut']);
  check(untriedChoice === 'keyboard_shortcut', 'explores untried strategy first');

  const exploitedChoice = l2l.selectBestStrategy('tool_result', store, ['dom_action', 'vision_click']);
  check(exploitedChoice === 'dom_action', 'selects higher-UCB proven strategy after exploration');

  const domConf = l2l.getCalibratedConfidence('dom_action', 'tool_result', store);
  const visConf = l2l.getCalibratedConfidence('vision_click', 'tool_result', store);
  check(domConf.lowerBound >= 0.55 && domConf.shouldConfirm === false, 'high-success strategy calibrated as confident');
  check(visConf.lowerBound < 0.55 && visConf.shouldConfirm === true, 'low-success strategy calibrated to require confirmation');

  console.log('\nTest 4 — Safe Skill Promotion Gate & Regression Guard');
  const gate = new SkillPromotionGate();
  const baseWorkflow: LearnedWorkflow = {
    id: 'wf_archive',
    name: 'Archive Downloads',
    trigger: { goalPattern: 'archive old installers', requiredCapabilities: ['fs'], domains: ['filesystem'] },
    steps: [{ order: 1, toolName: 'fs.move', capability: 'fs', inputTemplate: { from: 'Downloads' } }],
    corrections: [],
    evidence: [],
    confidence: 0.85,
    status: 'active',
    version: 1,
    versionHistory: [],
    usage: { totalUses: 4, successfulUses: 4, failedUses: 0 },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  // Blocked by safety_stopped episode
  const blockedRes = await gate.evaluateAndPromote(baseWorkflow, store, {
    recentEpisodes: [
      buildEpisodeRecord(makeTask('ep_s', 'move', 'failed', 'fs.move'), undefined, {
        implicitFeedback: buildImplicitFeedback('safety_stopped'),
      }),
    ],
  });
  check(blockedRes.promoted === false, 'promotion blocked when recent safety_stopped exists');

  // Blocked by failing sandboxCheck
  const sandboxFail = await gate.evaluateAndPromote(baseWorkflow, store, {
    sandboxCheck: async () => ({ passed: false, reason: 'dry-run assertion failed' }),
  });
  check(sandboxFail.promoted === false, 'promotion blocked when sandbox check fails');

  // Promoted when all gates pass
  const promoRes = await gate.evaluateAndPromote(baseWorkflow, store, {
    sandboxCheck: async () => ({ passed: true }),
    recentEpisodes: [ep1, ep2],
  });
  check(promoRes.promoted === true && promoRes.skill !== undefined, 'workflow promoted to verified AcquiredSkill');

  // Regression guard demotes skill when post-promotion episodes fail
  const regressed = gate.checkRegression(
    promoRes.skill!.id,
    'fs.move',
    [
      buildEpisodeRecord(makeTask('ep_r1', 'move', 'failed', 'fs.move', 'Permission denied')),
      buildEpisodeRecord(makeTask('ep_r2', 'move', 'failed', 'fs.move', 'Permission denied')),
    ],
    store
  );
  check(regressed.regressed === true && regressed.demoted === true, 'regression guard demoted failing skill');
  check(store.getSkill(promoRes.skill!.id)?.masteryStatus === 'unverified', 'demoted skill marked unverified in store');

  console.log('\nTest 5 — Hybrid Semantic + Structural Retrieval');
  const rawSim = similarity('clean up my downloads', 'archive old installers in downloads');
  const hybSim = hybridSimilarity(
    'clean up my downloads',
    'archive old installers in downloads',
    ['filesystem'],
    ['filesystem']
  );
  check(hybSim > rawSim && hybSim >= 0.35, `hybridSimilarity (${hybSim.toFixed(2)}) > raw similarity (${rawSim.toFixed(2)})`);

  console.log('\nTest 6 — Bandit Tool Selection in selectToolForCapability');
  const reg = new ToolRegistry();
  reg.register({
    name: 'fs.legacy_copy',
    description: 'Legacy copy',
    category: 'test',
    capabilities: ['file.archive'],
    riskLevel: 'low',
    cost: 'free',
    reliability: 0.8,
    execute: async () => ok({ output: { verified: true } }),
  });
  reg.register({
    name: 'fs.smart_archive',
    description: 'Smart archive',
    category: 'test',
    capabilities: ['file.archive'],
    riskLevel: 'low',
    cost: 'cheap',
    reliability: 0.9,
    execute: async () => ok({ output: { verified: true } }),
  });
  const sel = selectToolForCapability(reg, 'file.archive', (_cap, cands) =>
    cands.includes('fs.smart_archive') ? 'fs.smart_archive' : cands[0]
  );
  check(sel?.tool.name === 'fs.smart_archive', 'selectToolForCapability respects bandit strategySelector');

  console.log('\nTest 7 — AgentCore End-to-End Verifier + Implicit Feedback');
  const coreSink = createMemorySink();
  const coreLogger = new EpisodeLogger(coreSink);
  const coreBus = new AgentEventBus();
  const coreTaskStore = new TaskStore(createMemoryStorage());
  const core = new AgentCore({
    registry: reg,
    events: coreBus,
    store: coreTaskStore,
    episodeLogger: coreLogger,
    strategySelector: (_cap, cands) =>
      cands.includes('fs.smart_archive') ? 'fs.smart_archive' : cands[0],
    planner: {
      makePlan: (goal: AgentGoal): AgentPlan => ({
        goal,
        createdAt: Date.now(),
        revision: 1,
        steps: [
          {
            id: 's1',
            toolName: 'fs.legacy_copy',
            capability: 'file.archive',
            description: goal.rawInput,
            input: {},
            status: 'pending',
            attempts: 0,
          },
        ],
      }),
      proposeAlternative: () => null,
    },
  });
  const finished = await core.submit('archive installers');
  check(finished.status === 'completed', 'AgentCore completed task via bandit-selected tool');
  const coreEps = coreLogger.readAll();
  check(coreEps.length === 1 && coreEps[0].verified === true && coreEps[0].domain === 'file', 'AgentCore inferred file domain verifier from verified tool output');

  console.log('\nTest 8 — Real Learning Proof & Human-Like Problem Solving');
  // 8a. Consolidated lessons are persisted in LearningStore and retrieved into reasoning
  const orch = new LearningOrchestrator({ storage: createMemoryStorage() });
  const cSink = createMemorySink();
  const cLog = new EpisodeLogger(cSink);
  cLog.record(
    buildEpisodeRecord(makeTask('ep_c1', 'Deploy app with bun', 'completed', 'cmd.bun'), undefined, {
      verifier: { domain: 'command', method: 'exit_code', verified: true },
    })
  );
  cLog.record(
    buildEpisodeRecord(makeTask('ep_c2', 'Deploy app with bun build', 'completed', 'cmd.bun'), undefined, {
      verifier: { domain: 'command', method: 'exit_code', verified: true },
    })
  );
  await new ReflectiveConsolidator().consolidate(cLog, orch.store, { minClusterSize: 2 });
  const reasoned = orch.buildReasoningContext('Deploy app with bun');
  check(
    reasoned.concepts.some((c) => c.label.includes('cmd.bun')) && reasoned.formatted.includes('cmd.bun'),
    'consolidated lesson persisted and retrieved into Agent reasoning context'
  );

  // 8b. Causal failure diagnosis -> recovery -> recalls fix from memory next time
  const solver = new ProblemSolver();
  const solveReg = new ToolRegistry();
  solveReg.register({
    name: 'ui.click_menu',
    description: 'Click UI menu',
    category: 'computer',
    capabilities: ['app.open_palette'],
    riskLevel: 'low',
    reliability: 0.9,
    execute: async () => fail('Element not found in window', { retryable: false }),
  });
  solveReg.register({
    name: 'ui.shortcut_menu',
    description: 'Open via keyboard shortcut',
    category: 'computer',
    capabilities: ['app.open_palette'],
    riskLevel: 'low',
    reliability: 0.85,
    execute: async () => ok({ output: { verified: true } }),
  });

  const solveStore = new LearningStore(createMemoryStorage());
  const solveBus = new AgentEventBus();
  const solveCore = new AgentCore({
    registry: solveReg,
    events: solveBus,
    store: new TaskStore(createMemoryStorage()),
    adaptiveFallback: (step, err, excluded) => {
      const r = solver.proposeAlternative(step, err, solveReg, solveStore, excluded);
      return r ? { step: r.step, hypothesis: r.diagnosis.hypothesis, fromMemory: r.fromMemory } : null;
    },
    onAdaptiveSuccess: (failedTool, err, winningTool) => {
      solver.recordRecoverySuccess(failedTool, err, winningTool, solveStore);
    },
    planner: {
      makePlan: (goal: AgentGoal): AgentPlan => ({
        goal,
        createdAt: Date.now(),
        revision: 1,
        steps: [
          {
            id: 's_ui',
            toolName: 'ui.click_menu',
            capability: 'app.open_palette',
            description: goal.rawInput,
            input: {},
            status: 'pending',
            attempts: 0,
          },
        ],
      }),
      proposeAlternative: () => null,
    },
  });

  const solvedTask = await solveCore.submit('open command palette');
  check(solvedTask.status === 'completed', 'diagnosed failure and recovered via sibling tool');
  check(solveStore.getAllCorrections().length === 1, 'recorded causal recovery fix into LearningStore');

  // Next encounter recalls the fix from memory immediately
  const recalled = solver.proposeAlternative(
    {
      id: 's_next',
      toolName: 'ui.click_menu',
      capability: 'app.open_palette',
      description: 'open palette',
      input: {},
      status: 'pending',
      attempts: 0,
    },
    'Element not found in window',
    solveReg,
    solveStore
  );
  check(recalled !== null && recalled.fromMemory === true && recalled.step.toolName === 'ui.shortcut_menu', 'recalled winning fix from memory on second encounter');

  // 8c. Analogical transfer to paraphrased goal
  const analog = solver.findAnalogicalWorkflow('tidy up my downloads directory', [baseWorkflow], reg);
  check(analog !== null && analog.workflow.id === 'wf_archive', 'analogical transfer matched paraphrased goal');

  console.log(`\nSelf-learning test results: ${passed} passed, 0 failed\n`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
