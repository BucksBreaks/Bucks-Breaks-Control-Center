# Open Questions for Bailey

## Answers so far
- **A1 (5 Dec):** One breaker operates the suppy at a time. Another breaker needs a read-only page showing the suppy spots while they stream.
- **A2 (5 Dec):** 1-1-1 = 3 winners × 1 division; 1-1-2 = 2 winners × 1 division plus 1 winner × 2 divisions. Usually at most 4 cards, rarely 5. 1-0-0 = one L1 Main winner. Titles are renamed mid-stream to show the winner count; everything must key on SKU, not title.
- **A3 (5 Dec):** Main winners' credit is tracked on sticky notes today; wanted: a credit ledger that adds and removes credit as it's used. Levels aren't fixed: sometimes 2 or 1.
- **A4 (5 Dec):** Formats are chosen to fit remaining downstream spots (example: 2× 1-1-1 plus 1× 1-1-0 L3 to fill L2).

Answer in any order and in your own words. Short answers are fine. If you agree with my suggested default, just say "default". The 🔴 questions are needed before I start building; the others can wait until later phases.
- **A5 (5 Dec):** At the start, all 8 divisions are loaded in every level. Then for each feeder round, divisions are plucked in the next level (3 for a 1-1-1) by removing stock. When L3 fills, ideally restock the next L3 and start a queue while the current L3 is flipped. Each restock needs another set of plucks downstream for those next winners.
- **A6:** Bailey picks the pluck divisions. Green plucks = plucks made for the *next* round of a feeder level that was restocked while its current round is still running.
- **A7:** Opening a round is one operator tap, never automatic. Sometimes a level isn't restocked (not enough downstream room), and prices are changed in Seller Center first.
- **B8:** Credit is earned mostly in Main, sometimes from helmet buybacks. Simple credit tracking wanted. Off-platform buyer tracking is not a priority yet.
- **B9:** Rare. Cancelled through TikTok, which puts the stock back.
- **B10:** The shop order takes precedence. The bumped manual buyer should be moved automatically to an open division, with the option to remove them if they don't want it. Critical; open to ideas.
- **B11:** Rounds are never flipped until every division is taken. Late orders don't happen in practice.
- **B12:** Suppies are always NFL 8 divisions. Other break types (divisional helmet, pick your team, sweet 16…) exist but are out of scope for now.
- **C13:** Not shown to viewers today. The display is mainly for the breaker to read divisions while flipping. Idea: a "level filled" screen for viewers.
- **C14:** One back-end person enters everything. The breaker only flips cards.
- **C15:** No personal logins; anyone can do any task.
- **C16:** Budget (~$45–65/mo) and accounts (GitHub, Render) approved.
- **C17:** No reports needed now.
- **D18:** Only a personal (non-seller) TikTok account, which must NOT be linked to the sandbox (it would be converted permanently). OK to create a second development app.
- **D19:** Apps Script is still running. Not streaming now. Next stream is **Sunday 6 Dec afternoon**.
- **D20:** Start fresh.
- **D21:** Manual fallback today = removing stock by hand in Seller Center while typing names into the sheet.
- **D23:** L3 and L2 each keep a 1-1-1 and a 1-1-0 listing and switch between them. L1 Main titles are renamed during streams.
- **D24:** Yes to the format suggestion.
- **D25:** Credit is in dollars; the amount varies per suppy. It usually doesn't carry over, but can. It can be spent on teams in the break, suppy spots, or other breaks (for example helmet divisional).
- **D22:** Needs something working by Sunday afternoon.

All questions answered. ✅

## A. How your breaks work

**✅ Q-1 🔴 Breakers and shops.** When several breakers stream, does each one run their own separate suppy chain (their own L3 → L2 → L1) on their own TikTok shop? Can two breakers ever share one chain, or one shop? Can two streams run at the same time?
*Default: each breaker has their own board tied to one shop, and boards can run at the same time without affecting each other.*

**✅ Q-2 🔴 Formats.** I read `1-1-2` as: card 1's winner gets 1 spot, card 2's winner gets 1 spot, card 3's winner gets 2 spots (the same person, two destinations). Is that right? Are formats always three numbers, and is 4 the most spots one round can award? What does "1-0-0" mean for L1?
*Default: as described above; up to 4 awarded spots per feeder round.*

**✅ Q-3 🔴 Main (L1).** What happens in Main: up to 8 flips, then what? Should the app record Main winners and the credits they earn, or just mark Main "complete"? Will there ever be more or fewer than 3 levels?
*Default: record Main flips and results; credits are entered by hand; levels fixed at L3/L2/L1 but stored as settings.*

**✅ Q-4 🔴 Two winners when two spots remain.** Please walk me through one real example of "use two winners if only two spots remain", and what "finish/clear downstream before moving on" looks like.

**Q-5 Reserving ahead.** You reserve 3–4 L2/L1 spots before opening the next L3, and 2–3 before the next L2. Should the app **block** opening until enough are reserved, **warn**, or just **show a count**?
*Default: warn with a count, never block.*

