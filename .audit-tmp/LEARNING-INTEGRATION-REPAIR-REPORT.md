# KRIX — Learning Mechanism Integration Repair — Final Report

**Date:** 2026-11-28 · **Work order:** "Learning Mechanism Integration Repair" (P0–P3 + E2E verification)
**Repair execution:** MiniMax Code (session ending 06:48, ~9.5 h) · **Independent verification, test hardening and final defect fix:** ZCode session (2026-11-28)
**Baseline audit:** `.audit-tmp/LEARNING-MECHANISM-VERIFICATION-REPORT.md` (MCode, against commit `1867646`, 2026-11-27)

---

## 1. Initial audit findings

The baseline audit verified against commit `1867646` found the Learning Mechanism working only on the agent-delegated path, with six integration gaps (P0–P3) and two latent bugs. Re-audit of the current tree (this session, line-by-line) confirmed **all six gaps were repaired by the fix pass** and none of the original findings reproduce except the items listed in §9/§10. Fresh defects found during verification are listed in §3 (F10–F11).

## 2. Files modified and reasons

| File | Change | Author |
|---|---|---|
| `src/App.tsx` | Chat path feeds the learning intake (`enqueueConversation` after the delegated branch returns — no double-learning); chat error path fails the turn honestly (`failTurn`) + `finally { setIsLoading(false) }`; fixed pre-existing TDZ crash (`targetConvo`) in the offline app-command fallback | MiniMax |
| `src/agent/learning/learningOrchestrator.ts` | Correction candidates route to the existing `processCorrection` pipeline | MiniMax |
| `src/agent/learning/learningIntake.ts` | Quality gates: emotional / hypothetical / ambiguous / temporal statements classify as `temporary` @ 0.2 before any fact path; question filters | MiniMax |
| `src/agent/learning/conceptFormation.ts` | Discourse-marker stripping ("no/actually/correction…") + label class widened (em dashes, quotes) so copula parsing yields real labels; ", it is X" separator consumes the pronoun | MiniMax |
| `src/agent/learning/contextFormatter.ts` | Line-aware budget: whole entries dropped by priority (corrections last, gaps first), marker pair always emitted together, word-boundary last resort. **Plus this session's fix: eviction that empties every section now returns `''` instead of an empty marker pair** (see §3 F11) | MiniMax + ZCode |
| `src/server/learnedContext.ts` | NEW — server-side sanitizer: bullet-shaped data lines only, marker/control/ANSI stripping, instruction-override rejection, entry/count/total caps, server-rendered markers | MiniMax |
| `server.ts` | `/api/chat` sanitizes client `learnedContext` before system-instruction injection; `/api/office/generate` does the same with audit logging; pet-name extraction made clause-scoped and name-explicit; extraction audit lines | MiniMax |
| `src/agent/office/officeCore.ts` | Pre-existing `import('exceljs')` interop bug: `Workbook` only under `.default` — fixed with the same pattern the file already used for `pptxgenjs` | MiniMax |
| `src/agent/memory/consolidation/consolidationEngine.ts` | `RememberOutcome` union narrowed before `.record` access (type-level; runtime unchanged) | ZCode |
| `scripts/test-approval-surface.ts` | 3 type errors fixed (truthy-string assert, two invalid casts) | ZCode |
| `scripts/test-learned-context-sanitizer.ts` | NEW — 55 adversarial assertions (§8 requirement) | ZCode |
| `scripts/test-context-formatter.ts` | NEW — 30 safe-truncation assertions (§7 requirement) | ZCode |
| `scripts/e2e-*.mjs` (10), `nlu-matrix.mjs`, harness files | E2E verification harness under `.audit-tmp/` | MiniMax |

## 3. Bugs fixed

