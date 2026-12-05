# Architecture: Options and Recommendation

Status: **Proposed (5 Dec 2026). Waiting for Bailey's approval.**

## 1. Why the last attempt failed (root causes, not symptoms)

From the handover and the source code:

1. **Everything shared one global lock and one global "stop" flag.** A harmless error in one manual edit set `BB_12G_REVIEW`, which blocked *all* order syncing and restocks. One problem stopped the whole show.
2. **Order placement depended on inventory checks.** Placing a buyer re-read and re-verified whole sheets and stock, so a slow or failed stock read blocked buyer names.
3. **The spreadsheet was the database.** Cells have no transactions, no uniqueness rules and no row locking. Concurrency was simulated with snapshots and comparisons, which failed when two people typed at once (incidents A–C).
4. **Webhooks were not durable.** The Worker acknowledged TikTok, then forwarded the event with nothing to store or retry it. Duplicates raced each other.
5. **Time-window order routing.** Orders were assigned to rounds by restock timestamps and a fixed cutoff, which is fragile for delayed payments and breaks after 7 days.
6. **Apps Script limits.** Executions took 8–43 s, triggers are opaque, and deploys must be versioned by hand.

## 2. Options considered

| | A. Fix Google Sheets + Apps Script | B. Low-code (Airtable/Firebase + Zapier) | C. Cloudflare only (Workers + Durable Objects + D1) | **D. Postgres + one TypeScript backend (recommended)** |
|---|---|---|---|---|
| Concurrency safety | Poor: no transactions | Weak: limited transactions | Strong: one Durable Object serializes a board | **Strong: database transactions plus uniqueness rules** |
| Speed during streams | 8–40 s observed | Seconds; automation steps add delay | Very fast | **Sub-second for DB writes; TikTok API is the bottleneck** |
| Durable webhook intake | No | Depends on vendor | Yes (Queues) | **Yes: stored in the DB before the 200 response** |
| Testability (full workflows, faults) | Very hard | Hard | Good | **Excellent: standard tools, a real Postgres in tests** |
| Maintainability / hiring help later | Low | Medium | Medium: platform-specific model | **High: the most common stack there is** |
| Cost per month | ~$0 | $20–100+ | ~$5–15 | **~$35–60** |
| Ease for Bailey | Familiar, but fragile | Familiar UI | Hidden | **Web app plus one health page** |

**Why not C (Cloudflare only)?** It is fast and cheap, and you already use Cloudflare. But its data model (per-object storage) is less familiar to future developers, reporting across boards is harder, and its local testing of failure cases is less mature. If cost became critical it would be the next choice; the domain code would carry over.

## 3. Recommended stack (Option D)

| Part | Choice | Why |
|---|---|---|
| Language | **TypeScript** everywhere | One language for server, UI and tests; type-checks catch mistakes before runtime |
| Database | **PostgreSQL** (managed) | Transactions, row locks, and a unique rule "one active claim per spot" that makes overwrites *impossible*, not just unlikely |
| Backend | **Node.js + Fastify**: one API/webhook service plus one worker process | Simple, fast, well known |
| Job queue | **Postgres-backed queue** (graphile-worker or pg-boss) | No extra service; jobs are durable and retried with backoff |
| Real-time | **WebSockets** fed by Postgres LISTEN/NOTIFY | Console and display update in well under a second |
| Front end | **React + Vite**, mobile/tablet-first operator console, separate display pages | Big touch targets; display pages work as OBS / LIVE Studio browser sources |
| Hosting | **Render** (web service + background worker + managed Postgres) | One dashboard, automatic deploys from GitHub, zero-downtime deploys, daily backups plus point-in-time recovery |
| Code and CI | **Private GitHub repo + GitHub Actions** | Every change runs the full workflow test suite before it can deploy |
| Environments | local → **staging** (fake TikTok) → **production** | Production never sees untested code |
| Error tracking | Sentry (free tier) plus uptime monitor | You get alerts, not silence |

Estimated cost: Render web service ~$7–25, worker ~$7, Postgres 1 GB ~$19, staging ~$13 ⇒ **about $45–65/month** (prices from render.com/pricing, Dec 2026).

## 4. How it works

