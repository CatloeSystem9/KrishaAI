# computerAchieve — Integration with Krisha

## Overview

`src/agent/computerAchieve/` is Krisha's closed-loop goal-execution layer for
computer-control tasks (mouse + keyboard on the Windows desktop). It drives a
screen task to completion — or to an honest, verified failure — without ever
claiming success that wasn't independently confirmed.

It is exposed to the agent as the **`computer.achieve`** tool and is the
recommended path for any multi-step screen task (e.g. "open Calculator and do
1+1", "open Notepad and write a note").

## Files

| File | Purpose |
|------|---------|
| `computerUseTypes.ts` | The contract: `Action`, `Observation`, `ComputerDriver`, `Decider`, `Verifier`, `Recipe`, `Limits`, `RunResult` |
| `actions.ts` | Action sanitization, key-chord normalization, `actionKey()` (repeat detection), default safety policy |
| `goalRunner.ts` | The execution loop: observe → decide → act → settle → re-observe → verify → continue |
| `achieve.ts` | Entry point: recipe match (0 model calls) → vision fallback (1 model call/step) |
| `computerAchieveTool.ts` | `computer.achieve` AgentTool registration |
| `visionDecider.ts` | Adapts Krisha's existing vision waterfall into a `Decider` |
| `calculatorRecipe.ts` | Deterministic recipe: open Calculator → clear → type expression → Enter → **read display and compare** |
| `openAppRecipe.ts` | Deterministic recipe: open `<app>` → wait for window title → verify foreground |
| `krishaDriver.ts` | `ComputerDriver` adapter over Krisha's capture/mouse/keyboard services |
| `krishaVisionCall.ts` | `VisionCall` adapter over Krisha's `/api/vision/analyze` (SPF-gated) |

## How it works

### The execution loop (`goalRunner.ts`)

The runner owns the loop. The only ways to stop are:

1. **Independent verifier says the goal is achieved** → `success` (verified)
2. **Decider says it cannot continue** → `needs_user`
3. **Budget / stall / loop / policy limit** → `failed` / `budget_exhausted`
4. **User or safety stop aborts** → `aborted`

A `"done"` claim is **never believed on its own**. It must pass a gate:
- at least one action was performed (unless disabled);
- deterministic verifiers (recipes) or declared on-screen criteria hold on a
  **fresh** observation taken after the last action settled; otherwise
- the quoted evidence must really be on screen; otherwise
- (no text access at all) a second look must agree.

### Stale-state protection

If the goal already looks satisfied before acting (e.g. Calculator still shows
an old `"2"`), success only counts **after the screen has left that state and
come back to it**. A stale result cannot fake success.

### Settling

After every action, the runner waits for the screen to settle (fingerprint
stable for `settleStableMs`), then re-observes. Actions that changed nothing
are counted toward `maxNoEffect` / `maxSameAction` and end in an honest
failure instead of pretending progress.

### Recipe + vision fallback (`achieve.ts`)

1. A deterministic recipe fully covers the goal → **0 model calls** (`calculatorRecipe`, `openAppRecipe`)
2. Otherwise → vision decider, **1 model call per step** (`createVisionDecider`)
3. A recipe that fails falls back to vision, told what it already did
4. Nothing available → honest `"can't do this"` (nothing is touched)

Compound goals that no recipe fully covers fall through to the vision loop
rather than being half-done and reported as complete.

## Wiring into Krisha

In `src/agent/bridge.ts` (`createAgentSystem`):

- The same `ComputerControlService` / `KeyboardControlService` / capture
  source used by the Phase 7 `computer.use` orchestrator are reused to build
  the `ComputerDriver` via `createKrishaDriver()` — **no duplicate services**.
- `computer.achieve` is registered as an AgentTool with permissions
  `screen.observation`, `mouse.control`, `keyboard.control` and `retryPolicy.maxAttempts: 1`
  (never auto-retry real clicks/keystrokes).
- The emergency stop aborts a running task via `AbortSignal` (`getSignal`) and
  is polled between steps (`shouldStop`).
- The planner routes compound screen-intent goals to `computer.achieve`
  (`src/agent/planner.ts`).

## Safety preserved

- All actions pass through `sanitizeAction()` (bounds, key aliases, text caps,
  no control characters, app-name validation).
- The default `ActionPolicy` refuses keyboard input into terminals, forbids
  `Ctrl+Alt+Del` / `Win+L`, and asks before `Alt+F4` / `Win+R`.
- The `windowGuard` refuses typing unless the active window matches the
  intended target.
- `computer.achieve` is gated by the ToolRegistry safety gate (Phase 18) and
  server-side E5 enforcement (`stopBlock` + `screen.observation` + rate limit
  on `/api/computer/uia-snapshot`).
- The server-side emergency stop **cannot** be deactivated through any tool;
  only the operator recovery CLI (`krisha-recovery --recover`) can lift it.

## Tests

`scripts/test-computer-use.ts` exercises the full stack against `scripts/simDesktop.ts`
(a fake Windows desktop modeling late app openings, focus theft, dropped
keystrokes, laggy displays, stale results). All 53 checks pass, including:

- "Open Calculator and do 1+1" → verified display shows `2`, zero model calls
- Premature `"done"` claims rejected; she keeps going
- Stale Calculator showing old `"2"` → she still does the work
- Dropped keystrokes → retries and succeeds; persistent drops → honest failure
- Calculator never opens → honest failure, nothing typed
- Compound goal → not half-done; nothing touched

Run with: `node node_modules/tsx/dist/cli.mjs scripts/test-computer-use.ts`
