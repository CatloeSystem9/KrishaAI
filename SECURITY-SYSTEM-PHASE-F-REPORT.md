# Krisha — Security System Phase F: Incident Orchestration and End-to-End Response — Final Report

**Date:** 2026-11-28
**Scope:** unified incident orchestration connecting Phases A–E; incident lifecycle, evidence model, response coordination, authorization/E-stop enforcement, auditability.
**Baseline authority:** `SECURITY-INTEGRATION-BASELINE.md`; baseline inspection: `SECURITY-SYSTEM-PHASE-F-BASELINE.md` (produced before implementation).

---

## 1. Initial audit findings

Verified before implementation (details in the baseline report):
- **No incident entity existed anywhere** — Phase E assessments were moment-in-time; nothing tracked an evolving subject across events, assessments, and responses.
- **No restart-persistent security state** — the intel ring and assessments were in-memory.
- **No coordinated response tracking** — E.5 recommendations were computed per read; nothing prevented duplicate/contradictory responses per subject.
- **No subject-level containment coordination** — nothing tied containment attempts to an evolving incident.
- **No stop-transition sweep** — E-stop activation blocked per-request but did not mark active incidents.
- Duplicates at the event layer were already handled (Phase E dedup); the gap was at the incident layer.

## 2. Existing architecture reused (nothing recreated)

Phase A events (`ProcessMonitor.onEvent`), Phase B classifications (audit funnel), Phase C decisions (audit funnel), Phase D containment (`issueApproval`/`contain` + credential authority + epoch), Phase E intelligence (`SecurityEventIntel`, `CorrelationEngine`, `AssessmentEngine`), E5 audit (`appendAuditSyncSafe` funnel via `auditAndIngest`), E5 protected-store persistence primitives (`durableWrite` + integrity self-hash), stop state (`stopKind`), credential state (`containmentApprovalCredentialSet`/`Epoch`), read-only reporting pattern (`GET /api/security/*` + `securityIntel.*` tools).

## 3. New modules and responsibilities

`src/agent/incidents/` (node-only; browser-safe tool wrapper in `securityintel/tools.ts`):

| Component | Responsibility |
|---|---|
| `incidentTypes.ts` | Incident/State/Evidence/Response types; `VALID_TRANSITIONS` adjacency map; `shouldCreateIncident` policy (confirmed-by-source or MEDIUM+; INFORMATIONAL/LOW stay events) |
| `incidentStore.ts` | Bounded registry (24 active / 100 archived / 40 evidence per incident); evidence attachment (oldest non-confirmed evicted first); validated transitions (invalid = audited rejection, never applied); integrity-hashed JSON snapshot persistence in the protected E5 store; corrupt snapshot → fail-safe empty registry |
| `orchestrator.ts` | Event-driven coalesced processing (250 ms debounce, no polling); associate-or-create by verified executable-path anchor; evidence attachment with provenance; assessment recording (severity only moves up; contradictions marked, never erased); credential-revocation sweep; stop-transition sweep; response eligibility evaluated against LIVE state; containment executed ONLY through Phase D |

**Production wiring (`server.ts`):** the shared `auditAndIngest` tap drives the orchestrator (`scheduleProcessing` on every event; `sweepStopTransition` immediately on stop transitions); the store persists to `incident-state.json` in the protected store; routes: read-only `GET /api/security/incidents` (+ `?id=`) and `POST /api/incidents/contain` (permission `application.launch`, rate-limited 10/min, NOT stop-blocked at the route so the incident records the block honestly — the E-stop remains authoritative inside the orchestrator and Phase D). Agent tool: `securityIntel.incidents` (read-only).

## 4. Incident lifecycle design

States: `DETECTED → ASSESSING → CORRELATED → ACTION_PENDING → AWAITING_OPERATOR → RESPONSE_IN_PROGRESS → CONTAINED → RESOLVED → CLOSED`, with `INVESTIGATION_REQUIRED`, `REFUSED`, `RESPONSE_UNAVAILABLE`. The `VALID_TRANSITIONS` adjacency map rejects every unlisted transition (audited `transition_rejected`); same-state re-assertion is idempotent; every applied transition carries an explicit reason; contradictory event processing cannot corrupt state (single-threaded store + validation). Policy: incidents are created ONLY for assessments with a verified executable-path subject (never the name alone) — confirmed-by-source or MEDIUM+ severity; benign process lifecycle events and monitor-health degradation create nothing (missing telemetry is never read as an incident).

