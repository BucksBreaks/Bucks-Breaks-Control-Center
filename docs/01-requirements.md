# Bucks Breaks Control Center: Requirements

Status: **Draft v0.2 (5 Dec 2026, Bailey's answers A1–A4 added)**. Items marked **[Q-n]** wait on an answer in `05-open-questions.md`.
Source: Bailey's brief (5 Dec 2026) and the Reference folder (handover of 3 Dec 2026 plus the old Apps Script and Worker code). The old code is used only as evidence of business rules. It is not the architecture to copy.

---

## 1. Business in one paragraph

Bucks Breaks runs live sports card breaks on TikTok Shop. A **suppy** is a chain of divisional feeder breaks. Each level sells **8 spots, one per NFL division**. When a level is full, cards are opened ("flips"). Each flip lands on a division, and the buyer who owns that division wins one or more spots in a higher level. Level 3 feeds Level 2 or Level 1 (Main). Level 2 feeds Level 1. Spots are sold through TikTok Shop listings (one SKU per division) and also by hand, to buyers using credit or paying off-platform. Everything happens live, quickly, with several people entering data at once.

## 2. Glossary

| Term | Meaning in this app |
|---|---|
| Board | One live tracker: a suppy chain on one TikTok shop. Only one breaker operates it at a time; other breakers can view it read-only (A1) |
| Level | L3, L2, L1 (Main). L3 feeds L2 or L1; L2 feeds L1 |
| Round | One selling cycle of a level (8 spots). Each level has at most a **current** and a **next** round |
| Spot | One (round, division) seat. Has at most one owner, ever |
| Claim | Who owns a spot and why: TikTok order, manual credit or off-platform sale, winner transfer, or pre-pluck reservation |
| Format | How many downstream spots each flipped card awards, e.g. `1-1-0`, `1-1-1`, `1-0-0`, `1-1-2`, `2-1-1`. It is locked when the round opens |
| Flip | Revealing which division wins a card |
| Pluck | The winner's chosen destination: a division in a downstream round. It reserves that spot and removes its TikTok stock at once |
| Pre-pluck ("green") | A destination reserved ahead of time for the source level's *next* round |
| Queue | Buyers for a level's next round while the current round is still being resolved |
| Rollover | Finishing a level's current round: archive it, move the winners, promote the next round, open a new next round |
| Offer | The app's record that it set a SKU's stock to 1 for a specific round. Each TikTok sale is matched to an offer |

## 3. Business rules (from the handover and code, to be confirmed in the Q list)

### Levels, rounds and formats
- R1. Eight divisions per level, in a fixed order (AFC East, North, South, West, then NFC East, North, South, West). Each spot has exactly one owner. **[Q-12: always NFL / 8?]**
- R2. A board has **1, 2 or 3 levels** (configurable per night/board, A3). With 3: L3 → (L2 or L1), L2 → L1 only. L1 (Main) is always the final break.
- R3. A format `a-b-c` means card 1 awards *a* downstream spots, card 2 awards *b*, card 3 awards *c*. A card that awards 2 sends one winner to 2 destinations (for example `1-1-2`). Most common is `1-1-1`. Usually at most 4 cards are pulled, rarely 5, so the app supports up to 5 cards / awarded spots per feeder round (A2). `1-0-0` = one winner in L1 Main.
- R4. The format is locked when a round opens. Everything keys on product and SKU IDs, never titles. Titles are renamed during streams to show the number of winners (A2), so the app ignores titles completely. **[Q-23]**
- R5. Each feeder level has one TikTok listing per format (today: L3 1-1-0, L3 1-1-1, L2 1-1-0, L2 1-1-1, L1 Main). Unused format listings stay at 0 stock. Listings stay active; they are never deactivated.
- R6. A level has at most two rounds alive: **current** and **next**. Nothing is ever sold two rounds ahead.
- R7. When the current round fills, the next round opens for sale (after operator confirmation, **[Q-7]**). Buyers who arrive during resolution go to the next round.
- R8. Before opening the next L3, 3–4 downstream spots should be reserved; before the next L2, 2–3. **[Q-5: enforce, warn or ignore?]**

### Buyers and claims
- R9. A paid TikTok order appears in the correct spot automatically and almost instantly.
- R10. Paid means order status AWAITING_SHIPMENT, AWAITING_COLLECTION, PARTIALLY_SHIPPING, IN_TRANSIT, DELIVERED or COMPLETED. UNPAID and ON_HOLD orders are held as pending and never placed. Gift lines and unknown line types go to review, never silently dropped.
- R11. Each order line item is one unit, and the line item ID is unique. This matches the observed data and the official schema, which has no per-line quantity field. The idempotency key is (shop, order ID, line item ID).
- R12. Manual buyers (credit or off-platform) take the spot and its TikTok stock is set to 0 immediately. **[Q-8: credit balances?]**
- R13. **No claim ever overwrites another claim.** Two claims on one spot become a *conflict* that an operator resolves. **[Q-10]**
- R14. Cancellations or refunds of a placed order are flagged for the operator. They never remove a buyer automatically. **[Q-9]**
- R15. The buyer's TikTok `user_id` is the internal identity. The `buyer_nickname` is the display name.

### Flips, plucks, transfers, rollover
- R16. A pluck reserves the destination in the downstream **current** round, even when the source is the next round.
- R17. Current names stay visible while flips and winners are being resolved.
- R18. When the round resolves, each card's winner is the owner of the flipped division. Winners move automatically to their reserved destinations.
- R19. Rollover clears only the completed level, archives it to history, promotes the queue and pre-plucks, and leaves other levels untouched.
- R20. **Format planning (A4):** the feeder format is chosen to fit the downstream spots still open. Example: if direct purchases leave 8 L2 spots for suppy winners, run 1-1-1, 1-1-1, then 1-1-0 in L3. When only 2 downstream spots remain, a 2-winner format (1-1-0) is used. The app shows "downstream spots left" and suggests the format for the next feeder round, and the operator confirms it. **[Q-24]**
- R21. Main (L1) has up to 8 flips. Main winners earn **credit**. Today it goes on a sticky note; the app must keep a **credit ledger** per buyer: earned from Main wins, spent on suppy spots or teams, with a balance and history (A3). **[Q-25]**
- R22. "Clear all" exists for the end of the night.

### Inventory
- R23. Stock of a SKU is 1 only when its spot is open for sale in the currently selling round and has no claim. Otherwise it is 0.
- R24. The system never opens stock blindly. Opening a round is an explicit, recorded step.
- R25. Stock changes made by hand in Seller Center are detected and reported. They are never silently treated as a new round.
- R26. No automatic restoration of stock (for example after a claim is removed) unless an operator approves it. Clearing never restores stock.

## 4. What the app must do (functional requirements)

| ID | Requirement | Priority |
|---|---|---|
| F1 | Take in TikTok order events (webhook plus a catch-up poll), place paid buyers into spots, no duplicates | P0 |
| F2 | Manual claims: credit, off-platform, pre-pluck, pluck, with immediate stock removal | P0 |
| F3 | Round lifecycle: open, full, resolving, complete; locked formats; queue for next round | P0 |
| F4 | Flips, winners, multi-destination awards, automatic transfers, rollover, clear all | P0 |
| F5 | Inventory sync engine: desired stock vs actual stock, per SKU, with verification | P0 |
| F6 | Conflict inbox: every conflict, failed sync or order needing review, with one-tap resolutions | P0 |
| F7 | Operator console: simple, large controls, works on tablet and laptop, several operators at once | P0 |
| F8 | Live display pages (browser sources for OBS / TikTok LIVE Studio), read-only, real time; also a read-only view so a **second breaker can see suppy spots while streaming** (A1) | P0 |
| F9 | Manual mode per board: stops automated stock writes, keeps recording, reconciles on exit | P0 |
| F10 | Health page: one screen, green/yellow/red per subsystem, with plain-language fixes | P0 |
| F11 | Several breakers and TikTok shops supported; one operating breaker per board; others view read-only (A1) | P1 |
| F12 | History and audit log of every change (who, what, when, why) | P1 |
| F13 | Rehearsal mode: run a full simulated stream against the fake TikTok Shop | P0 |
| F14 | Employee logins with roles (operator, manager, owner) | P1 **[Q-15]** |
| F15 | Reports (rounds per night, revenue by level, credits) | P2 **[Q-17]** |
| F16 | Credit ledger: Main winners' credit, spending on spots/teams, balances, history (A3) | P1 |
| F17 | Format planner: downstream spots left plus a suggested next feeder format (A4) | P1 |

## 5. Quality requirements (non-functional)

| ID | Requirement | Target (measured, not assumed) |
|---|---|---|
| N1 | Webhook received → buyer visible on console and display | p95 ≤ 2 s after TikTok delivers; TikTok's own delay is outside our control and is measured separately |
| N2 | Manual claim / pluck → TikTok stock confirmed 0 | p95 ≤ 3 s (one API write was measured at about 0.3–0.6 s) |
| N3 | Missed webhook recovered by catch-up poll | ≤ 60 s during live mode |
| N4 | Concurrency | 5 operators plus a burst of 100 orders/min with no lost, duplicated or overwritten claims |
| N5 | Fault isolation | One failing SKU, product, shop or API call never stops order intake or other boards |
| N6 | Durability | No accepted order or claim is lost across restart, deploy or crash; recovery is automatic |
| N7 | Security | No secrets in code or repo; tokens encrypted at rest; customer data never in logs or public pages beyond display names |
| N8 | Cost | About $40–70 per month at current scale **[Q-16]** |
| N9 | Operability | Bailey never needs to edit code, scripts or properties. Every recovery is a button or automatic |

## 6. Constraints carried over from the brief

- Version control from day one. Automated end-to-end workflow tests. A simulator before any production connection.
- Never modify the existing live integration (Apps Script, sheet, Worker, TikTok webhook registration) or production inventory without Bailey's explicit approval.
- Never expose credentials or customer information.
- A feature is not "done" until it passes end-to-end tests. Group Bailey's manual testing into a few rehearsals.
- Keep a manual fallback for live operations.

## 7. Existing assets (reference only)

- TikTok Partner Center custom app "Bucks Breaks Suppy Tracker" (US, scopes: Order Information, Product Basic, Product Modify, Shop Authorized Information). It is authorized for the BucksBreaksRips shop. ORDER_STATUS_CHANGE is currently registered to the old Cloudflare Worker.
- Five listings and 40 SKUs (product and SKU IDs are in the helper reference `bbDivisionCatalog_`). These are business configuration, not secrets. They will be imported as configuration, never hard-coded.
- Four real paid test orders exist in the shop. They will be reconciled, not deleted.
