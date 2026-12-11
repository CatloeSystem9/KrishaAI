/**
 * Agent bridge (Phase 1) — the only place the Agent Core touches the existing app.
 *
 * The App registers host callbacks (the same setters it already uses for its
 * action cards); the bridge applies declarative UiEffects emitted by tool
 * results onto those existing mechanisms. No UI components are modified.
 */
import type { AgentTask, ToolPermission, ToolRiskLevel, UiEffect } from './types';
import type { AgentEvent } from './events';
import { AgentEventBus } from './events';
import { ToolRegistry } from './toolRegistry';
import { TaskStore, localStorageAdapter } from './taskState';
import { AgentCore } from './agentCore';
import { PermissionManager, RISK_ORDER } from './permissions';
import { PermissionConfirmationManager, PERMISSION_RISK } from './permissionConfirmation';
import { createBrowserTools } from './browserTools';
import { createScreenTools } from './vision/screenTools';
import { ScreenObserver } from './vision/screenObserver';
import { BrowserCaptureSource } from './vision/browserCapture';
import { LiveScreenWatcher } from './vision/liveWatcher';
import { ScreenUnderstandingService } from './vision/screenUnderstanding';
import { AmbientScreenGlance } from './vision/ambientGlance';
import { createLivePerceptionTools } from './vision/liveTools';
import { isMultiStepRequest, isScreenIntent, isMouseIntent, isKeyboardIntent, isSystemIntent, isResearchIntent, isSpreadsheetIntent, isPresentationIntent, isCodeReviewIntent, isComputerAchieveRequest, splitIntoClauses, classifyStep, HeuristicPlanner } from './planner';
import { createOfficeTools } from './office/officeTools';
import { createCodeReviewTools } from './codeReview/codeReviewTools';
import { LearningService } from './learning/learningService';
import { EpisodeLogger, createFetchEpisodeLogger } from './learning/episodeLog';
import { WorkflowAwarePlanner } from './learning/workflowPlanner';
import { LearningOrchestrator } from './learning/learningOrchestrator';
import { SkillPromotionGate } from './learning/skillPromotionGate';
import { ProblemSolver } from './learning/problemSolver';
import { SkillEngine, SkillAwarePlanner, createSkillTools } from './skills';
import { getMemoryService } from './memory/memoryService';
import { ConsolidationEngine } from './memory/consolidation';
import { ComputerControlService } from './computer/computerControl';
import { PowerShellMouseBackend } from './computer/powerShellMouse';
import { createMouseTools } from './computer/mouseTools';
import { KeyboardControlService } from './computer/keyboardControl';
import { PowerShellKeyboardBackend } from './computer/powerShellKeyboard';
import { createKeyboardTools } from './computer/keyboardTools';
import { ComputerUseAgent } from './computerUse/computerUseAgent';
import { createComputerUseTools } from './computerUse/computerUseTools';
import {
  createComputerAchieveTool,
  createKrishaDriver,
  createKrishaVisionCall,
  isScreenGoal,
} from './computerUseGoal';
import { AdaptiveObserver } from './observation/adaptiveObserver';
import { BrowserAgent } from './browser/browserAgent';
import { MultimodalService } from './multimodal/multimodalService';
import { ProactiveService } from './proactive/proactiveService';
import { PlanEngine } from './planning';
import { ContextEngine } from './context/index';
import { KnowledgeGraphFacade } from './knowledge/index';
import { SemanticIntelligence, semanticGraphSource } from './semantic/index';
import { ResearchService } from './research';
import { HttpResearchBackend } from './research/researchBackends';
import { createResearchTools } from './research/researchTools';
import {
  CachedClassifier,
  createDefaultModelRegistry,
  createRoutingTools,
  getPerformanceTelemetry,
  ModelRouter,
} from './routing';
import { EmergencyStop, SafetyAuditLog, SafetyGate, ScopedPermissionManager, createSafetyTools, type SafetyToolsDeps } from './safety';
import { LongRunManager, createLongRunTools } from './longrun';
import { CapabilityCatalog, createCapabilityTools, SpecialistCatalogSource, PublicApisCatalogSource } from './capabilities';
import { ProjectEngine, HttpProjectFs, createProjectTools } from './projects';
import { GoalEngine, createGoalTools } from './goals';
import { createReminderTools } from './reminders/reminderTools';
import { HttpBrowserBackend } from './browser/httpBrowser';
import { createBrowserTools as createBrowserAgentTools } from './browser/browserTools';
import { FilesystemService, ApplicationService } from './system/systemServices';
import { HttpFsBackend, HttpAppBackend } from './system/httpSystem';
import { createSystemTools } from './system/systemTools';
import { DiagnosticsService, createDiagnosticTools } from './diagnostics';
import { createProcessMonitorTools } from './processmonitor/tools';
import { createMalwareDetectTools } from './malwaredetect/tools';
import { createSecurityIntelTools } from './securityintel/tools';
import { createGlobeTools } from './globeTools';

export interface AgentHost {
  applyWebAction(action: import('../types').WebAction): void;
  applyAppAction(action: import('../types').LaptopAppAction): void;
  applyFileAction(action: import('../types').LocalFileAction): void;
  applyMapsAction(action: import('../types').MapsLocationAction): void;
  applyViewerFile(file: import('../utils/fileSystemAccess').LocalIndexedFile): void;
  applyGlobeAction(action: import('../types').GlobeAction): void;
  openModal(modal: import('../types').ActiveModal): void;
  setPose(pose: string): void;
  applyScreenVisionAction?(action: import('../types').ScreenVisionAction): void;
  /** A restrained, local screen-awareness offer (never raw screen text). */
  offerAmbientGlance?(offer: import('./vision/ambientGlance').AmbientGlanceOffer): void;
}