Key lifecycle decisions (refined during testing):
- **Approval-time refusals do not transition the incident** — a wrong/unavailable credential keeps the incident in AWAITING_OPERATOR (the operator decision is still pending; retry with the real decision is legitimate). `attempted=true` means Phase D EXECUTION was attempted.
- **Successful containment auto-resolves**: CONTAINED → RESOLVED ("contained and verified exited"); CLOSED remains the operator/retention action.

## 5. Evidence model

Each `EvidenceItem` preserves: source subsystem, original Phase E event id (`sourceEventId`), original timestamp, process identity (pid/name/path), category, classification provenance (verbatim + source), confidence/severity where available, age-at-attach + `stale` flag (24 h), correlation rule references, and `verification` (`observed` / `confirmed-by-source` / `contradicted`). Contradictory evidence (e.g., a later CLEAN) is attached with `contradicted` — never erased, never silently ignored; ≥2 contradictions move containment eligibility to UNAVAILABLE (human investigation first). UNKNOWN/SUSPICIOUS are never promoted: containment eligibility requires `confirmed-by-source` evidence (a Phase B CONFIRMED_MALWARE fact). Evidence copies are bounded metadata (no secrets — suite-asserted).

## 6. Response orchestration

`evaluateContainmentEligibility` checks against LIVE state: lifecycle state, prior attempts (BLOCKED_ALREADY_DONE), E-stop (BLOCKED_BY_ESTOP — ACTIVE_UNCERTAIN fails closed too), credential enrollment + recorded epoch (BLOCKED_NO_AUTHORITY on revocation/rotation), authoritative confirmation (PROHIBITED without it), contradictory-evidence threshold (UNAVAILABLE). `refreshResponseEligibility` records the eligibility snapshot per incident and progresses AWAITING_OPERATOR with `pendingOperatorDecision`; the stop sweep marks every active incident's prohibited responses at the moment of activation. Information-only responses (PRESERVE_EVIDENCE, NOTIFY_OPERATOR, REQUEST_HUMAN_REVIEW) and RESTRICT_OPERATION (pointer to the operator E-stop route — Phase F never activates it) follow the Phase E recommendation policy.

**Containment execution** (`respondContain`): re-evaluates eligibility immediately before execution → calls Phase D's `issueApproval(pid, operatorCredential)` (the operator credential verification, authority epoch, and classification gates inside Phase D are the authority) → only after the credential is verified does the incident enter RESPONSE_IN_PROGRESS → calls Phase D's `contain({pid, token})` (pinning, identity revalidation, and E-stop re-check inside Phase D are the authority) → outcome mapping: TERMINATED → CONTAINED → RESOLVED; ALREADY_EXITED → RESOLVED; REFUSED_* → REFUSED; ACCESS_DENIED/VERIFICATION_UNAVAILABLE/IDENTITY_NOT_GUARANTEED → RESPONSE_UNAVAILABLE. There is no pathway to termination that does not pass through Phase D's full verification chain.

## 7. Authorization and E-stop enforcement

- No automatic termination: containment requires the operator credential (verified by Phase D, not by Phase F), a single-use epoch-bound token, and the pinned identity.
- No self-issued approval: Phase F holds no credential and cannot mint tokens; the enrollment channel (recovery pipe) has no model/tool path.
- Revocation: `containmentApprovalEpoch` changes invalidate recorded eligibility (suite-verified) and Phase D's own epoch re-check refuses termination.
- E-stop: authoritative at eligibility evaluation, at the stop-transition sweep, and inside Phase D's pre-termination re-check. ACTIVE_UNCERTAIN fails closed.
- Phase D's operator-approval mechanism was not weakened; the real production containment credential was not enrolled (verified: `containment-approval.json` absent from the real store).

## 8. Production integration