```
TikTok ──webhook──▶ [Intake endpoint] ──store raw event (≈10 ms)──▶ 200 OK
                          │
                          ▼
                    events table ──▶ [Order processor] ──fetch order──▶ TikTok API
                                            │
                                            ▼
                   ┌────────────── Postgres (source of truth) ───────────────┐
 Operators ──▶ [API] ──claims, flips, rollovers (one transaction each)──▶    │
                   │   rounds · spots · claims · offers · conflicts · audit  │
                   └───────┬───────────────────────────┬─────────────────────┘
                           │ NOTIFY                     │ desired stock changed
                           ▼                            ▼
              [WebSocket hub] ──▶ consoles,   [Inventory sync] ──set 0/1, re-read──▶ TikTok API
                                 display pages
 [Catch-up poller] every 30–60 s (live) / 5 min (idle) ──▶ finds missed orders
 [Token keeper] refreshes TikTok tokens daily
```

### Core design rules
1. **The database is the truth.** TikTok stock is a *copy* the app keeps in sync, and the sheet is gone.
2. **Separate pipelines.** Order intake, order placement, inventory sync and display are independent. A failure in one never stops the others.
3. **Small locks, not a global lock.** Each action locks only the spots it touches. Two operators on different divisions never wait for each other.
4. **No overwrite, by construction.** The database refuses a second active claim on a spot. The losing claim becomes a **conflict** in the operator inbox with one-tap fixes (move to next round, pick another division, flag for refund).
5. **Offers, not time windows.** When the app sets a SKU's stock to 1 for a round, it records an *offer*. A paid line for that SKU consumes the open offer. Since stock is never above 1, there is never more than one open offer per SKU, so attribution is clear even for delayed orders.
6. **Desired-state stock sync.** The app computes what each SKU's stock *should* be (1 = open and unclaimed, else 0). The sync job makes TikTok match, then re-reads to confirm. Writing 0 is always safe to retry. Writing 1 happens once per offer and only after checking there's no unrecorded sale.
7. **Scoped quarantine.** If something is ambiguous (for example, stock is 0 on TikTok but no order explains it), only that SKU is marked "needs attention". Everything else keeps working.
8. **Everything is recorded.** An append-only audit log records each event, claim, flip, stock write and operator action, with who did it and when.
9. **Manual mode per board.** One switch stops automated stock writes for a board (orders are still recorded). Leaving manual mode shows a reconcile screen: TikTok stock vs app, with suggested fixes.

### Data model (first draft)
`shops` (TikTok connection, encrypted tokens) · `breakers` · `boards` (breaker + shop + level config) · `listings` (product, level, format, SKU per division) · `rounds` (board, level, number, status, locked format, listing) · `spots` (round, division) · `claims` (spot, kind, buyer, source ref, status; **unique active per spot**) · `offers` (SKU, round, opened/consumed) · `cards` (round, card #, flipped division, awards) · `transfers` · `orders` / `order_lines` (raw + normalized) · `webhook_events` · `stock_states` (desired, last written, last confirmed) · `conflicts` · `jobs` · `audit_log` · `users`/`roles`.

## 5. The simulator ("Fake TikTok Shop")

A separate small service that copies the TikTok endpoints we use (order detail, order search, product get, inventory update, token refresh) and **sends signed webhooks**. It has controls to inject faults:

- duplicate, late, out-of-order or missing webhooks
- 429 throttling, 5xx errors, timeouts, and "write succeeded but response lost"
- orders paid long after creation, cancellations after payment, ON_HOLD → paid
- a "Seller Center" panel to change stock by hand, simulating external edits
- a buyer storm generator (for example 100 orders in 60 s across divisions)

The automated tests use it, and so does **Rehearsal mode**, where Bailey and staff can run a mock stream end to end with fake buyers.

## 6. Security
- Secrets (app secret, tokens) are only in Render's encrypted environment and an encrypted DB column. They never appear in Git, logs or the browser.
- Display pages are read-only, behind an unguessable link, and show only display names.
- Logs mask order IDs and buyer names beyond what's needed to debug.
- Staff log in individually; destructive actions (clear all, manual mode off, stock override) need the manager role and a confirmation.