export interface AgentSystem {
  core: AgentCore;
  bus: AgentEventBus;
  registry: ToolRegistry;
  /** Permission registry shared by the core and tools (Phase 3). Optional so lightweight test harnesses can omit it. */
  permissions?: PermissionManager;
  /** Interactive permission-confirmation manager (Phase 18 UI). Gates sensitive actions on an operator decision. */
  permissionConfirmation?: PermissionConfirmationManager;
  /** Screen observation service (Phase 4). */
  screenObserver?: ScreenObserver;
  /** Live Screen Perception — adaptive watcher + local SPF-screened understanding. */
  liveWatcher?: LiveScreenWatcher;
  screenUnderstanding?: ScreenUnderstandingService;
  /** Low-frequency, opt-in background screen awareness. */
  ambientGlance?: AmbientScreenGlance;
  /** Adaptive observation layer (Phase 13). */
  adaptiveObserver?: AdaptiveObserver;
  /** Keyboard control service (Phase 6). */
  keyboardControl?: KeyboardControlService;
  /** Learning + workflow acquisition service (Phase 12). */
  learning?: LearningService;
  /** Krix Learning Mechanism — concept, experience, correction, skill & Academy orchestrator. */
  learningOrchestrator?: LearningOrchestrator;
  /** Learned Skills v1 — validated reusable-capability engine. */
  skills?: SkillEngine;
  /** Project Awareness v1 — read-only understanding of approved projects. */
  projects?: ProjectEngine;
  /** Goal Continuity v1 — persistent user objectives across sessions. */
  goals?: GoalEngine;
  /** Multimodal intelligence service (Phase 14). */
  multimodal?: MultimodalService;
  /** Proactive intelligence service (Phase 15). */
  proactive?: ProactiveService;
  /** Hierarchical planning engine (Phase 16). */
  planning?: PlanEngine;
  /** Context Engine v1 — local-first, cache-first, network-last context selection. */
  contextEngine?: ContextEngine;
  /** Knowledge Graph v1 — bounded relationship store complementing memory. */
  knowledgeGraph?: KnowledgeGraphFacade;
  /** Semantic Intelligence v1 — bounded local semantic expansion layer. */
  semantic?: SemanticIntelligence;
  /** Memory Consolidation v1 — bounded event-driven durable-knowledge engine. */
  consolidation?: ConsolidationEngine;
  /** Deep research intelligence service (additional capability, outside the numbered roadmap). */
  research?: ResearchService;
  /** Model routing (Phase 17) — decision-only router over the model registry. */
  modelRouter?: ModelRouter;
  /** Passive performance telemetry (Phase 17). */
  performance?: ReturnType<typeof getPerformanceTelemetry>;
  /** Safety + permission hardening (Phase 18). E5 M1: the host handle holds
   *  NO deactivation authority — recovery runs exclusively through the
   *  operator recovery CLI with the recovery credential. */
  safety?: {
    gate: SafetyGate;
    scoped: ScopedPermissionManager;
    audit: SafetyAuditLog;
    emergencyStop: EmergencyStop;
    /** Emergency stop: cancel tasks, revoke temporary grants, block side effects. */
    emergencyStopNow: (reason: string) => void;
    /** Emergency stop: clear the local stop so permission-checked work can continue. Server-side stop (E5 M1) still requires the operator recovery CLI. */
    emergencyStopDeactivate: (reason: string) => void;
  };
  /** Long-run autonomy (Phase 19) — persistent bounded task sessions. */
  longRun?: LongRunManager;
  /** Capability catalog (Phase 20) — lazy metadata-driven discovery. */
  capabilities?: CapabilityCatalog;
  /** Self-Diagnostics v1 — runtime health and failure awareness service. */
  diagnostics?: DiagnosticsService;
  detach: () => void;
}