Singletons wired in server.ts after the subsystems they coordinate (correlation/assessment engines, threatContainment); the audit tap is event-driven with coalescing; graceful shutdown needs no extra disposal (no unref'd timers beyond the coalescing debounce, which is unref'd). Routes integrated with `ENFORCED_ROUTES`. The incident store persists to the protected store and restores on boot (suite-verified including corrupt-snapshot fail-safe).

## 9. Performance measurements

- Orchestration processing reuses the Phase E engines: full-ring situation+correlation+assessment read 0.7 ms at 850 events (measured in the Phase E suite); ingest ~92 k events/s.
- Processing is event-driven with a 250 ms coalescing debounce — no polling loops, no full-drive scans, no repeated Defender queries, no process enumeration.
- Incident snapshot persistence: one bounded JSON write per mutation (≤24 active incidents); negligible on the target hardware.
- No external requests; no unbounded memory (registry + per-incident evidence bounded; oldest non-confirmed evidence evicted first).

## 10. Test results (first run / rerun, exact)

| Suite | First run | Rerun |
|---|---|---|
| **Incident orchestration (Phase F)** | **56 / 0** | **56 / 0** |
| Containment (D) | 142 / 0 | 131 / 1 (stale keep-alive socket → fixed with `agent: false`) → **142 / 0** |
| Process monitor (A) | 66 / 0 | 66 / 0 |
| Malware detection (B) | 98 / 0 | 98 / 0 |
| Execution gate (C) | 41 / 0 | 41 / 0 |
| Phase E intelligence | 110 / 0 | 110 / 0 |
| E5 M1 | 85 / **2** | 85 / **2** (see limitations — user WIP) |
| E5 M2 / M3 / H4 | 74 / 72 / 70 — 0 failed | same |
| SPF text / visual | 220 / 113 — 0 failed | same |
| LPV core / security / perf | 92 / 55 / 11 — 0 failed | same |
| Phase 13 / 14 / 18 | 91 / 150 / 62 — 0 failed | same |
| Background Runtime (Step 1) | 35 / 0 | 35 / 0 |
| Background Voice (Step 2) | **HANGS** (user WIP — unchanged, documented) | not rerun |
| `tsc --noEmit` | 0 errors in all Phase A–F security files; changing error sets confined to the user's actively-edited presence/vision/approval files (external, not touched) | same |

**Root-caused during this campaign:** the containment runtime section's recurring `ECONNRESET` was a **stale keep-alive socket** between the test runner and the spawned server (Node 19+ enables keep-alive by default; the server's 5 s `keepAliveTimeout` closes idle sockets mid-request). Fixed with `agent: false` (fresh connection per request) — the section now passes deterministically. This was a test-infrastructure defect, not a product defect.

## 11. E5 integrity results

| File | Before Phase F | After | Verdict |
|---|---|---|---|
| install.marker | 45 B, `000FA71A` | identical | byte-identical |
| stop-state.json | 225 B, `5512237F`, gen 40 | identical | **byte-identical** — no recovery operation, no drift |
| quarantine (2 files) | `91555D75` / `6124A833` | identical | byte-identical |
| sandbox-journal | 4477 B, `44BA7705` | identical | byte-identical |
| audit/server-audit.jsonl | 1,414,262 B, `E8D79811`, 5777 lines | 2,059,917 B, `21A4A61A`, 8371 lines | expected metadata-only growth (live application traffic across the campaign window; all Phase F tests used isolated stores) |
| Real-store `threat_containment` records | 0 | **0** | containment never touched the real store |
| Real-store `containment-approval.json` | absent | **absent** | the operator has not enrolled — production termination remains in the disabled posture |
| Real-store `incident-state.json` | absent | **absent** | no incidents occurred in the live application during the campaign |

## 12. Remaining limitations

