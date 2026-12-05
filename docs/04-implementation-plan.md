# Implementation Plan and Acceptance Criteria

Status: **Proposed (5 Dec 2026)**. Nothing gets built until Bailey approves the plan and answers the blocking questions.

Principles: each phase ends with automated tests passing in CI, plus (where marked 🧑) **one grouped session** with Bailey of 30–60 minutes. Production is touched only in Phases 6–7, and only with Bailey's explicit go-ahead for each step.

---

## Phase 0: Foundations (≈1–2 days)
Build: private GitHub repo, TypeScript monorepo (`server`, `worker`, `web`, `simulator`, `domain`), CI pipeline, staging on Render, secret scanning, these docs moved into `/docs` in the repo.

Acceptance:
- [ ] Every push runs lint, type-check and the full test suite against a real Postgres. A red build cannot deploy.
- [ ] Staging deploys automatically from `main`; production deploys only on a tagged release.
- [ ] A secret-scan check fails the build if a key or token is committed.
- [ ] 🧑 Bailey approves account creation (GitHub repo, Render). Nothing else is needed from Bailey.

## Phase 1: Business engine plus simulator (≈4–6 days)
Build: data model, round state machine, claims, formats, flips, multi-destination awards, transfers, queue, pre-plucks, rollover, clear all, conflict inbox, audit log. Fake TikTok Shop with fault injection.

Acceptance (automated **full-night scenario tests**, each driven end to end through the API):
- [ ] S1 **Normal night**: L3 1-1-1 fills from mixed TikTok and manual buyers → flips → 3 winners land in L2 → L2 fills → winners land in L1 → Main completes → history is correct.
- [ ] S2 **Every format**: 1-0-0, 1-1-0, 1-1-1, 1-1-2, 2-1-1, 2-2-0, including one winner going to 2 destinations.
- [ ] S3 **Direct L3 → L1** and unopened L1/L2 reservations.
- [ ] S4 **Next-round flow**: L3 fills → next round opens → new buyers queue → green pre-plucks → rollover promotes queue and pre-plucks; other levels untouched.
- [ ] S5 **Downstream full**: a source level can't roll over until downstream has room; the two-winner case.
- [ ] S6 **No overwrite**: 50 random concurrent attempts on the same spot (orders + manual + plucks) → exactly one claim, the rest are conflicts, nothing is lost.
- [ ] S7 **Crash safety**: kill the process at every step of rollover and claim → after restart, the state is either fully before or fully after, never half.
- [ ] Domain logic test coverage ≥ 90%.

## Phase 2: Order pipeline (≈3–4 days)
Build: signed webhook intake, event store, order processor, catch-up poller with rolling cursor, offer matching, cancellation and refund flags, token keeper.

Acceptance (against the simulator):
- [ ] O1 Duplicate webhook ×5 → buyer placed once.
- [ ] O2 Webhook lost → poller places the buyer within 60 s.
- [ ] O3 Webhook before payment (UNPAID/ON_HOLD), then paid → placed once, at payment.
- [ ] O4 Order paid 20 min late, after its round moved to resolving → placed by its offer; if the spot was taken, a conflict appears (never an overwrite).
- [ ] O5 TikTok API 429/5xx/timeouts for 2 min → no loss; everything is placed after recovery; operators can keep working the whole time.
- [ ] O6 Out-of-order events → final state correct.
- [ ] O7 Invalid signature → rejected and logged; no processing.
- [ ] O8 Restart and deploy mid-burst → no lost or doubled orders.
- [ ] O9 Latency measured: webhook → visible p95 ≤ 2 s at 100 orders/min.

## Phase 3: Inventory sync (≈3–4 days)
Build: desired-stock calculation, one rate-limited queue per shop, batched writes per product, write-then-verify, offer opening with an order check, external-change detection, scoped quarantine, manual mode with reconcile screen.

