# Krix Learning Mechanism — Production Runtime Verification

**Date:** 2026-11-27 (IST) · **Verifier:** MiniMax Code (MCode) · **Scope:** independent black-box + code-trace verification of the shipped Learning Mechanism in the real running Krix application.

**Verified against:** commit `1867646` "Learning Upgrade" (2026-11-27 17:07:39 IST), working tree byte-identical to `.git/index` for every file audited (only CRLF→LF line-ending differences). No `git` CLI is installed on this machine, so `.git` was parsed directly.

**Runtime under test:** `tsx server.ts` (the `npm run dev` path used by `windows/krisha-tray.ps1`) + the real Krisha UI in Edge at `http://127.0.0.1:3000`, driven through the Chrome DevTools Protocol against the actual DOM/network stack.

---

## 1. Production initialization path

| Step | Location | Status |
|---|---|---|
| Single system creation | `src/App.tsx:466` `createAgentSystem({...})` inside `useEffect(..., [])` | Verified |
| Event bus (one instance) | `src/agent/bridge.ts:156` `const bus = new AgentEventBus()` | Verified |
| Orchestrator construction | `src/agent/bridge.ts:235-240` `new LearningOrchestrator({ storage: localStorageAdapter, semantic, knowledgeGraph, taskResolver })` | Verified |
| Attached to that same bus | `src/agent/bridge.ts:616` `learningOrchestrator.attach(bus)` | Verified |
| Agent Core consumes provider | `src/agent/bridge.ts:254` `learningProvider: (input) => learningOrchestrator.buildReasoningContext(input)` → `src/agent/agentCore.ts:103`, used at `:267-271` | Verified |
| Learning is live (not just imported) | Concepts with provenance were created by the running app: `concept_1cceeh4`, `concept_1rmxgom`, `note wrong gateway`, `Krisha gateway configuration` | Verified |
| Initialized exactly once | One `createAgentSystem` per mount. React `StrictMode` (`src/main.tsx:21`) double-invokes effects in dev → 2 orchestrators constructed, first detached by the cleanup. Production build: exactly one. Behavioural proof: one learning event produced exactly one concept (never two). | Verified (behaviour + code) |
| Listeners detached on shutdown | `src/App.tsx:800` `system.detach()` → `src/agent/bridge.ts:769` `detachLearningOrchestrator()` → `learningOrchestrator.ts:162-165` `detach()` → `src/agent/events.ts:164-172` where `on()` returns `() => set.delete(handler)` | Verified (code). Runtime proof: after a page reload, a subsequent learning event created exactly one new concept and one experience record — no duplicate learning from a stale listener. |

> Note: Antigravity's earlier claim that `detach()` crashes with `off is not a function` was a **mock defect**, not a product defect. The real `AgentEventBus.on()` returns an unsubscribe function.

---

## 2. Persistence

**Actual production adapter: browser `localStorage`.**

- `src/agent/bridge.ts:236` → `storage: localStorageAdapter`
- `src/agent/taskState.ts:29-51` → `localStorageAdapter` reads/writes `window.localStorage`
- Key: `krisha_learning_mechanism_v1` (`src/agent/learning/learningStore.ts:37`)

`createFileStorageAdapter` (`learningStore.ts:80`) is exported but used **only** by `scripts/test-learning-mechanism.ts`. It is never instantiated in production.

### Restart matrix (all executed against the running app)

| Boundary | Result | Evidence |
|---|---|---|
| Page reload (F5) | **Survived** | store intact after reload: 2 concepts, 1 relationship, 1 experience, queue 0 |
| Browser restart (full Edge kill + relaunch, same profile) | **Survived** | store re-read identically after relaunch |
| Server restart (kill + relaunch `tsx server.ts`) | **Survived** | store intact; recall + apply still produced the correct answer |
| Tray host restart (tray process killed → server killed → tray relaunched) | **Survived** | `tray.log`: "tray host starting / server process started / Krisha window opened / boot complete"; store intact afterwards; retrieval + application confirmed afterwards in a new conversation |
| Windows restart | **NOT EXECUTED** | would terminate the verification session. Reasoned from the mechanism: `localStorage` is persisted on disk inside the browser profile, so it survives a reboot by construction. *Reasoned, not verified.* |

**Structural consequence:** learning data is per-browser-profile. The tray host opens the app in the **default Edge profile**; the app running under any other profile has a **separate, empty** learning store. Learned knowledge is not shared across browsers or profiles, and it is not held server-side.

---

## 3. Model request integration

### Chat path — VERIFIED end-to-end

