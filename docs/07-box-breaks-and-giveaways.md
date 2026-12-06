# 07 — Box breaks, team board and giveaways (requirements from Bailey, 6 Dec 2026)

Status: requirements captured, NOT built. Build after the Sunday 6 Dec stream; nothing ships to the live app mid-stream.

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
