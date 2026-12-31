# 07 — Box breaks, team board and giveaways (requirements from Bailey, 6 Dec 2026)

Status: BUILT on branch feature/box-breaks (6 Dec, early morning) at Bailey's request; tested end to end (49/49). Goes live only when Bailey approves the merge to main.

## Giveaway (helmet raffle) entries
- L3 spot = 1 entry, L2 spot = 3, L1 (Main) spot = 10, team bought outright = 20.
- Credit and off-platform buyers count.
- Moving up a level (winner transfer / pluck) earns nothing extra. Plucks are only ever for winners moving on, never for the house.
- Today: names + entries typed per night (Helmet Raffle.xlsx, one tab per night).
- Draw today: paste entries into ChatGPT -> expand names by entry count -> shuffle -> Wheel of Names -> phone video -> post to Discord.
- Wanted: streamline. Plan: in-app weighted draw (wheel animation), result + entry snapshot saved to the audit log, export list; she screen-records it.

## Box breaks / teams outright
- A separate TikTok listing sells single teams outright; its SKU set varies by box count (10, 15, 20, 30 boxes...).
- Main (L1) winner gets a CREDIT AMOUNT toward the teams available in the box break. Need: pick + reserve the winner's team, show credit left over or money due based on that team's price.
- Team ownership list per night (Helmet Hits.xlsx): owner -> teams; teams won via suppy highlighted (for her knowledge only).
- Hits: Bailey types the players pulled next to each team as helmets are ripped; she posts everything to Discord.

## Overlay
- Teams cross off on the 32-team board (bucksbreaksoverlay repo, teams.html, Firebase path boards/bucks-breaks-main/teamBreakSold keyed by team abbr, e.g. BUF).
- Later: division board (index.html, boards/bucks-breaks-main/sold) for divisionals.
- Note: overlay Firebase DB appears to accept unauthenticated writes; lock down later.

## Answers (6 Dec, 2:33 AM CT)
- Team prices are fixed at the start of the stream and are the price on each variant (SKU) of the team listing. App should read SKU + price from TikTok (read-only) and show them for confirmation.
- Main credit amount varies with suppy size and box count: set per break in the app (when the Main round is opened / completed).
- Team listing: pick from the shop's listings in the app before the break; app must verify each SKU maps to the right team and shows its price.

## Still open
- Discord hits format: screenshots of a typical post (optional).

## What was built (feature/box-breaks)
- Teams tab: pick the team listing from the shop (read-only; preview shows all 32 teams, variant, price, SKU, problems), or paste a product ID / link.
  Team matching never guesses (shared cities like "New York" are refused).
- Give a team: "Won on suppy (Main credit)" uses the buyer's credit up to the price and shows money owed / credit left; or bought outright (off-platform / credit / other).
  Never two owners (unique index). Clearing a team refunds the credit used.
- TikTok team orders fill in automatically (same rules as the suppy: never overwrite; same-name manual entry is matched; cancellations flag only).
- Auto-pull also sets a hand-given team's SKU to 0 (only ever 0).
- Hits field per team; download team list as a spreadsheet; "Start next box break" empties the board, keeps history.
- Stream board sync: PATCHes all 32 team codes to Firebase boards/bucks-breaks-main/teamBreakSold (true = crossed off). Off by default.
  Not verifiable from the build container (Firebase unreachable here): first real check is Bailey turning it on.
- Giveaway tab: automatic entries (L3 1, L2 3, L1 10, team outright 20; transfers and Main-credit teams 0), +/- adjustments, weighted wheel draw saved with its entry list, recording view, CSV / copy list, "Start a new count".

## Divisionals + Hits card (feature/divisionals, 6 Dec ~3 AM CT)
Bailey's answers: divisional helmet break = its own TikTok listing, 8 division variants, one price (box count changes the title/price, not the SKUs);
no giveaway entries; cross off on the division board (Firebase boards/bucks-breaks-main/sold, 4 team codes per division); Main credit can roll over onto divisional spots (rare).
Divisional suppys exist but never run at the same time as the big breaks.
- team_sales.board = 'teams' | 'divisions'; one active owner per (board, item). Divisional listing in board.division_listing; overlay cols div_overlay_*.
- Hits card: hits typed per team separated by commas; tap to color (#p paint/custom pink, #m multi red letters, #c chaser blue, #n plain);
  auto-guess pink for PAINT/CUSTOM and red for DUAL/TRIPLE/TEAM SIGN/"A/B"; suppy teams yellow; **BLK counted as black bags per run. Copy or download PNG.

## Run log (6 Dec ~3:20 AM CT)
Bailey: a run (50/100 boxes) spans several breaks; log covers divisional hits and domes/singles; track black (**BLK), purple (paint/custom paper), SF (any hit with "SF"), blue (chaser). One hit can count twice (custom SF = purple + SF).
- runs (boxes opened = hits logged + boxes_adjust, D-36), run_singles. Since 19 Dec more than one run can be open (Shield Stars 100 box + Splash 50 box, D-32): each team/divisional spot has run_id, set from the run picked on its tab (board.teams_run_id / divisions_run_id) by a DB trigger on insert. A single hit can say its own run (~R<id> tag) for split breaks (D-33). Teams-tab hits ARE in the run log too (Bailey pasted her run: team-break and divisional hits together). Paste box imports her sheet rows (owner, team, hits…, DIVISIONAL, code), undoable.
- Shared hit rules in src/hits.ts (server + web).

## Helmets per team + breaker-screen teams bar (6 Dec ~3:30 AM CT)
- Run log counts helmets per team (team board hits = that team; pasted rows = their TEAM column; divisional hits = team named in the hit, else pick from the division's 4; singles = pick). Team tag stored as "@ABBR" in the hit text. "Most due first" sort + copy list.
- Breaker screen (/display/<token>): "TEAMS LEFT (n)" bar at the bottom = open teams on the Teams board (shown once a team listing is set or a team is taken; ?teams=0 hides it).

## Main winners: credit or a team (11 Dec 2026)
Bailey: "winners in the main either get credit or one of the available teams."
- Each flipped Main card shows "takes: Credit / <team>" next to the credit box (only when a team break is on: a team listing is picked or a team is taken).
- The list holds the teams still open, with price; the preview shows money owed or credit left (card credit + credit the winner already has).
- Finish Main: credit is added, then the team is given out as Main credit (giveaway: no extra entries). Team taken meanwhile -> finishing stops and says which card to change.
- Round history shows "(took BUF)" on that flip. Screenshot: screens/main-card-credit-or-team.png