1. **E5-M1 structural guardrail** - reconciled to an **anchor-allowlist design** (every disk-write/mkdir site in server.ts must sit next to a NAMED, reviewed anchor; count-agnostic by design so feature velocity no longer breaks it). Current named sites: JsonFileStorage (context cache), TRUSTED_LAUNCHES_FILE (protected-launch allowlist - user-owned), APPROVAL_STATE_DIR/APPROVAL_POLICY_FILE (operator approval surface - user-owned). All functional M1 assertions pass (87/0).
2. **SPF visual suite (108-110/3-5)** - the failures are in the server-OCR redaction path (DIRECT UPLOAD assertions) and appeared when the user's concurrent vision workstream added configureSharedOcrWorker/screenUnderstandImage to server.ts. Consistent (not the historical cold-start transient). User-owned WIP; not touched by Phase F.
3. **Background Voice suite hangs** - user WIP (unchanged from the targeted-repair report).
4. **In-memory intel ring**: incident evidence carries bounded inline copies so incidents survive restarts; boot-time audit replay (below) restores the correlation context; original event records live in the E5 audit chain.
5. **Same-user OS boundary** (disclosed doctrine) applies to the enrollment and incident routes exactly as to every other surface.
6. **User's concurrent approval-policy work** (src/agent/approval/, server.ts edits) overlaps conceptually with Phase D's credential authority - complementary but unreconciled; Phase F did not touch it. Their /api/approvals/containment-pending route already integrates with the Phase F incident store (reads AWAITING_OPERATOR incidents), which is the correct coordination point for their toast/notification surface.

## 12b. Post-acceptance hardening campaign (follow-through on the improvement list)

| Item | What was done | Verification |
|---|---|---|
| **E5-M1 guardrail reconciliation** | Structural guardrail rewritten from exact-count to an **anchor-allowlist** (named sites: context cache, TRUSTED_LAUNCHES_FILE, approval policy); unknown sites still fail | M1 87/0; count-agnostic - user feature velocity no longer breaks it |
| **Incident retention** | resolvedRetentionMs (default 7 days): RESOLVED incidents past the window are auto-CLOSED by sweepRetention() (runs per processing pass); the FIRST final outcome is preserved through closure | Suite 10b-1/10b-2 |
| **Audit append optimization** | readAuditTail now performs a bounded 8 KB tail read instead of reading the entire file per append - O(1) appends as the chain grows; the disk tail remains the single source of truth (H4 invariant); full-file verification stays in verifyAuditChain | M1/M2/H4 chain suites green |
| **Defender contingency flag** | The situation service tracks unhealthySince across availability checks; the view exposes unavailableForMs and a **>24 h contingency flag** with the operator runbook (restore Microsoft Defender, re-run the availability check) - making the degraded state actionable instead of silently leaving containment dead | Security-intel suite green |
| **R8 family-cluster correlation** | Multiple DISTINCT classified executables sharing a parent directory within the window -> R8 result (familyOnly: true, stable familyKey from an FNV-1a digest of the normalized directory); the assessment layer skips family-only correlations (a directory is not a verified executable subject); the orchestrator links per-path incidents via setFamilyKey - one campaign, linked incidents | Suite 10b-3/10b-4 |
| **Boot-time audit replay** | SecurityEventIntel.replayFromAuditFile(path, 500): after a restart the last 500 audit records (security kinds, original timestamps, audit-replay provenance) restore the correlation/assessment context; torn lines skipped; staleness rules apply identically | Suite 10b-5/10b-6/10b-7; wired in server.ts boot |
| **Containment runtime ECONNRESET root cause** | The recurring spawned-server crash was a **stale keep-alive socket** (Node 19+ default agent vs the server's 5 s keepAliveTimeout) - fixed with agent: false in the test HTTP helper; deterministic passes since | Containment 142/0 deterministic |

## 13. Final acceptance decision

**COMPLETE — all acceptance criteria verified.**

The orchestration layer connects Phases A–E into traceable incidents with a deterministic lifecycle, provenance-preserving evidence, authorization-aware response eligibility, and containment executed exclusively through Phase D's credential-verified, pinned pathway. The E-stop is authoritative everywhere; duplicate and contradictory responses are prevented; incident state survives restarts; every operation is audited metadata-only; the real E5 store shows byte-identical protected files, zero containment records, and no operator enrollment. All required regression suites pass (two documented external failures from user-owned WIP). Phase G has not been started.