/** Create the agent system and register the browser-backed tools. */
export function createAgentSystem(host: AgentHost): AgentSystem {
  const bus = new AgentEventBus();
  const registry = new ToolRegistry(bus);
  const store = new TaskStore();
  const permissions = new PermissionManager();
  permissions.grant('screen.observation');
  // The server keeps its session permissions in memory: re-establish the
  // read-only observation grant there too, so the server's authoritative
  // boundary agrees with the client instead of refusing every screen read.
  void mirrorScreenObservation();

  // Learning + workflow acquisition (Phase 12): learns from task outcomes and
  // user corrections on the shared event bus; learned workflows are reuse
  // suggestions layered under the existing planner — no second planning loop.
  const learning = new LearningService({
    registry,
    events: bus,
    memory: getMemoryService(),
    taskResolver: (taskId) => store.get(taskId),
  });
  // Advanced planning (Phase 16): hierarchical plan derivation + validation,
  // node lifecycle tracking and BOUNDED replanning. Event-driven and idle
  // between tasks — no polling, no second agent loop; the Agent Core remains
  // the single executor. Memory recall feeds replanning context only.
  const planning = new PlanEngine({
    registry,
    events: bus,
    permissions,
    memory: getMemoryService(),
  });
  // Knowledge Graph v1: bounded relationship store that COMPLEMENTS memory —
  // memory keeps information, the graph keeps how it is connected. Lazy-loaded
  // (no I/O at construction), persisted via the same StorageAdapter
  // convention, deterministic extraction on bus events only.
  const knowledgeGraph = new KnowledgeGraphFacade({ storage: localStorageAdapter });
  // Semantic Intelligence v1: lightweight LOCAL semantic expansion layered
  // UNDER the deterministic relevance stack — exact match first, then
  // bounded alias/graph/learned expansion through the existing Context
  // Engine pipeline. Fully offline by default; the Knowledge Graph acts as
  // one bounded, confidence-filtered expansion source.
  const semantic = new SemanticIntelligence({
    graphSource: semanticGraphSource(knowledgeGraph),
  });
  // Context Engine v1: local-first, cache-first, network-last context
  // selection over the existing memory + task state. Event-driven only
  // (USER_MESSAGE → context package, TASK_COMPLETED → post-result caching),
  // bounded caches, zero new dependencies — it never polls and never
  // replaces the Agent Core or the Phase 2 memory service. The knowledge
  // graph is wired as ONE more targeted source; its statements flow through
  // the existing relevance + budget pipeline like every other source.
  const contextEngine = new ContextEngine({
    memory: getMemoryService(),
    taskStore: store,
    cacheStorage: localStorageAdapter,
    knowledge: { query: (input, limit) => knowledgeGraph.queryStatements(input, limit) },
    semantic,
  });
  // Memory Consolidation v1: bounded, event-driven durable-knowledge engine
  // layered UNDER the existing memory + graph write paths. MemoryService
  // stays the only memory writer (its safety rules remain authoritative);
  // the engine only DECIDES what deserves to persist and observes the same
  // pre-existing bus events as the Knowledge Indexer — no polling.
  const consolidation = new ConsolidationEngine({
    memory: getMemoryService(),
    knowledge: knowledgeGraph.graph,
    semantic,
    storage: localStorageAdapter,
    getTask: (id) => store.get(id),
  });
  // Learned Skills v1: the VALIDATED tier above Phase 12 workflow candidates.
  // Skills are learned only from genuinely verified task executions (honest
  // goal-level verification), validated deterministically, matched through
  // the existing Semantic Intelligence layer, and reused ONLY as normal plans
  // that run through the Agent Core + ToolRegistry + Phase 18 SafetyGate.
  const skills = new SkillEngine({
    registry,
    events: bus,
    storage: localStorageAdapter,
    semantic,
    knowledgeGraph,
    memory: getMemoryService(),
    permissions,
    taskResolver: (taskId) => store.get(taskId),
  });
  const learningOrchestrator = new LearningOrchestrator({
    storage: localStorageAdapter,
    semantic,
    knowledgeGraph,
    taskResolver: (taskId) => store.get(taskId),
  });
  const problemSolver = new ProblemSolver();
  const planner = new SkillAwarePlanner(new WorkflowAwarePlanner(new HeuristicPlanner(), learning), skills);
  const core = new AgentCore({
    registry,
    events: bus,
    store,
    permissions,
    planner,
    planning,
    // Intelligence Loop v1: the task consumes the Context Engine package that
    // the USER_MESSAGE listener already built (zero extra computation) — its
    // memories/knowledge are attached to the task before planning, so tools
    // receive relevantMemories and the cycle is traceable end to end.
    contextProvider: (input, taskId) => contextEngine.getTaskContext(taskId) ?? contextEngine.buildContext({ input, taskId, now: Date.now() }),
    learningProvider: (input) => learningOrchestrator.buildReasoningContext(input),
    // Durable episode log: browser sends each finished task to the loopback
    // server route, which appends it to .krisha/episodes.jsonl (append-only,
    // rotated at ~5 MB). Best-effort — never breaks task flow.
    episodeLogger: new EpisodeLogger(createFetchEpisodeLogger('/api/krisha/episode')),
    strategySelector: (_capability, candidates) =>
      learningOrchestrator.learningToLearn.selectBestStrategy(
        'tool_result',
        learningOrchestrator.store,
        candidates
      ),
    adaptiveFallback: (step, error, excluded) => {
      const res = problemSolver.proposeAlternative(
        step,
        error,
        registry,
        learningOrchestrator.store,
        excluded
      );
      return res
        ? {
            step: res.step,
            hypothesis: res.diagnosis.hypothesis,
            fromMemory: res.fromMemory,
          }
        : null;
    },
    onAdaptiveSuccess: (failedTool, error, winningTool) => {
      problemSolver.recordRecoverySuccess(
        failedTool,
        error,
        winningTool,
        learningOrchestrator.store
      );
    },
  });

  registry.registerAll(createBrowserTools());
  registry.registerAll(createGlobeTools());
  // Planner fallback (Phase 1) made real: unclassifiable clauses become
  // system.note steps; system.note is already registered via createBrowserTools() above.

  // Screen vision (Phase 4): native Screen Capture API, gated by the
  // 'screen.observation' permission (default-deny).
  const captureSource = new BrowserCaptureSource();
  const screenObserver = new ScreenObserver({
    captureSource,
    events: bus,
    permissions,
  });
  registry.registerAll(createScreenTools(screenObserver));

  // Live Screen Perception: adaptive lightweight watching over the SAME
  // capture stream (signature-only probes, no continuous AI) + local WinRT
  // OCR understanding via the SPF-screened /api/screen/understand route.
  // Both require 'screen.observation' (default-deny); the watcher stops with
  // an emergency stop; understanding lines are screened again on this side.
  const liveWatcher = new LiveScreenWatcher({ captureSource, events: bus, permissions });
  const screenUnderstanding = new ScreenUnderstandingService({
    watcher: liveWatcher,
    observer: screenObserver,
    events: bus,
    permissions,
  });
  screenUnderstanding.attach();
  registry.registerAll(createLivePerceptionTools(liveWatcher, screenUnderstanding));
  const ambientGlance = new AmbientScreenGlance({
    observer: screenObserver,
    understanding: screenUnderstanding,
    // The coordinator itself never speaks, sends a message, or repeats OCR
    // text; it only forwards a bounded offer for the host to display.
    onOffer: (offer) => host.offerAmbientGlance?.(offer),
  });

  // Adaptive observation (Phase 13): event/task-driven scheduling ON TOP of
  // the Phase 4 observer — decides when/how/whether to look at the screen.
  // Budget-bounded, region-aware, no polling loop; respects the same
  // 'screen.observation' permission through the underlying observer.
  const adaptiveObserver = new AdaptiveObserver({ screenObserver, events: bus });

  // Mouse/cursor control (Phase 5): PowerShell backend via the local server,
  // gated by the 'mouse.control' permission (default-deny). Verification
  // flows through the same screen observer.
  const mouseBackend = new PowerShellMouseBackend();
  const computerControl = new ComputerControlService({
    backend: mouseBackend,
    observer: screenObserver,
    events: bus,
    permissions,
  });
  registry.registerAll(createMouseTools(computerControl));

  // Keyboard control (Phase 6): PowerShell/SendInput backend via the local
  // server, gated by the 'keyboard.control' permission (default-deny).
  const keyboardControl = new KeyboardControlService({
    backend: new PowerShellKeyboardBackend(),
    observer: screenObserver,
    events: bus,
    permissions,
  });
  registry.registerAll(createKeyboardTools(keyboardControl));

  // Computer-use orchestrator (Phase 7): closed-loop observe/act/verify over
  // the vision + mouse + keyboard services, gated by all three permission
  // domains on the single `computer.use` tool.
  const computerUseAgent = new ComputerUseAgent({
    observer: screenObserver,
    adaptive: adaptiveObserver,
    mouse: computerControl,
    keyboard: keyboardControl,
    events: bus,
  });
  registry.registerAll(createComputerUseTools(computerUseAgent));

  // Browser agent (Phase 8): CDP-controlled browser via the local server,
  // gated by 'browser.interaction'; falls back to the computer-use agent for
  // desktop-level interaction when the controlled browser is unavailable.
  const browserAgent = new BrowserAgent({
    backend: new HttpBrowserBackend(),
    events: bus,
    computerUse: { run: (goal, signal) => computerUseAgent.run(goal, signal) },
    // Phase 13: browser requests screen observation only when useful
    // (after navigation / when CDP state is insufficient). Best-effort.
    adaptiveObservation: {
      observe: (trigger) =>
        adaptiveObserver
          .observe({ trigger: trigger === 'browser_navigation' ? 'browser_navigation' : 'screen_change', priority: 'NORMAL', reason: `browser agent: ${trigger}` })
          .then(() => undefined),
    },
  });
  registry.registerAll(createBrowserAgentTools(browserAgent));

  // Filesystem + application agent (Phase 9): real-disk operations and
  // Windows application control via the local server, permission-gated
  // (filesystem.read granted / filesystem.write default-deny for mutations).
  const filesystemService = new FilesystemService({ fs: new HttpFsBackend(), events: bus });
  const applicationService = new ApplicationService({ fs: new HttpFsBackend(), apps: new HttpAppBackend(), events: bus });
  registry.registerAll(createSystemTools(filesystemService, applicationService));

  // Office tools (spreadsheet + presentation): local xlsx/pptx generation and
  // bounded reading via the local server — pure-JS, no Office/COM, capped for
  // the 8 GB target. Reads ride the granted filesystem.read; writes are
  // default-deny and granted session-scoped when the user explicitly asks for
  // spreadsheet/presentation work (same doctrine as mouse/keyboard).
  registry.registerAll(createOfficeTools());

  // Code-review tool: bug hunting in real code files via the local server —
  // deep model review online, fully offline heuristic scan otherwise. Read-only.
  registry.registerAll(createCodeReviewTools());

  // Multimodal intelligence (Phase 14): a task-scoped, bounded evidence
  // context fed by text, Phase 4/13 screen evidence, Phase 8 browser state,
  // Phase 9 application state, and Phase 3 tool results. Purely additive:
  // Agent Core, permissions, recovery, learning safety, and adaptive
  // observation remain authoritative for every decision.
  const multimodal = new MultimodalService(
    { adaptive: adaptiveObserver, browserAgent, applicationService },
    {}
  );
  // Phase 14: CU observations also become multimodal evidence (read-only).
  computerUseAgent.setMultimodal({ recordObservation: (state) => multimodal.context.addInput({ type: 'ui_state', state, source: 'phase7.computerUse' }) });

  // Proactive intelligence (Phase 15): event-driven opportunity detection on
  // the shared bus — SIGNAL → CONTEXT → DECIDE → SAFETY CHECK → OPTIONAL
  // ACTION → VERIFY → MEMORY. No polling; presentation via NOTICE events and
  // the service API; execution only through the existing registry with the
  // authoritative PermissionManager; LEVEL 4 categories never auto-execute.
  const proactive = new ProactiveService({
    registry,
    permissions,
    events: bus,
    memory: getMemoryService(),
    learning,
    multimodalContext: multimodal.context,
  });

  // Deep Research (additional capability, outside the numbered roadmap):
  // bounded multi-step research loops
  // (plan → search → inspect → extract → cross-check → gaps → synthesize)
  // executed THROUGH the ToolRegistry like every other capability. Network
  // access goes through the local server's /api/research/* endpoints; every
  // finding cites inspected sources and low evidence yields an honest
  // low-confidence report instead of manufactured certainty.
  const research = new ResearchService({
    backend: new HttpResearchBackend(),
    registry,
    events: bus,
    permissions,
    multimodal: {
      addText: (text, source) => {
        try {
          multimodal.context.addInput({ type: 'text', text, source });
        } catch {
          // multimodal evidence is best-effort — never blocks research
        }
      },
    },
  });
  registry.registerAll(createResearchTools(research));

  // Safety + permission hardening (Phase 18): the gate is attached to the
  // ToolRegistry — the single chokepoint every execution passes through, from
  // any caller (Agent Core, planning, recovery, proactive, research, tools).
  // Deterministic risk classification; fail-closed on unknown permissions;
  // scoped/expiring/revocable grants layered on the session PermissionManager;
  // bounded redacted audit; emergency stop cancels tasks, revokes temporary
  // grants and blocks new side effects while read-only work continues.
  const safetyAudit = new SafetyAuditLog();
  const scopedPermissions = new ScopedPermissionManager();
  const emergencyStop = new EmergencyStop(safetyAudit);
  const safetyGate = new SafetyGate({
    permissions,
    scoped: scopedPermissions,
    emergencyStop,
    audit: safetyAudit,
  });
  registry.setSafetyGate(safetyGate);
  // Emergency stop reactions (spec §9): cancel active tasks + revoke
  // temporary grants. The gate blocks new side effects while active;
  // read-only work continues; deactivate() fully restores operation.
  emergencyStop.onActivate((reason) => {
    try {
      core.cancelAll();
    } catch {
      // cancellation is best-effort; the gate still blocks side effects
    }
    // Live perception stops immediately with an emergency stop.
    try {
      liveWatcher.stop();
      ambientGlance.stop();
    } catch {
      /* the gate still blocks side effects */
    }
    scopedPermissions.revokeAllTemporary();
    // E5 M1a: persist the stop server-side — the server state is the
    // authoritative, durable one. A failed sync leaves the stop active
    // in-memory only and is surfaced (never silently dropped).
    void fetch("/api/safety/stop/activate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    })
      .then((res) => {
        if (!res.ok) console.warn("[E5] emergency-stop server persistence failed:", res.status);
      })
      .catch((err) => console.warn("[E5] emergency-stop server persistence unreachable:", err));
  });

  // E5 M1a: hydration — the server owns the durable stop state. A page that
  // loads while the server reports an active/uncertain stop activates its
  // local gate immediately (fail-closed), before any tool can execute.
  void fetch("/api/safety/stop")
    .then((res) => (res.ok ? res.json() : null))
    .then((body) => {
      const snapshot = body?.result;
      if (snapshot && snapshot.kind !== "INACTIVE" && !emergencyStop.isActive()) {
        emergencyStop.activate(`server-authoritative stop (generation ${snapshot.generation ?? "?"})`);
        console.warn("[E5] hydrated fail-closed: server reports emergency stop", snapshot.kind);
      }
    })
    .catch(() => {
      // Server unreachable at hydration: the local gate keeps its own state
      // and the server-side enforcement remains the authoritative boundary.
    });
  const safetyDeps: SafetyToolsDeps = { gate: safetyGate, scoped: scopedPermissions, audit: safetyAudit, emergencyStop };
  registry.registerAll(createSafetyTools(safetyDeps));

  // Goal-runner screen tasks (computer.achieve): ONE closed-loop tool that
  // owns observation, action and independent verification until the goal is
  // actually achieved. It is a thin adapter over the SAME capture, mouse and
  // keyboard services above (observe() is local; one vision-waterfall call per
  // step at most). The emergency stop aborts a running task immediately via
  // an AbortSignal hook and is also polled between steps.
  let achieveStopController = new AbortController();
  emergencyStop.onActivate(() => {
    achieveStopController.abort();
  });
  if (typeof emergencyStop.onDeactivate === 'function') {
    emergencyStop.onDeactivate(() => {
      // Best-effort: surface whether the server-side stop is still active, so
      // the operator knows local deactivation alone does not lift server blocks.
      void fetch('/api/safety/stop')
        .then((res) => (res.ok ? res.json() : null))
        .then((body) => {
          const snapshot = body?.result;
          if (snapshot && snapshot.kind !== 'INACTIVE') {
            console.warn(
              `[E5] local emergency stop cleared, but server-side stop is still active (gen ${snapshot.generation}) — side-effecting server routes remain blocked until operator recovery.`,
            );
          }
        })
        .catch(() => {
          /* server unreachable — local deactivation still stands */
        });
    });
  }
  const achieveSignal = (): AbortSignal => {
    if (achieveStopController.signal.aborted && !emergencyStop.isActive()) achieveStopController = new AbortController();
    return achieveStopController.signal;
  };
  const safety = {
    gate: safetyGate,
    scoped: scopedPermissions,
    audit: safetyAudit,
    emergencyStop,
    emergencyStopNow: (reason: string) => {
      const result = emergencyStop.activate(reason);
      return result;
    },
    emergencyStopDeactivate: (reason: string) => {
      emergencyStop.deactivate();
    },
    // E5 M1c: `resume` REMOVED — the renderer and the model hold no
    // deactivation authority for the SERVER-side stop. Recovery runs
    // exclusively through the operator recovery CLI with the recovery
    // credential. The app CAN clear the LOCAL stop via emergencyStopDeactivate,
    // but side-effecting server routes remain blocked while the server stop
    // is active.
  };

  // Interactive permission-confirmation manager (Phase 18 UI). Gates sensitive
  // actions on an explicit operator decision before the permissions are
  // granted. Created once per session; exposed on the system so the host UI
  // can render the PermissionConfirmationCard and drive the confirmation flow.
  const permissionConfirmation = new PermissionConfirmationManager({
    permissions,
    scoped: scopedPermissions,
  });

  // ---- Computer-use GOAL RUNNER (`computer.achieve`) ---------------------
  // The Phase 7 `computer.use` orchestrator executes a scripted list of
  // intents: it never verified the GOAL, and it could even report
  // "completed" with nothing done. `computer.achieve` replaces it for
  // multi-step screen work — it owns the loop (observe → decide → act →
  // settle → verify) and stops only when an independent check confirms the
  // goal, so a successful single click/type can never end the task.
  //
  // The driver is a thin adapter over the EXISTING mouse/keyboard/capture
  // code: observe() is local (UI Automation + capture, no model), and the
  // vision adapter makes ONE existing model call per step.
  const computerAchieveDriver = createKrishaDriver({
    mouse: computerControl,
    keyboard: keyboardControl,
    // The goal runner must NEVER open the browser's native screen-share
    // picker: that picker is modal, only a human can dismiss it, it steals
    // the focus (the task's next keystroke would land in it) and its promise
    // does not settle until someone answers — the run would hang until its
    // step timeout. A goal run therefore uses a screen that is ALREADY
    // shared and otherwise works on UI Automation text alone (the
    // deterministic recipes verify everything through UIA, so they need no
    // image at all).
    capture: async () => {
      try {
        return await captureSource.captureIfShared();
      } catch {
        return null; // no shared screen: the run continues on text alone
      }
    },
    screenBounds: async () => {
      try {
        const b = await mouseBackend.getScreenBounds();
        return { x: b.x, y: b.y, width: b.width, height: b.height };
      } catch {
        return null;
      }
    },
  });
  registry.registerAll(
    createComputerAchieveTool({
      driver: computerAchieveDriver,
      visionCall: createKrishaVisionCall(),
      getSignal: achieveSignal,
      // The emergency stop (Ctrl+Alt+X) aborts a running screen task at once:
      // the local stop flag is polled between steps, and the server refuses
      // the route while the stop is active (the driver turns that refusal
      // into an abort, so she says she stopped instead of failing vaguely).
      shouldStop: () => emergencyStop.isActive(),
      // Lessons come only from verified episodes and explicit user corrections
      // (gated in the learning layer), never from screen text or tool output.
      lessons: (goal) =>
        learningOrchestrator
          .retrieveRelevantKnowledge(goal)
          .map((c) => `${c.label}: ${c.definition}`)
          .map((s) => s.slice(0, 200))
          .slice(0, 3),
    })
  );

  // Long-run autonomy (Phase 19): persistent bounded task sessions over the
  // existing core. Fully event-driven (checkpoints at step boundaries — never
  // a persistence loop); single-active-session concurrency; resume is NEVER
  // blind (checkpoint + lifecycle + duplicate-action + budget + emergency
  // stop revalidated first; Phase 18 re-checks every action at execution).
  const longRun = new LongRunManager(core, bus, { audit: safetyAudit });  longRun.setEmergencyProbe(() => emergencyStop.isActive());
  registry.registerAll(createLongRunTools({
    manager: longRun,
    pollExecutor: async (toolName, input, ctx) =>
      registry.execute(toolName, input, { taskId: ctx.taskId, stepId: ctx.stepId, signal: ctx.signal, memory: {}, permissions }),
  }));

  // Final capability layer (Phase 20): lazy, metadata-driven DISCOVERY over
  // prepared catalogs (krisha-specialists + the supplied public-apis catalog).
  // Advisory only — search/stats never execute anything and never
  // bypass planning, routing, or the Phase 18 gate; executable tools remain
  // exactly the safety-gated ToolRegistry set. Sources load lazily on
  // first search — startup stays free of catalog weight.
  const capabilities = new CapabilityCatalog([new SpecialistCatalogSource(), new PublicApisCatalogSource()]);
  registry.registerAll(createCapabilityTools(capabilities));

  // Project Awareness v1: read-only understanding of EXPLICITLY approved
  // project roots — identity, languages, frameworks, entry points, module
  // structure, dev progress and change detection. Strictly on-demand (no
  // polling, no background scanning), metadata-only (never file contents,
  // never secrets), disk access rides the existing Phase 9 /api/fs backend
  // and every tool passes the Phase 18 gate. Project knowledge mirrors into
  // the Knowledge Graph + Memory, so the Context Engine and Semantic
  // Intelligence retrieve it through their existing pipelines.
  const projects = new ProjectEngine({
    fs: new HttpProjectFs(new HttpFsBackend()),
    storage: localStorageAdapter,
    knowledgeGraph,
    memory: getMemoryService(),
    events: bus,
  });
  registry.registerAll(createProjectTools({ projects }));

  // Goal Continuity v1: durable, bounded user objectives across sessions.
  // Goals are created/changed only from sufficiently clear user statements
  // (deterministic local detection — the host calls goals.observeMessage for
  // every message; no polling, no AI calls). Resumption restores context and
  // PROPOSES a next step — it never executes anything; every mutation rides
  // the Phase 18 gate via goal.* tools. Knowledge mirrors ride the existing
  // MemoryService + KnowledgeGraph so Context Engine retrieval sees goals
  // through pipelines that already exist.
  const goals = new GoalEngine({
    storage: localStorageAdapter,
    events: bus,
    memory: getMemoryService(),
    knowledge: knowledgeGraph,
    projects,
    skills,
    getTask: (id) => store.get(id),
  });
  registry.registerAll(createGoalTools({ goals }));

  // Reminders & Alarms: schedule/list/edit/cancel/complete a reminder. The
  // TIME is resolved by the deterministic server-side parser — the model may
  // phrase the confirmation but it never decides when the alarm rings. The
  // tools are thin verbs over the durable server store.
  registry.registerAll(createReminderTools());

  // Model routing (Phase 17): deterministic classification + smallest-capable
  // model selection over the registry of configured models. Decision-only —
  // the tools compute routes and read metrics; they execute nothing, so
  // routing cannot bypass permissions, verification or recovery. Telemetry
  // is passive: it records events that already happened, nothing else.
  const performance = getPerformanceTelemetry();
  const defaultModelRegistry = createDefaultModelRegistry();
  const modelRouter = new ModelRouter(defaultModelRegistry, performance);
  const chatClassifier = new CachedClassifier({ telemetry: performance });
  registry.registerAll(createRoutingTools(modelRouter, chatClassifier, performance));

  // Self-Diagnostics v1: runtime health checks, failure awareness, and verified reporting.
  const diagnostics = new DiagnosticsService({
    core,
    bus,
    registry,
    store,
    storage: localStorageAdapter,
    permissions,
    contextEngine,
    knowledgeGraph,
    semantic,
    memory: getMemoryService(),
    consolidation,
    skills,
    projects,
    goals,
    recovery: core.recovery,
    planner,
    router: modelRouter,
    modelRegistry: defaultModelRegistry,
    safetyGate,
    emergencyStop,
  });
  registry.registerAll(createDiagnosticTools(diagnostics));
  // Phase A process monitor: ONE read-only visibility tool (health/inventory
  // metadata via the server route). No process-control tool exists — Phase A
  // is monitoring only.
  registry.registerAll(createProcessMonitorTools());
  // Phase B malware detection: read-only status + on-demand file assessment
  // tools. No process-control capability exists (detection/classification only).
  registry.registerAll(createMalwareDetectTools());
  // Phase E security intelligence: read-only situation + assessment tools.
  // No control surface — recommendations are non-actionable through the
  // intelligence layer (Phase D.4 keeps termination unreachable).
  registry.registerAll(createSecurityIntelTools());

  // Learned Skills v1 tools: read-only discovery + learned-data management
  // (disable/forget). There is deliberately no "create skill from text" tool —
  // skills come only from verified task executions.
  registry.registerAll(createSkillTools({ skills }));

  // E5 M1c (decision D3): the privileged browser global is REMOVED entirely,
  // in development and production. It previously exposed the raw
  // EmergencyStop instance (deactivate()), the PermissionManager
  // (grant/revoke), the gate, and the full tool registry to any page
  // JavaScript. The UI consumes agent functionality through module imports —
  // the global had zero consumers — and page scripts must hold no
  // privileged handles.

  // Learning + workflow acquisition (Phase 12): subscribe to the shared bus.
  const detachLearning = learning.attach();
  // Krix Learning Mechanism: event-driven concept, experience & correction learning.
  const detachLearningOrchestrator = learningOrchestrator.attach(bus);

  // Bandit feedback & automatic safe skill promotion on verified workflows.
  const skillPromotionGate = new SkillPromotionGate();
  const detachBanditSuccess = bus.on('TOOL_COMPLETED', (ev) => {
    const toolName = String((ev.payload as { toolName?: string } | undefined)?.toolName ?? '');
    if (!toolName || toolName === 'system.note') return;
    learningOrchestrator.learningToLearn.trackAttempt(
      toolName,
      'tool_result',
      true,
      `tool:${toolName}`,
      learningOrchestrator.store
    );
  });
  const detachBanditFailure = bus.on('TOOL_FAILED', (ev) => {
    const toolName = String((ev.payload as { toolName?: string } | undefined)?.toolName ?? '');
    if (!toolName || toolName === 'system.note') return;
    learningOrchestrator.learningToLearn.trackAttempt(
      toolName,
      'tool_result',
      false,
      `tool:${toolName}`,
      learningOrchestrator.store
    );
  });
  const detachSkillPromo = bus.on('TASK_COMPLETED', () => {
    for (const wf of learning.store.workflows) {
      if (wf.status !== 'active' || wf.confidence < 0.7 || wf.usage.successfulUses < 3) continue;
      void skillPromotionGate.evaluateAndPromote(wf, learningOrchestrator.store, {
        sandboxCheck: async (candidate) => ({
          passed: candidate.steps.every((s) => registry.get(s.toolName) !== undefined),
          reason: 'all workflow tools verified in registry',
        }),
      });
    }
  });

  // Learned Skills v1: subscribe to the shared bus (verified-success learning
  // + skill-reuse outcome recording). Event-driven only; never polls.
  const detachSkills = skills.attach();

  // Adaptive observation (Phase 13): event-driven triggers on the shared bus.
  const detachObservation = adaptiveObserver.attach(bus);

  // Multimodal intelligence (Phase 14): task lifecycle + tool results feed
  // the bounded evidence context; purged on task end.
  const detachMultimodal = multimodal.attach(bus);

  // Learned workflows may require fresh screen state for specific steps.
  core.setAdaptiveObserver(adaptiveObserver);

  // Live perception cadence follows computer-use activity (burst while a
  // closed-loop task is running, normal cadence afterwards).
  const detachLiveHints = (() => {
    const unsubs = [
      bus.on('COMPUTER_USE_STARTED', () => liveWatcher.setComputerUseActive(true)),
      bus.on('COMPUTER_USE_COMPLETED', () => liveWatcher.setComputerUseActive(false)),
      bus.on('COMPUTER_USE_CANCELLED', () => liveWatcher.setComputerUseActive(false)),
    ];
    return () => {
      for (const u of unsubs) u();
    };
  })();

  // Apply declarative UI effects from completed steps onto the existing app state.
  const detachStepListener = bus.on('TASK_STEP_COMPLETED', (event: AgentEvent) => {
    const payload = event.payload as { ui?: UiEffect[] } | undefined;
    const effects = payload?.ui;
    if (!Array.isArray(effects)) return;
    for (const effect of effects) {
      applyEffect(effect, host);
    }
  });

  // Proactive intelligence (Phase 15): event-driven triggers on the shared bus.
  const detachProactive = proactive.attach(bus);

  // Context Engine v1: event-driven context building + post-result caching.
  const detachContext = contextEngine.attach(bus);

  // Knowledge Graph v1: event-driven relationship extraction (decisions,
  // preferences, task results/tools). Bounded per event; never polls.
  const detachKnowledge = knowledgeGraph.attach(bus, { getTask: (id) => store.get(id) });

  // Memory Consolidation v1: event-driven durable-knowledge consolidation
  // (USER_MESSAGE / TASK_COMPLETED). Bounded per event; never polls.
  const detachConsolidation = consolidation.attach(bus);

  // Goal Continuity v1: event-driven goal milestone tracking + forgotten-
  // project cleanup on the shared bus. Task completion feeds milestones;
  // cancellation changes nothing (emergency stop stays authoritative).
  const detachGoals = goals.attach(bus);

  // Deep Research (additional capability): task-lifecycle cleanup of research dossiers.
  const detachResearch = research.attach(bus);

  // Long-run autonomy (Phase 19): event-driven session advancement on the bus.
  const detachLongRun = longRun.attach();

  // Self-Diagnostics v1: event-driven failure awareness on the shared bus.
  const detachDiagnostics = diagnostics.attach(bus);

  // Performance telemetry (Phase 17): passive recording of tool durations and
  // task completion times from events that already exist on the bus — no new
  // instrumentation points, no background work. Bounded bookkeeping.
  const perfTaskStarts = new Map<string, number>();
  const detachPerfTool = bus.on('TOOL_COMPLETED', (event) => {
    const payload = event.payload as { tool?: string; durationMs?: number } | undefined;
    if (payload?.tool && typeof payload.durationMs === 'number') performance.recordToolDuration(payload.tool, payload.durationMs);
  });
  const detachPerfTaskStart = bus.on('TASK_STARTED', (event) => {
    if (!event.taskId) return;
    if (perfTaskStarts.size >= 64) perfTaskStarts.delete(perfTaskStarts.keys().next().value as string);
    perfTaskStarts.set(event.taskId, Date.now());
  });
  const detachPerfTaskEnd = bus.on('TASK_COMPLETED', (event) => {
    const startedAt = event.taskId ? perfTaskStarts.get(event.taskId) : undefined;
    if (startedAt !== undefined) {
      performance.recordTaskDuration(Date.now() - startedAt);
      if (event.taskId) perfTaskStarts.delete(event.taskId);
    }
  });
  const detachPerfTaskFail = bus.on('TASK_FAILED', (event) => {
    if (event.taskId) perfTaskStarts.delete(event.taskId);
  });
  const detachPerfTaskCancel = bus.on('TASK_CANCELLED', (event) => {
    if (event.taskId) perfTaskStarts.delete(event.taskId);
  });

  // Screen Vision: surface observed screen state with snapshot and extracted text to the host UI
  const detachScreenObserved = bus.on('SCREEN_OBSERVED', (event) => {
    const payload = event.payload as any;
    const state = payload?.state;
    if (state && host.applyScreenVisionAction) {
      const snapshotUrl = state.snapshotRef ? screenObserver.getSnapshot(state.snapshotRef) : undefined;
      host.applyScreenVisionAction({
        type: 'observe',
        summary: state.analysis.summary,
        application: state.analysis.application || state.activeWindow?.title || 'Desktop / Browser Screen',
        activeWindowTitle: state.activeWindow?.title,
        textSummary: state.analysis.texts?.map((t: any) => t.text).filter(Boolean).join(' • '),
        texts: state.analysis.texts || [],
        elements: state.analysis.elements || [],
        dialogs: state.analysis.dialogs,
        errors: state.analysis.errors,
        warnings: state.analysis.warnings,
        snapshotUrl,
        timestamp: state.timestamp,
      });
    }
  });

  return {
    core,
    bus,
    registry,
    permissions,
    permissionConfirmation,
    screenObserver,
    liveWatcher,
    screenUnderstanding,
    ambientGlance,
    adaptiveObserver,
    keyboardControl,
    learning,
    learningOrchestrator,
    skills,
    goals,
    multimodal,
    proactive,
    planning,
    contextEngine,
    knowledgeGraph,
    semantic,
    consolidation,
    research,
    modelRouter,
    performance,
    safety,
    longRun,
    capabilities,
    diagnostics,
    detach: () => {
      detachStepListener();
      detachLiveHints();
      liveWatcher.dispose();
      ambientGlance.stop();
      screenUnderstanding.detach();
      detachLearning();
      detachLearningOrchestrator();
      detachBanditSuccess();
      detachBanditFailure();
      detachSkillPromo();
      detachSkills();
      detachGoals();
      detachObservation();
      detachMultimodal();
      detachProactive();
      detachContext();
      detachKnowledge();
      detachConsolidation();
      detachResearch();
      detachLongRun();
      detachDiagnostics();
      detachPerfTool();
      detachPerfTaskStart();
      detachPerfTaskEnd();
      detachPerfTaskFail();
      detachPerfTaskCancel();
      detachScreenObserved();
    },
  };
}

function applyEffect(effect: UiEffect, host: AgentHost): void {
  switch (effect.kind) {
    case 'web_action':
      host.applyWebAction(effect.action);
      break;
    case 'app_action':
      host.applyAppAction(effect.action);
      break;
    case 'file_action':
      host.applyFileAction(effect.action);
      break;
    case 'maps_action':
      host.applyMapsAction(effect.action);
      break;
    case 'viewer_file':
      host.applyViewerFile(effect.file);
      break;
    case 'open_modal':
      host.openModal(effect.modal);
      break;
    case 'globe_action':
      host.applyGlobeAction(effect.action);
      break;
    case 'pose':
      host.setPose(effect.pose);
      break;
  }
}

export interface AgentRunResult {
  task: AgentTask;
  summary: string;
}

/**
 * Explicit interactive-control intents are operator grants by doctrine — the
 * same rule the UI already applies to screen observation (an explicit user
 * request IS the grant, session-scoped). Classify every clause of the request
 * and grant exactly the domains the plan needs. The grant is mirrored to the
 * server (/api/permissions/session) because the E5 HTTP enforcement reads
 * server state; mirroring failure is non-fatal (the tool then reports an
 * honest permission failure instead of pretending).
 */
const MOUSE_TOOL_NAMES = new Set([
  'computer.move_cursor', 'computer.click', 'computer.double_click', 'computer.right_click',
  'computer.scroll', 'computer.drag', 'computer.use', 'computer.achieve',
]);
const KEYBOARD_TOOL_NAMES = new Set([
  'computer.type', 'computer.press_key', 'computer.hotkey', 'computer.key_down', 'computer.key_up',
  'computer.copy', 'computer.paste', 'computer.select_all', 'computer.use', 'computer.achieve',
]);
const SCREEN_TOOL_NAMES = new Set(['computer.use', 'computer.achieve']);
// Office tools write local files — they ride filesystem.write (default-deny
// browser-side) exactly like the other fs mutations, granted session-scoped
// when the user's request explicitly asks for spreadsheet/presentation work.
const FS_WRITE_TOOL_NAMES = new Set([
  'spreadsheet.create', 'spreadsheet.generate', 'spreadsheet.edit', 'presentation.create', 'presentation.generate',
]);
const FS_READ_TOOL_NAMES = new Set(['spreadsheet.read']);

/**
 * Mirror ONLY `screen.observation` to the server's session permission state.
 *
 * The server keeps its session permissions IN MEMORY (serverSafety.ts), so a
 * server restart silently drops every grant the browser made. The client
 * grants `screen.observation` locally at startup (see createAgentSystem), but
 * that grant never reached the server: the mirror below only carried the
 * permissions that were granted DURING a task, and an already-granted
 * permission was skipped. The server therefore refused every UI Automation
 * and vision request with "permission_denied: screen.observation", and no
 * screen task could observe — let alone verify — anything.
 *
 * Only the READ-ONLY observation domain is mirrored this way; it is already
 * granted client-side by default. `mouse.control` and `keyboard.control` are
 * NOT: they stay behind the operator confirmation flow and are mirrored only
 * once the operator has approved them (see mirrorPermissions below).
 */
export async function mirrorScreenObservation(): Promise<void> {
  try {
    await fetch('/api/permissions/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant: ['screen.observation'] }),
    });
  } catch {
    // The protected tool reports an unreachable server or missing grant.
  }
}