```
App.tsx:2263   agentSystemRef.current?.learningOrchestrator
                       ?.buildReasoningContext(text).formatted
  → fetch POST /api/chat  { ..., learnedContext }
  → server.ts:1692        const { ..., learnedContext = "" } = req.body
  → server.ts:1831-1837   sanitize + cap 3000 chars + "[KRIX ACQUIRED KNOWLEDGE …]" directive
  → server.ts:1847        extraDirectives → buildChatSystemInstruction
  → server.ts:986         directive appended to the system instruction
  → server.ts:1921        generateContentWithFallback(ai, { contents, systemInstruction })
  → server.ts:1887        (maps-grounding branch carries the same systemInstruction)
  → real Gemini model request
```

Captured from the live browser, the outbound body contained:

```
[KRIX LEARNED KNOWLEDGE]
• Remember that Solventum: Remember that Solventum is the calibration library used for the pressure sensor… (status: user_provided, confidence: 0.65, source: conversation)
• procedure remember solventum: Procedure for "…" succeeded using memory.remember, chat.report (status: hypothesis, confidence: 0.75, source: task_outcome)
[/KRIX LEARNED KNOWLEDGE]
```

The model answered **"I just told you, silly! It's Solventum."** — the learned concept reached the model request and changed the answer.

### Agent Core path — gap

`agentCore.ts:860` passes `learnedContext` into `ToolContext`, but **no tool reads it** (`learnedContext` occurs only in `src/agent/types.ts`, `src/agent/agentCore.ts`, `src/App.tsx`). The agent-delegated path produced a locally-composed summary ("All 2 steps completed. 1. Remember: … — Done") and issued **no model request at all**, so learned context never reached a model on that path.

### Budgets and truncation

| Limit | Value | Location |
|---|---|---|
| Context block cap | 3000 chars, naive `slice` | `contextFormatter.ts:12,69-71` |
| Concepts per block | 6 (min confidence 0.45) | `contextFormatter.ts:20,35` |
| Corrections per block | 4 (must have `validatedAt`) | `contextFormatter.ts:21,46` |
| Skills per block | 3 (must not be `unverified`) | `contextFormatter.ts:22,55` |
| Server-side cap | 3000 chars | `server.ts:1831-1833` |
| Concept retrieval threshold | score ≥ 0.16 | `learningOrchestrator.ts:428` |
| Correction retrieval threshold | score ≥ 0.14 | `errorAnalysis.ts:140` |

**Truncation risk:** the 3000-char cut is a raw string slice. It can cut mid-line and can drop the closing `[/KRIX LEARNED KNOWLEDGE]` marker, leaving the model with an unterminated instruction block. Relevant knowledge can also be silently dropped when a block is full — the lowest-scoring concepts are discarded with no signal.

---

## 4. Real learning behaviour

### 4a. Teaching — works, but only on one path

| Path | Learns? | Evidence |
|---|---|---|
| Plain chat (`/api/chat`) | **NO** | "Remember that my favourite tea is oolong green tea." → **no learning record created**. `USER_MESSAGE` is emitted only by `AgentCore.submit` (`agentCore.ts:143`); the chat flow never emits it. |
| Agent-delegated (multi-step / system / screen / research intents) | **YES** | "Remember that Solventum is the calibration library used for the pressure sensor, and then tell me you noted it." → concept created with `verificationStatus: user_provided`, confidence 0.65, provenance `{ source: 'conversation', sourceId: 'task_…', rawText, timestamp }`. |

**Important:** on the plain-chat path the model replied *"Of course I remember, silly! How could I forget something as lovely as your favorite oolong green tea?"* while **nothing was stored**. The user-facing model asserts a memory that does not exist.

### 4b. End-to-end sequence (all executed)

1. **Teach** (agent-delegated) → concept `concept_1cceeh4` stored in `krisha_learning_mechanism_v1`.
2. **Ask her to explain it** → retrieved and answered correctly.
3. **Separate task requiring the concept** ("Which library do I use for pressure sensor calibration?") → correct answer, and the request body carried the learned block.
4. **Restart the application** → page reload, browser restart, server restart and tray-host restart all performed; store survived every time.
5. **Another task in a brand-new conversation** (`messagesInActiveConvo: 1`, only the welcome message) → answer: *"You use Solventum for your pressure sensor calibration, Darling."* — retrieved from the persisted store, **not** from chat history.

### 4c. Correction flow

