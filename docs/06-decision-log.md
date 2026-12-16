# Decision Log

Each decision records: date, what was decided, why, and its status. Newest at the bottom. Never delete entries; mark them "Superseded by D-n" instead.

| ID | Date | Decision | Why | Status |
|---|---|---|---|---|
| D-1 | 2026-12-05 | Build a new web app from scratch. The Google Sheet and Apps Script are reference only. | Bailey's brief; the sheet can't give safe concurrency (see 03-architecture §1) | Agreed (Bailey's brief) |
| D-2 | 2026-12-05 | Discovery and planning first; no implementation code until Bailey approves the plan | Bailey's brief | Agreed |
| D-3 | 2026-12-05 | Never modify the live integration (Apps Script, sheet, Worker, TikTok webhook registration) or production stock without explicit approval for that specific step | Bailey's brief | Agreed |
| D-4 | 2026-12-05 | Stack: TypeScript, PostgreSQL, Node/Fastify API + worker, Postgres job queue, React, hosted on Render; GitHub + Actions | Reliability, testability, maintainability, cost (03-architecture §2–3) | **Proposed** |
| D-5 | 2026-12-05 | Database is the source of truth; TikTok stock is synced from it (desired-state sync) | Removes the read-verify-everything loop that slowed and broke the old system | **Proposed** |
| D-6 | 2026-12-05 | Order placement is independent of inventory sync | Bailey's requirement; the root cause of incident cascades | **Proposed** |
| D-7 | 2026-12-05 | Orders are attributed to rounds by "offers" (recorded stock openings), not time windows or cutoffs | Delayed and out-of-order orders; the old 7-day window failure | **Proposed** |
| D-8 | 2026-12-05 | One active claim per spot is enforced by the database; conflicts go to an inbox, never overwrite | "Never silently overwrite" | **Proposed** |
| D-9 | 2026-12-05 | Scoped quarantine per SKU/product/shop instead of a global stop flag | The BB_12G_REVIEW global stop blocked unrelated functions | **Proposed** |
| D-10 | 2026-12-05 | Build a fake TikTok Shop with fault injection first; then the TikTok sandbox; then a read-only production shadow; then cutover | Bailey's requirement; no self-purchases | **Proposed** |
| D-11 | 2026-12-05 | Inventory writes use absolute quantities (the API sets absolute values per warehouse, confirmed in the official docs) | Writing 0 is safe to retry; writing 1 happens once per offer | **Proposed** |
| D-12 | 2026-12-05 | One operating breaker per board; read-only live view for other breakers | A1 | Agreed |
| D-13 | 2026-12-05 | Levels configurable 1–3 per board; up to 5 cards per feeder round | A2, A3 | Agreed |
| D-14 | 2026-12-05 | All logic keys on product/SKU IDs; listing titles are ignored | A2 | Agreed |
| D-15 | 2026-12-05 | Credit ledger is in scope (moved up from P2) | A3 | Agreed; details in Q-25 |
| D-16 | 2026-12-05 | Shop order wins a same-spot clash; the manual buyer is auto-moved to an open division in the same round, flagged, with one-tap undo/move/remove | B10 | Agreed |
| D-17 | 2026-12-05 | TikTok cancellation frees the spot (TikTok puts stock back); the app removes the buyer, marks the spot open, and alerts | B9 | Proposed |
| D-18 | 2026-12-05 | No personal logins: one shared console passcode; display pages are read-only with an unguessable link | C15 | Proposed |
| D-19 | 2026-12-05 | Opening any round is always an operator tap; no auto-restock | A7 | Agreed |
| D-20 | 2026-12-05 | Credit ledger in dollars per buyer, not limited to suppy spending; reports dropped for now | B8, D25, C17 | Agreed |
| D-21 | 2026-12-05 | Sandbox needs a brand-new TikTok account (never the personal one) | D18 | Agreed |
| D-22 | 2026-12-05 | Sunday (6 Dec) version: tracker + read-only TikTok order auto-fill (polling every 4 s), no stock writes, hosted on Render (~$13/mo), GitHub repo BucksBreaks/bucks-breaks-control-center. The full plan (stock automation, webhooks, sandbox, shadow mode) continues afterwards. | Bailey chose "Tracker plus auto buyer names" on 5 Dec; Sunday deadline | Agreed |
| D-23 | 2026-12-05 | The app renews the TikTok access token itself (old system never did); this may invalidate the old Apps Script's token | Access tokens last 7 days; authorization was ~30 Nov | Proposed, explained in SETUP-SUNDAY.md |
| D-24 | 2026-12-05 | Automatic stock pull ON for Sunday: manual buyers and plucks in the selling round set that division's SKUs (both listings of the level) to 0. The app never writes any other quantity. Off switch on the TikTok tab. | Bailey approved 5 Dec 5:11 PM CT | Agreed |
| D-25 | 2026-12-10 | Off-platform sales log: a "Sales log" tab lists every suppy spot, team and division marked Off-platform, one night at a time (6 AM to 6 AM Central), with a total and a CSV per night. No payment-method breakdown. Off-platform and credit spots use the suppy listing price automatically (prices read from TikTok, read only, or typed in Settings); a typed amount still wins. | Bailey, 10 Dec | Agreed |
| D-26 | 2026-12-10 | Restock button: one operator tap per round (suppy) or per divisional break puts **1** in stock for every open spot and **0** for every taken or plucked one. Suppy: only the round being sold (the next round only once the current one is full), on the listing picked (default from the format; Main for L1), and the level's other listing goes to 0. Writes are only ever 0 or 1, read back from TikTok afterwards; buyers never change; anyone typed in during the write is set straight back to 0. Opening a round is still separate (D-19), so prices can be changed in Seller Center first. Listing activation stays in Seller Center. Supersedes the "never writes any other quantity" part of D-24. | Bailey, 10 Dec | Agreed |
| D-27 | 2026-12-11 | Main winners take credit or a team: each flipped Main card has "takes: Credit / <open team>". Only teams still open on the Teams board are offered, with their listing price; two cards can't pick the same team. Finishing Main adds the card's credit as before, then gives the picked team out as "Won on suppy (Main credit)", paid with the winner's credit (money owed or credit left shown, same rule as the Teams tab). If the team sold in the meantime, finishing stops and names the card to change; nothing is half-done. Clearing the team later gives the credit back. | Bailey, 11 Dec | Proposed (PR) |