Acceptance:
- [ ] I1 Manual claim → stock confirmed 0, p95 ≤ 3 s; 8 rapid manual claims across divisions all reach 0 (the incident A/B/C pattern).
- [ ] I2 Same-spot race (manual claim vs TikTok sale at the same moment) → one owner, one conflict, stock 0, no oversell.
- [ ] I3 Write succeeds but the response is lost → re-read, no blind retry of opening writes.
- [ ] I4 Read failure before write → only that SKU retries; nothing else is blocked.
- [ ] I5 Someone changes stock in "Seller Center" → flagged as an external change; not treated as a new round.
- [ ] I6 Restock while orders are arriving → every order attributed to the right round.
- [ ] I7 Unused format listings stay 0; listings are never deactivated.
- [ ] I8 Manual mode on → no stock writes; off → reconcile screen lists differences and fixes them on approval.

## Phase 4: Operator console, display pages, rehearsal mode (≈5–7 days)
Build: tablet-first console (board view, tap a division to add a buyer, flip entry, pluck picker, rollover button with preview, conflict inbox, health page), display pages (per level, results, next queue), logins and roles, Rehearsal mode.

Acceptance:
- [ ] Browser tests (Playwright) run the S1 night through the real UI with 3 simulated operators plus a buyer storm.
- [ ] Display pages update in < 1 s and survive network drops (they reconnect and resync).
- [ ] Every error message says what happened and what to tap next.
- [ ] 🧑 **Rehearsal 1 (≈60 min)**: Bailey and staff run a mock stream in staging. The feedback list is fixed before moving on.

## Phase 5: TikTok sandbox (≈2–3 days, depends on Q-18)
Build: connect staging to a TikTok Development Shop; contract tests against the real API shapes.

Acceptance:
- [ ] Sandbox order → webhook → placed; inventory 0/1 writes verified; token refresh works.
- [ ] Every assumption in `02-tiktok-api-research.md` marked [Unverified] is now confirmed or corrected.
- [ ] 🧑 Bailey creates the sandbox test accounts (I'll give click-by-click steps; about 15 min).

## Phase 6: Production shadow mode (≈1–2 live streams)
The app connects to the real shop **read-only**: it polls orders and reads stock, with **no** writes and **no** change to the existing webhook. Bailey runs streams the current way (manual fallback), and the app builds a shadow board.

Acceptance:
- [ ] 100% of paid orders during the shadow streams appear on the shadow board, in the right division, with no duplicates (compared against Seller Center).
- [ ] Old integration untouched (confirmed before and after).
- [ ] 🧑 Approval needed: read-only use of the production token.

## Phase 7: Cutover (one planned stream)
Steps, each **only with Bailey's explicit approval**: pause the old Apps Script triggers, point the ORDER_STATUS_CHANGE webhook at the new app, enable stock writes, run a shorter, lower-stakes stream first.

Acceptance:
- [ ] Written rollback plan, tested in staging: one switch to manual mode, plus instructions to restore the old webhook.
- [ ] Live latency measured and reported (p50/p95).
- [ ] 🧑 **Rehearsal 2** on the real shop with inventory closed, then the first live stream with me on standby.

## Phase 8: Multi-breaker and multi-shop, then reports
Build: more shops connected through OAuth, per-breaker boards, isolation tests (one shop's outage doesn't affect another), reports.

Acceptance:
- [ ] Two boards on two shops run S1 at the same time with faults injected into one; the other is unaffected.

---

## Bailey's total hands-on time (estimate)
Answer the questions (≈30 min) · approve accounts (≈10 min) · Rehearsal 1 (≈60 min) · sandbox setup (≈15 min) · shadow streams (your normal streams) · cutover approvals and Rehearsal 2 (≈60 min).

## Definition of done (for any feature)
1. The automated end-to-end scenario covering it passes in CI.
2. Fault tests for its external calls pass.
3. It appears on the health page if it can fail.
4. The docs are updated (requirements, decision log).
5. It's never called "done" on the strength of a preview, a syntax check or one isolated PASS.
