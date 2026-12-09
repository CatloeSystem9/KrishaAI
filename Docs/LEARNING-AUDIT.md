# Learning System Audit — Krisha (branch: learning-system)

Scope: `src/agent/learning/`, `src/agent/skills/`, `src/agent/computerUseGoal/`,
`src/agent/agentCore.ts`, and the existing test scripts. Read-only audit.

## 1. TASK_COMPLETED payload — agentCore.ts

The terminal `TASK_COMPLETED` event is emitted in `src/agent/agentCore.ts:763`:

```ts
this.events.emit({
  name: 'TASK_COMPLETED', taskId: task.id,
  payload: { summary: this.store.get(task.id)?.summary,
             verification: anyUncertain ? 'uncertain' : 'pass' },
  timestamp: Date.now(),
});
```

There is also an early-objective-completion variant at `src/agent/agentCore.ts:738-743`
whose payload is `{ summary, reason: 'objective evidence produced early' }` — it
omits `verification` entirely.

**Does it include computer.achieve results (goal, steps, verifier outcome,
duration)? No.** The payload carries only `summary` (+ `verification` or
`reason`). The rich `computer.achieve` result — `RunResult` with
`goal`, `verified`, `verification`, `steps`, `stats` (`modelCalls`, `ms`), etc. —
is produced by `runGoal` in
`src/agent/computerUseGoal/goalRunner.ts:235-247` and returned only through the
`computer.achieve` `ToolResult.output`
(`src/agent/computerUseGoal/computerAchieveTool.ts:84-98`). It is **not**
propagated into the `TASK_COMPLETED` payload, so goal text, step list, verifier
outcome, duration, and model-call count are lost at this hook.

The goal runner (`computerUseGoal/goalRunner.ts`) itself does not emit
`TASK_COMPLETED`; it emits local `RunEvent`s (`finish`/`act`/`observe`/`verify`).
`TASK_COMPLETED` is the Agent Core's terminal event.

## 2. Why the skill candidate is never promoted

Promotion requires **three** genuinely verified, matching successes.

`src/agent/skills/skillEngine.ts:148-162` — the verification gate (`task.verification.outcome === 'pass'` or the all-steps-verified fallback).

`src/agent/skills/skillEngine.ts:233-241` — the failing condition:

```ts
const repetitions = this.store.recordCandidate(goalPattern, signature, task.id);
if (repetitions < 3) {
  return { learned: false, reason: `verified manual flow seen ${repetitions}/3 times` };
}
```

`recordCandidate` (`src/agent/skills/skillStore.ts:184-197`) increments a per
`(goalPattern, stepSignature)` counter and returns it. On the first verified
match it returns `1`, so `repetitions < 3` is true and the candidate is never
promoted — `skills` stays `[]` and the candidate is "stuck" at `1/3`.

Secondary rejecting conditions (also observed failing):
- `src/agent/skills/skillEngine.ts:171` — `validateSkill(...) === 'rejected'` → `SKILL_REJECTED`, never persisted.
- `src/agent/skills/skillValidator.ts:84-92` — any step whose tool is missing from the registry or is `high`/`critical`-risk is rejected.
- `src/agent/skills/skillEngine.ts:152` — `task.status !== 'completed'` blocks learning.

**Test evidence:** `scripts/test-skills.ts` Test 1 submits ONE verified 2-step
task and asserts `skills.list().length === 1` (`test-skills.ts:151`). It gets
`0` and crashes — "exactly one skill learned (expected 1, got 0)" — confirming
the candidate is stuck at `1/3` and never promoted.

## 3. Origin of the concept "If there" — and missing filters on screen/web/tool text

Produced by `src/agent/learning/conceptFormation.ts:196-204`
(`parseSubjectAndDefinition`, copula/pattern-2 branch):

```ts
const copulaMatch = stripped.match(
  /^([A-Za-z0-9_ .+'"()\-–—]{2,60}?)\s+(?:is|are|means|... )\s+(.+)$/i
);
```

For a hypothetical sentence such as `"If there is a problem with X"`, the lazy
subject group `([A-Za-z0-9_ .+'"()\-–—]{2,60}?)` grabs `"If there"` as the
concept label, with the whole sentence as the definition. That is the junk
concept labeled `"If there"`.

Why intake does not catch it:
- `src/agent/learning/learningIntake.ts:54` `HYPOTHETICAL_RE` only matches
  `if` followed by `(?:i|we|you|they|he|she|it)` — `"If there ..."` does not
  match, so it is not classified hypothetical/temporary.
- It is not a question (`QUESTION_RE`/`QUESTION_LEAD_RE`/`QUESTION_AUX_LEAD_RE`
  at `learningIntake.ts:30-42`) and contains `"is"`, so `FACT_RE`
  (`learningIntake.ts:65`) classifies it `new_knowledge` (confidence 0.65).

**Is there any filter on text from web pages, the screen, or tool output before
it can become a stored lesson? No.** `LearningIntake` gates (secret regex,
questions, emotional/hypothetical/hedged/temporal, `SECRET_RE` at
`learningIntake.ts:23`) run only on text passed to
`identifyLearningCandidates`, i.e. `USER_MESSAGE`-sourced input.
`src/agent/learning/experienceLearning.ts:49-63` builds `task_outcome`
candidates directly from `lessonDerived` and hands them to
`conceptFormation.extractConcepts` (`experienceLearning.ts:66`) **bypassing
intake entirely**. `src/agent/knowledge/knowledgeIndexer.ts:118-147` stores
goal/summary/tool names from task completion without any content filter. So
screen-scraped or tool-output text can flow straight into stored concepts /
lessons with no redaction, hypothetical, or question screening.

## 4. Smallest hook for the goal runner / visionDecider.ts to read a lesson

`src/agent/computerUseGoal/visionDecider.ts:50-104` `buildDecisionPrompt(ctx, ...)`
assembles the model prompt from `ctx.goal`, screen, window, visible text, and
history. The smallest hook is to append a "Learned lessons / prior skills"
block into that prompt (after the goal, before the action rules), populated by a
deterministic lookup:

- skills: `src/agent/skills/skillEngine.ts:304` `SkillEngine.match(goalText)`
- workflows: `src/agent/learning/learningService.ts:323` `LearningService.suggest(goalText)`

Both are local, deterministic, no model calls. The goal runner entry point is
`src/agent/computerUseGoal/goalRunner.ts:160` `runGoal(opts)`, which calls the
decider in its loop (around `goalRunner.ts:398-426`); lessons can be injected
there into `opts.initialNotes`/decider context. `computerUseGoal/` currently
never reads `learnedContext`, lessons, skills, or memory.

## 5. Existing test results

Typecheck: `npx tsc --noEmit` — **clean** (no errors).

| Test script | Result |
|---|---|
| `scripts/test-learning-mechanism.ts` | **40 passed, 0 failed** |
| `scripts/test-memory-phase2.ts` | **88 passed, 0 failed** |
| `scripts/test-skills.ts` | **FAIL** — Test 1 "exactly one skill learned (expected 1, got 0)"; candidate stuck at 1/3, never promoted (see §2). |

There is no `test` script in `package.json`; tests are run with
`npx tsx scripts/<name>.ts`. Git is not installed in this environment, so the
requested commits could not be performed (see final report).