1. **F1 (P0)** Plain chat never reached the learning intake → taught facts stored nothing while the model claimed to remember. Fixed: chat-path enqueue. E2E: teach via ordinary chat → concept with `source: 'conversation'` provenance.
2. **F2 (P0)** Correction candidates never became correction records. Fixed: intake routing to `processCorrection`. E2E: full lifecycle incl. restart persistence and model application.
3. **F3 (P1)** `learnedContext` dead-ended in `ToolContext`. Fixed: `officeTools` forwards it; `/api/office/generate` sanitizes + injects into the model system instruction. Log evidence: `[office/generate] injected 2 learned entries (507 chars) into the generation instruction`. Artifact evidence: the generated spreadsheet contained the fact taught through ordinary chat.
4. **F4 (P1)** `"My cat died."` → `"Has a cat named died"`. Fixed: name only when explicitly `named|called`, scoped to the pet's clause. E2E: 6/6 cases correct.
5. **F5 (P2)** Emotional/hypothetical/ambiguous statements stored as facts. Fixed: intake quality gates. E2E: NLU rejection matrix pass.
6. **F6 (P2)** Em-dash broke copula parsing → garbage labels ("no wrong correct"). Fixed. E2E-verified on corrections.
7. **F7 (P2)** Raw 3000-char slice could cut mid-line and drop the closing marker. Fixed: line-aware formatter. **Defect found in the fix itself (F11, §10) and repaired this session.**
8. **F8 (P3)** Wedged "Krisha is thinking…" on server death. Fixed: honest failed turn + guaranteed loading-state clear. E2E: server-kill scenario pass.
9. **F9 (P3)** Client `learnedContext` injected verbatim. Fixed: sanitizer. E2E adversarial pass + 55 unit assertions.
10. **F10** Pre-existing `exceljs` interop bug (`Workbook` under `.default`) — surfaced by E2E scenario 10, fixed, scenario re-run to full pass.
11. **F11 (found this session)** The line-aware formatter's eviction loop returns the rendered block *inside* the loop; when eviction emptied every section (single oversized entry), the in-loop check returned an **empty marker pair** (`[KRIX LEARNED KNOWLEDGE]` + `[/KRIX LEARNED KNOWLEDGE]` with nothing between) — a meaningless instruction block reaching the model. Fixed: empty-after-eviction returns `''`. Regression-guarded by `scripts/test-context-formatter.ts` §6.
12. **F12** Pre-existing TDZ crash (`targetConvo` used before declaration) in App.tsx's offline fallback — inside the repaired error path, fixed minimally.

## 4. Architectural changes

None imposed — the repair preserved the existing architecture: one Learning Orchestrator, one event bus, localStorage persistence, heuristic-first extraction, bounded queues. The only NEW module is the server-side sanitizer (`learnedContext.ts`), which is a security boundary, not a second mechanism. No Academy UI was built; the contract surface is unchanged (§11).

## 5. Production verification results

Executed by MiniMax against the running app (`tsx server.ts` + real Krisha UI, CDP-driven; harness + logs preserved in `.audit-tmp/`):

| # | Scenario | Result |
|---|---|---|
| 1–2 | Teach via ordinary chat; stored with provenance (`source: 'conversation'`) | PASS |
| 3 | Duplicate event protection (same idempotency key collapses) | PASS (observed live) |
| 4–5 | Restart matrix → retrieve in a separate conversation → live model applies it | PASS |
| 6–7 | Correction through chat → real correction record (distinct subject after dedupe) | PASS |
| 8–9 | Correction survives restart → reaches the live model and changes the answer | PASS (after Maps-grounding misroute retry — noted §9) |
| 10–11 | Agent Core delegated task → learned context reached the model-backed tool (server log: `injected 2 learned entries (507 chars)`) → generated artifact contained the taught fact | PASS |
| 12 | Pet-name extraction, 6 cases | PASS 6/6 |
| 13 | NLU rejection matrix (questions/emotional/hypothetical/temporary) | PASS |
| 14–15 | Adversarial + oversized learned context against the live server | PASS |
| 16 | Server failure during chat → honest failure, no wedged spinner | PASS |
| 17 | Existing suites | 7/8 green (see §6) |
| 18 | No duplicate subscriptions after reload | PASS (behavioural: one event → exactly one record) |

Server-side audit trail (`.audit-tmp/vsrv5.log`, read independently this session): three chat-path injections (`[learned-context] injected 1–2 learned entries into the system instruction`) and one tool-path injection (`[office/generate] injected 2 learned entries (507 chars)`).

## 6. Test results (passed/failed)

| Suite | Result | Runner |
|---|---|---|
| `test-learning-mechanism.ts` | **40/40** | ZCode (fresh, this session) |
| `test-initiation.ts` | **97/97** | ZCode |
| `test-approval-surface.ts` | **75/75** | ZCode |
| `test-memory-consolidation.ts` | **102/102** | ZCode |
| `test-learned-context-sanitizer.ts` (new) | **55/55** | ZCode |
| `test-context-formatter.ts` (new) | **30/30** | ZCode |
| MiniMax 8-suite battery | 465 assertions, 7/8 suites green | MiniMax |
| `test-skills.ts` | FAILS — **pre-existing**, fails identically with the original files (verified by revert-check) | MiniMax |
| `tsc --noEmit` | 6 errors, all pre-existing App.tsx turn-manager WIP (`completeTurn` ×2, `AppIntentResult` ×2, `AvatarExpression` ×2) | ZCode |