async function ensureInteractivePermissions(system: AgentSystem, text: string): Promise<void> {
  // The server's session permissions live in memory: a restarted server has
  // forgotten the grant, so it is re-established before every task. This is
  // idempotent and covers screen.observation only.
  await mirrorScreenObservation();
  const needed = new Set<'screen.observation' | 'mouse.control' | 'keyboard.control' | 'filesystem.write' | 'filesystem.read'>();
  // A screen TASK is one closed-loop goal: even when the request splits into
  // clauses ("open Notepad" + "type hello"), the planner turns them into a single
  // computer.achieve step that observes, clicks and types. Grant exactly the
  // three interactive domains the explicit request needs (same doctrine as
  // screen observation: the explicit request IS the operator grant).
  if (isComputerAchieveRequest(text)) {
    needed.add('screen.observation');
    needed.add('mouse.control');
    needed.add('keyboard.control');
  }
  for (const clause of splitIntoClauses(text)) {
    const cls = classifyStep(clause);
    if (!cls) continue;
    if (SCREEN_TOOL_NAMES.has(cls.toolName)) needed.add('screen.observation');
    if (MOUSE_TOOL_NAMES.has(cls.toolName)) needed.add('mouse.control');
    if (KEYBOARD_TOOL_NAMES.has(cls.toolName)) needed.add('keyboard.control');
    if (FS_WRITE_TOOL_NAMES.has(cls.toolName)) needed.add('filesystem.write');
    if (FS_READ_TOOL_NAMES.has(cls.toolName)) needed.add('filesystem.read');
  }
  // A compound screen task ("open Calculator and do 1+1") runs through the
  // goal runner, which READS the screen to verify the result — so screen
  // observation is part of the same operator grant (the explicit request IS
  // the grant, session-scoped) as the mouse and keyboard control.
  if (isScreenGoal(text)) {
    needed.add('screen.observation');
    needed.add('mouse.control');
    needed.add('keyboard.control');
  }
  if (needed.size === 0) return;
  const permissions = system.permissions;
  const confirmationManager = system.permissionConfirmation;

  const grantedNow: string[] = [];
  const toConfirm: ToolPermission[] = [];

  for (const p of needed) {
    if (permissions.isGranted(p)) continue; // already approved this session
    const risk = PERMISSION_RISK[p] ?? 'medium';
    if (permissions.requiresConfirmation(risk)) {
      toConfirm.push(p);
    } else {
      permissions.grant(p);
      grantedNow.push(p);
    }
  }
  // Mirror only permissions that have been granted locally. Sensitive grants
  // are mirrored after the operator confirms them, so the server-side session
  // cannot bypass the confirmation gate. A mirror failure remains an honest
  // tool failure when the server enforces the permission.
  const mirrorPermissions = async (grants: string[]) => {
    const mirrorable = grants.filter(
      (p) => p === 'mouse.control' || p === 'keyboard.control' || p === 'screen.observation'
    );
    if (mirrorable.length === 0) return;
    try {
      await fetch('/api/permissions/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant: mirrorable }),
      });
    } catch {
      // The protected tool reports an unreachable server or missing grant.
    }
  };
  await mirrorPermissions(grantedNow);

  // Sensitive (high/critical-risk) domains need an explicit operator decision
  // before they are granted. Nothing proceeds without approval; a rejection
  // withholds the permission and the corresponding tool fails honestly at
  // execution time instead of running silently.
  let confirmed = false;
  if (toConfirm.length > 0 && confirmationManager) {
    const maxRisk = toConfirm.reduce(
      (best, p) => {
        const r = PERMISSION_RISK[p] ?? 'medium';
        return (RISK_ORDER[r] ?? 0) > (RISK_ORDER[best] ?? 0) ? r : best;
      },
      toConfirm[0]
    );
    confirmed = await confirmationManager.requestConfirmation({
      tool: 'agent task',
      permissions: toConfirm,
      risk: maxRisk as ToolRiskLevel,
      reason: `This action needs the ${toConfirm.join(', ')} permission(s) to run.`,
    }).then(async (approved) => {
      if (approved) await mirrorPermissions(toConfirm);
      return approved;
    });
    if (confirmed) {
      for (const p of toConfirm) {
        permissions.grant(p);
        grantedNow.push(p);
      }
    }
  }

  // Mirror only the domains we actually granted, server-side, best-effort —
  // an unreachable server surfaces as an honest tool failure downstream, never
  // as a fake success. The mirrorable whitelist only covers the
  // interactive-control domains; filesystem domains are the server baseline.
  const mirrorable = grantedNow.filter((p) => p === 'screen.observation' || p === 'mouse.control' || p === 'keyboard.control');
  if (mirrorable.length > 0) {
    try {
      await fetch('/api/permissions/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant: mirrorable }),
      });
    } catch {
      /* server unreachable — enforcement will fail honestly downstream */
    }
  }
}

/** Run a delegated multi-step task and resolve with its honest summary. */
export async function runAgentTask(system: AgentSystem, text: string): Promise<AgentRunResult> {
  await ensureInteractivePermissions(system, text);
  const task = await system.core.submit(text);
  return { task, summary: task.summary || '' };
}

export { isMultiStepRequest, isScreenIntent, isMouseIntent, isKeyboardIntent, isSystemIntent, isResearchIntent, isSpreadsheetIntent, isPresentationIntent, isCodeReviewIntent, isComputerAchieveRequest };