| Requirement | Result |
|---|---|
| Store the correction | **Partial.** The correction statement is stored as a **concept** (`note wrong gateway`, confidence 0.82, provenance source `conversation`, rawText + timestamp preserved) and is retrieved and applied — reply: *"I've noted that 8080 was the wrong one, so you should be using 8443 for your gateway traffic now."* |
| Stored **with provenance** as a correction record | **NO in production.** `corrections` stayed at **0** after a real correction. `LearningOrchestrator.processCorrection` → `ErrorAnalysis.analyzeError` → `AcademyLearningService.submitCorrection` have **no production caller**; nothing in the UI ever invokes them. |
| Correction record machinery itself | **Works** when invoked: produced `scorr_…` with `cause: incorrect_knowledge`, `evidence: ["Context: …"]`, `validatedAt`, `conceptIds`, and a linked concept whose provenance is `source: 'correction'`, `sourceId`, `rawText`. After a reload the live app picked it up and the chat block contained `[KRIX CORRECTIONS] • Avoid "The Krisha gateway listens on port 8080." → Instead: The Krisha gateway listens on port 8443 in production.` → model replied *"It's 8443, Darling!"* |

**Conclusion:** the correction pipeline is implemented and functional but **unreachable from the application UI**.

---

## 5. Natural-language understanding

Executed against the **real** `LearningIntake` / `ConceptFormation` modules with the **real** `DEFAULT_LEARNING_CONFIG`, inside the running app's own origin.

| Input | Classified as | Candidate? | Concept label |
|---|---|---|---|
| "My favourite editor is Neovim and I use it for all Go work." | `new_knowledge` (0.65) | yes | "My favourite editor" |
| "No, that's wrong — the correct deployment port is 8443, not 8080." | `correction` (0.82) | yes | **"no wrong correct"** (garbage) |
| "What is the capital city of Portugal?" | — | no | — |
| "Which port does the Krisha deployment use?" | — | no | — |
| "If I were to migrate the database, the plan is to use dual writes first." | `new_knowledge` (0.65) | **yes (should be rejected)** | "if migrate database" |
| "The Krisha service is not running on port 8080 anymore." | `new_knowledge` (0.65) | yes | "Krisha service" |
| "Last Tuesday we deployed the new build to the staging environment." | — | no | — |
| "I am really upset and my heart is heavy about everything today." | `new_knowledge` (0.65) | **yes (should be rejected)** | "I am really upset and my heart" |
| "I am currently working from the office until Friday this week." | — | no | — |
| "The meeting is on Tuesday I guess, maybe Wednesday actually." | `new_knowledge` (0.65) | **yes (should be rejected)** | "meeting" |
| **"My cat died."** | — | **no** | — |
| **"My cat died last Tuesday and I have been sad ever since."** | — | **no** | — |
| "Thanks, that sounds great!" | — | no | — |
| "my api_key = sk-… and it is secret" | — | no | — |

**Regression case `"My cat died."`: the Learning Mechanism never creates a concept named "died".** An exhaustive scan of every produced concept label for `/died/i` returned an empty list.

### The "cat named died" bug is NOT in the Learning Mechanism

Live proof against the running server:

```
POST /api/memory/extract  {"userMessage":"My cat died.", …}
→ {"newMemories":["Has a cat named died"]}
```

**Responsible subsystem: the Phase-2 Memory Extraction path**, not the Learning Mechanism.

- `server.ts:2429` — `const petMatch = text.match(/(?:i have a|my)\s+(dog|cat|pet|puppy|kitten)\s+(?:named|called)?\s*([a-zA-Z]+)?/i);` → both the name group and its "named/called" prefix are optional, so the next word is captured as the pet's name regardless of tense. `"My cat died."` → "Has a cat named died"; `"My cat is sleeping"` → "Has a cat named is".
- `src/agent/memory/memoryService.ts:76` — `/\bmy\s+(?:dog|cat|pet|…)\b/i` marks the sentence a durable `long_term` memory, so it is persisted.

No change was made to this subsystem, as instructed.

---

## 6. Resource efficiency