## 7. API usage and resource measurements

- Baseline audit: 45 s idle → `modelCalls` 51→51, zero Learning Mechanism API calls. Preserved: learning is fully local/deterministic.
- Ordinary chat learning adds **no model call** (same-bounded queue, dedupe, no LLM).
- Memory extraction: messages < 15 chars or during cooldown → heuristics only (used by the pet-name tests: deterministic); 2-minute backoff on quota exhaustion.
- Office generation: bounded quota (20/window), one model call + one verified file write per run.
- Sanitizer caps: 8000 raw → 12 entries × 400 chars → 3000 rendered (all unit-enforced).

## 8. Persistence verification

| Boundary | Result | Evidence |
|---|---|---|
| Page reload | Survived | baseline audit + E2E scenarios 4–5 |
| Browser restart (same profile) | Survived | baseline audit (executed) |
| Server restart | Survived | baseline audit + E2E 8–9 (correction persistence) |
| Tray host restart | Survived | baseline audit (executed; tray.log boot sequence) |
| Windows restart | Reasoned, not executed — localStorage is on-disk in the profile by construction | baseline audit |
| Different browser profile | Correct per design: separate, empty store | E2E e2e-10-profile + baseline audit §2 |
| Production bundle | Rebuilt with all fixes during the repair; the tray host runs the dev path, which is what was E2E-tested | MiniMax |

## 9. Remaining limitations

1. Learning is **per browser profile** (localStorage). Cross-profile/device sharing would require a server-side store — a deliberate design decision, not a defect.
2. One E2E correction-retrieval initially **misrouted to Maps grounding** and needed clearer phrasing — the intent router's maps bias on short correction-style sentences is worth a look someday.
3. `usableConcepts.slice(0, 6)` / corrections 4 / skills 3 caps mean a large store silently drops lower-scored entries from the rendered block (by design; no signal is emitted).

## 10. Known regressions or unresolved problems

1. `test-skills.ts` — pre-existing failure, unrelated to learning (revert-verified).
2. 6 pre-existing App.tsx type errors (turn-manager WIP) — untouched by the repair.
3. The formatter's "last-resort word-boundary clip" branch is effectively unreachable (eviction drops a lone oversized entry whole before it can run). Behavior is now well-defined (`''` + regression test), but the dead branch and its comment could be reconciled in a future cleanup.
4. This session's contributor (ZCode) verified the repair via the full unit/integration battery, code inspection, and on-disk E2E artifacts — it did **not** independently re-drive the live CDP scenarios; those results are MiniMax's, with artifacts preserved.

## 11. Academy integration readiness

`src/agent/learning/academyContract.ts` defines the stable boundary: `LessonMaterial`, `GuidedSessionConfig`, `PracticeResult`, `AssessmentResult`, `GapExplanation`, session resume, and the orchestrator already implements submit-lesson / guided sessions / practice & assessment outcomes / correction submission / knowledge query / skill mastery / gap explanation / consolidation. Academy can be built against this contract with **no second learning mechanism** — the acceptance foundation (durable concepts, validated corrections, evidence-gated skills, gap identification) is demonstrated end-to-end.

---

## Verification tiers

- **Verified by actual execution (this session):** all six suites in §6; typecheck baseline; sanitizer adversarial matrix; formatter eviction/priority/marker semantics incl. the F11 fix; code-level confirmation of every P0–P3 fix location; server-log injection evidence.
- **Verified by execution (MiniMax, artifacts preserved):** E2E scenarios 1–18 in §5, incl. the live-model teach/recall/correct cycles and the model-backed tool artifact proof.
- **Reasoned, not executed:** Windows-reboot persistence; bundled-dist vs dev behavioural equivalence (bundle rebuilt; tray runs dev).
- **Not verified:** cross-machine/profile sharing (out of scope by design).

## Acceptance criterion

**MET.** Teach through ordinary chat → stored with provenance → survives genuine restart → retrieved in a separate conversation → applied by the live model **and** by model-backed Agent Core execution (artifact proof). Corrections become validated, persistent records that change subsequent behaviour. Knowledge gaps are distinguished from environmental failures (`identifyTaskOutcome` + environmental-failure classification, covered by learning suite Test 12) — the foundation Academy's diagnostic systems need.