**Q-6 🔴 Plucks and pre-plucks.** Who picks the destination division: the winner, the host, or a rule? For green pre-plucks, when are they made, and what happens if the source round's winners don't use them all?
*Default: the operator picks; unused pre-plucks stay reserved until an operator releases them (stock stays 0 until then).*

**Q-7 🔴 Opening the next round.** When a level fills, should the next round's stock open **automatically**, or after one tap from an operator ("Open next round: L3 1-1-1")?
*Default: one tap, with the format pre-selected; automatic can be switched on later per board.*

## B. Buyers, money and edge cases

**Q-8 🔴 Credit buyers.** Is "credit" a balance you track per customer (earned from Main, spent on spots), or just a label for "paid another way"? Should the app keep credit balances? For off-platform buyers, do you want to record the amount and method (Venmo, cash…)?
*Default: version 1 records the label, a note and an optional amount; credit balances come later if you want them.*

**Q-9 Cancellations and refunds.** If a TikTok buyer cancels or is refunded after being placed, what do you do today? 
*Default: flag it in red on the console; the operator decides (keep, remove and reopen, or remove and leave closed). Never automatic.*

**Q-10 🔴 Two buyers, one spot.** If a TikTok order and a manual entry hit the same division at the same moment, who keeps the spot, and what happens to the other?
*Default: whoever the database records first keeps it; the other goes to the inbox with options "move to next round, same division", "pick another division", or "flag for refund".*

**Q-11 Late orders.** If a paid order arrives after its round has already been flipped or rolled over, what should happen?
*Default: placed if its spot is still free; otherwise a conflict with the same options as Q-10.*

**Q-12 Sports.** Is it always NFL with 8 divisions, or will you run other sports (NBA/MLB/NHL have 6 divisions)? Are there other products besides these suppy listings (you mentioned no helmet listing)?
*Default: built for any number of divisions, configured for NFL 8 first.*

## C. People, screens and money

**Q-13 Display pages.** What should viewers see: each level's 8 divisions with buyer names, flip results, the next-round queue, a "spots left" counter? Where do you show it (OBS, TikTok LIVE Studio, a TV)? Any branding colors or logo?

**Q-14 🔴 Operators.** How many people enter data during a stream, and on what devices (phone, tablet, laptop)? Is one person usually doing flips while another does manual buyers?

**Q-15 Logins and permissions.** Should each employee have their own login? Who can do risky actions (clear all, stock overrides, manual mode)?
*Default: individual logins; risky actions are owner/manager only.*

**Q-16 🔴 Budget and accounts.** Is about $45–65/month for hosting OK? May I create a **private GitHub repository** and a **Render** account/project for this (you'd own both; I'd send you the sign-up links)?

**Q-17 Reports.** Any reports you want later (rounds per night, sales per level, credits owed, buyer history)?

## D. TikTok and the current setup

**Q-18 🔴 Sandbox.** TikTok's test shop permanently converts any TikTok account linked to it into a test account. Do you have (or can you create) a spare US TikTok account that's not used for anything else? Are you OK with me creating a second, "development" app in Partner Center if the existing app can't connect to a sandbox shop?

**Q-19 🔴 Current state.** Is the old Apps Script still switched on (triggers running) or paused? Are you streaming manually right now? Is the Dec 3 stream fully reconciled in the sheet? (I won't touch any of it; I need to know so the new app doesn't clash during shadow testing.)

**Q-20 History.** Should past rounds or buyers from the Google Sheet be imported, or should the new app start fresh with the sheet kept as an archive?
*Default: start fresh; keep the sheet read-only as the archive.*

**Q-21 Manual fallback today.** When automation fails mid-stream, what exactly do you do (zero stock in Seller Center on your phone, write names in the sheet)? The new manual mode should feel like that, but without breaking anything afterwards.

**Q-23 🔴 Renaming titles (follow-up to A2).** When you rename a listing mid-stream to change the winner count, is it the *same* product (for example, the 1-1-1 listing renamed to say 1-1-2)? Or do you switch which listing has stock?
*Default: the format is picked in the app when a round opens, whichever listing is used; titles are ignored.*

**Q-24 Format planner (follow-up to A4).** Should the app *suggest* the next feeder format from the downstream spots left (for example "2 L2 spots left → open L3 1-1-0"), with you confirming it?
*Default: suggest, you confirm.*

**Q-25 🔴 Credit (follow-up to A3).** Is credit a dollar amount or a number of spots/teams? Roughly how much does a Main win earn, and does it vary? Can credit carry over to later streams? Can it be spent on things outside the suppy (teams in other breaks)?
*Default: dollar balance per buyer (keyed to their TikTok account), carries over, spendable on any spot, with every add and spend logged.*

**Q-22 Timeline.** When is your next stream, and is there a date you'd like the new system live by? (My plan assumes about 3–4 weeks of build to cutover, with shadow testing on your normal streams.)