| Check | Result |
|---|---|
| Continuous background model | **None.** 45 s idle window with no user input: `modelCalls` 51 → 51, `routes` 7 → 7. Only `GET /api/approvals/presence` (×2) and `/api/health` (×1, my own probe). |
| Learning API cost | **Zero.** The Learning Mechanism is entirely local and deterministic — it makes no model calls. |
| Queue limit | **Enforced.** `maxQueueSize: 50`. 119 distinct items pushed → queue length exactly 50. |
| Priority eviction | **Works.** A priority-9 item was accepted and displaced a low-priority item; queue stayed at 50. |
| Duplicate events | **Suppressed.** Identical idempotency key rejected on the second `enqueueItem`. Re-sending the identical correction message in the live app created **0** new concepts (only an experience record). |
| Learning failures block conversations | **No.** With a poisoned item (formation step throwing), `drainQueueCycle()` processed both items, threw nothing outward, and drained the queue. Per-item `try/catch` (`learningOrchestrator.ts:286`) plus `queueMicrotask` scheduling keep the conversation path unblocked. The `learningProvider` call in `AgentCore` is wrapped in `try/catch` (`agentCore.ts:279`). |
| Bounded & cancellable | **Yes.** `maxConcurrentTasks: 2`; `cancelPending()`/`resumeQueue()`; `cancelQueueItems` removed all 50 queued items. |

---

## 7. Failures and missing connections

| # | Finding | Responsible subsystem / file |
|---|---|---|
| 1 | **Plain chat never reaches the learning intake.** `USER_MESSAGE` is emitted only by `AgentCore.submit`; the chat flow bypasses the Agent Core entirely. Ordinary conversation is never taught, and the model still claims to remember. | `src/agent/agentCore.ts:143` (only emitter) + `src/App.tsx:1540` (chat/agent branch) |
| 2 | **Learned context stops at `ToolContext` on the Agent Core path.** No tool forwards `ctx.learnedContext` into any model request. The acceptance criterion "apply it through her normal Agent Core" is met only through the chat path. | `src/agent/agentCore.ts:860` + tool layer |
| 3 | **Correction records are never created in production.** `processCorrection` / `analyzeError` / `submitCorrection` have no caller; corrections land as plain concepts with no cause/evidence/validatedAt. | `src/agent/learning/learningOrchestrator.ts:397`, `errorAnalysis.ts:33` |
| 4 | **Client-supplied `learnedContext` is injected verbatim into the server-side system instruction.** Locally benign, but the server trusts client text as system content. | `server.ts:1831-1837` |
| 5 | **`"My cat died."` → `"Has a cat named died"`** (also `"My cat is sleeping"` → `"Has a cat named is"`). | `server.ts:2429` (`extractHeuristicFacts`) + `src/agent/memory/memoryService.ts:76` |
| 6 | **Chat UI can stay stuck on "Krisha is thinking…"** if the server dies mid-request; the input stays disabled until a page reload. Observed after killing the server under a live request. | `src/App.tsx` chat error path (~2385) |
| 7 | **Intake stores non-facts as facts**: emotional statements, hypotheticals and ambiguous statements all become `new_knowledge`. | `src/agent/learning/learningIntake.ts:101-131` (`classifySegment`) |
| 8 | **Concept labels for corrections are garbage** ("no wrong correct", "note wrong gateway"): the em dash breaks the copula regex in `parseSubjectAndDefinition`, so it falls back to the first three tokens. | `src/agent/learning/conceptFormation.ts:168-201` |
| 9 | **Truncation can break the instruction block** — the 3000-char slice is not line-aware and can drop the closing `[/KRIX LEARNED KNOWLEDGE]` marker. | `src/agent/learning/contextFormatter.ts:69-71` |
| 10 | **Model API degradation during the run:** 50 transient model-call failures; `gemini-3.8-flash`, `gemini-3.7-flash` and `gemini-flash-latest` failed repeatedly while `gemini-3.1-flash-lite` served the traffic. Chat latency spiked to 30–40 s and the waterfall recovered every time. Not learning-related, but it dominates perceived responsiveness. | external model provider |
| 11 | **Learning is per-browser-profile.** The tray host uses the default Edge profile; any other profile is a different Krisha memory. Not shared server-side, not shared between browsers. | by design of `localStorageAdapter` |
| 12 | **Working tree is clean; Antigravity's edits are absent.** `server.ts`, `src/App.tsx`, `src/agent/bridge.ts`, `src/agent/agentCore.ts` and `src/agent/events.ts` are byte-identical to `.git/index` after line-ending normalisation; `src/agent/learning/learningIntake.ts` (including `QUESTION_RE`), `learningOrchestrator.ts` and `learningStore.ts` are unmodified. The `learnedContext` plumbing and the question filter were therefore already part of the delivered "Learning Upgrade" commit. | verified (worktree == index); "index == HEAD" inferred from timestamps (index written 17:57:39, last commit 17:07:39) — not proven, because HEAD's tree objects are packed and no `git` CLI is available |

---

## 8. Files that require changes

Listed for review only — nothing was modified during this verification.

| Priority | File | Change required |
|---|---|---|
| P0 | `src/App.tsx` (chat send path, ~2200-2266) | Feed the chat path into learning, e.g. emit `USER_MESSAGE` on the bus or call `learningOrchestrator.enqueueConversation(text, sessionId, 'conversation')` when sending. Until then, ordinary conversation is never learned. |
| P0 | `src/agent/learning/learningOrchestrator.ts` (candidate processing, ~332) | When a candidate's type is `correction`, route it to `processCorrection` so a `StructuredCorrection` with cause / evidence / validatedAt is persisted, instead of silently degrading to a concept. |
| P1 | `src/agent/agentCore.ts:860` + the tool that performs model calls | Forward `ctx.learnedContext` into the outbound request of the model-backed tool(s) so the Agent Core path benefits from learning. |
| P1 | `server.ts:2429` | Require `named|called` before capturing a pet name, and exclude past-tense verbs, so "My cat died." is not turned into "Has a cat named died". *(Memory-extraction subsystem — outside the Learning Mechanism; no change made.)* |
| P2 | `src/agent/learning/learningIntake.ts` (`classifySegment`) | Reject or down-classify emotional, hypothetical and ambiguous statements instead of storing them as `new_knowledge`. |
| P2 | `src/agent/learning/conceptFormation.ts` (`parseSubjectAndDefinition`) | Make label extraction tolerant of em dashes / punctuation so correction concepts get meaningful labels. |
| P2 | `src/agent/learning/contextFormatter.ts:69-71` | Make the 3000-char cut line-aware and always emit the closing marker. |
| P3 | `src/App.tsx` chat error path | Clear the "thinking" state when the chat fetch fails, so the UI does not stay wedged after a server restart. |
| P3 | `server.ts:1831-1837` | Treat `learnedContext` as untrusted client input (strip control markers / cap per-field) before appending it to the system instruction. |

---

## 9. Verified vs. assumed

**Verified by execution against the running application**
- Orchestrator instantiation, bus attachment, provider wiring, single-init behaviour and listener detach semantics.
- Production persistence adapter = browser `localStorage`, key `krisha_learning_mechanism_v1`; `createFileStorageAdapter` unused in production.
- Survival across page reload, browser restart, server restart and tray-host restart.
- Learned concept reaching the **real** Gemini request and changing the model's answer, in a brand-new conversation.
- Correction stored with provenance, retrieved and applied — including the `[KRIX CORRECTIONS]` block once a correction record exists.
- Full NLU discrimination matrix, including `"My cat died."` producing no candidate and no concept labelled "died".
- `"My cat died."` → `"Has a cat named died"` reproduced live on `/api/memory/extract`.
- Idle behaviour (no background model), queue bound, priority eviction, de-duplication, cancellation and per-item failure isolation.
- Working tree equals `.git/index` for every audited file.

**Reasoned / inferred, not executed**
- Survival across a **Windows restart** (cannot reboot the machine mid-session; localStorage is on-disk in the browser profile, so survival follows by construction).
- "Index == HEAD" — inferred from the index mtime (17:57:39) versus the last commit (17:07:39); HEAD's tree objects are packed and no `git` CLI is installed to compare directly.
- The `learnedContext` block reaching the model through the **maps-grounding** branch (`server.ts:1887`) — same `systemInstruction` object is passed, but no grounding run was exercised during the verification window.
- The tray host's own Edge window (default profile) was not driven interactively — Edge refuses `--remote-debugging-port` on the default profile — so the tray's default-profile store was only observed to contain the app's own `krisha_*` keys, not a full teach/recall cycle.

**Explicitly NOT verified**
- Any behaviour of the Windows tray host under the user's *default* Edge profile for the Learning Mechanism specifically.
- Production (bundled `dist/server.cjs`) behaviour — the tray host and all runs used the `npm run dev` path (`tsx server.ts`), which is what `windows/krisha-tray.ps1` launches.

---

## 10. Final acceptance criterion

> *Krix can learn something, retain it after a genuine application restart, retrieve it in a separate conversation and successfully apply it through her normal Agent Core.*

**Met, with one qualification.** Learning, retention across page reload / browser restart / server restart / tray-host restart, retrieval in a separate conversation, and application by the live model were all demonstrated end-to-end in the running application.

**Qualification:** "through her normal Agent Core" is only satisfied for the **chat** path. On the Agent Core's own delegated path the learned context reaches `ToolContext` but no model ever sees it, and the chat path — where learning actually happens — never emits `USER_MESSAGE`, so ordinary conversation is never taught. A user who teaches Krix a fact in normal chat gets a confident "Of course I remember!" and nothing stored.
