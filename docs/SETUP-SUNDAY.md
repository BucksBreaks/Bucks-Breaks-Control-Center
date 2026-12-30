# Setup and Sunday checklist (for Bailey)

About **25 minutes** of setup, plus a practice run. Nothing here changes your TikTok stock or listings.

## 1. Put the app online (about 10 min)
1. Go to **render.com** → *Get Started* → **sign up with GitHub** (the BucksBreaks account).
2. In Render: **New → Blueprint** → pick the repository **bucks-breaks-control-center** → *Connect*.
3. Render asks for a few values (they are stored encrypted by Render, never in the code):
   - `CONSOLE_PASSCODE`: a passcode your team will type to open the console. Make it something not easily guessed.
   - The TikTok values from step 2 below (you can also add them later under the service's **Environment** tab).
4. Click **Apply**. The first build takes 3–5 minutes. Cost: about $13/month (web service $7 + database $6).
5. Open the address Render shows (something like `https://bucks-control-center.onrender.com`) and enter your passcode.

## 2. Copy the TikTok values (about 5 min)
In your old Apps Script project: **Project Settings (gear) → Script Properties**. Copy each value **straight into Render**. **Never paste them into chat, email or a document.**

| Render name | Script property |
|---|---|
| `TIKTOK_APP_KEY` | TIKTOK_APP_KEY |
| `TIKTOK_APP_SECRET` | TIKTOK_APP_SECRET |
| `TIKTOK_SHOP_CIPHER` | TIKTOK_SHOP_CIPHER |
| `TIKTOK_REFRESH_TOKEN` | TIKTOK_REFRESH_TOKEN |
| `TIKTOK_ACCESS_TOKEN` | TIKTOK_ACCESS_TOKEN |
| `TIKTOK_ACCESS_EXPIRY` | TIKTOK_ACCESS_EXPIRY |

Saving them restarts the app (about 1 minute).

**Token note:** TikTok access keys last about 7 days, and the old system never renewed them. The new app renews the key automatically when it's within a day of expiring. After that, the old Apps Script's key may stop working. That's fine while you aren't using it, but the old setup would need re-authorizing if you ever went back to it.

## 3. Stop the old automation from running alongside (about 2 min, recommended)
In Apps Script → **Triggers** (clock icon), delete the two triggers **bb9FPreviewEdit** and **bb14ScheduledOrders**. This can be undone later by re-creating them. Don't edit the spreadsheet on Sunday.

## 4. Practice (about 20–30 min, Saturday night or Sunday morning)
1. **TikTok tab → Rehearsal (practice shop).** Use **Buy (paid)** to make fake TikTok buyers and watch them appear on the board within about 5 seconds. Try *Simulate TikTok outage*: the pill turns red, the board keeps working, and buyers catch up afterwards.
2. On the **Suppy** tab: open L3/L2/L1 rounds, type manual buyers (name + Enter), pluck divisions, flip cards, choose destinations, and press **Finish round & move winners**. Open a NEXT round while flipping.
3. **Settings → Display screens**: open the breaker screen on a second device or as an OBS browser source.
4. **Credit**: add and spend credit; finish a Main to see winners' credit added automatically.
5. When done: **Settings → Clear all**.

## 5. Check the real TikTok connection (read-only, about 1 min)
TikTok tab → **Live** → **Check listings & SKUs**. Every listing should say "✓ all 8 divisions match". If anything is red, send me the message shown (it contains no secrets).

## Sunday
1. Open the console; open your rounds and formats.
2. When the stream starts: TikTok tab → **Live**. Only orders **paid from that moment** (minus 2 minutes) are placed.
3. To put spots back on sale, tap **Restock in TikTok** on the round (or on the Divisionals tab). It sets 1 for open spots and 0 for taken ones; restocking by hand in Seller Center still works too.
4. Watch the status pill: green = working. Red = TikTok problem: keep typing buyers by hand; the app catches up automatically when TikTok answers again.
5. If a TikTok buyer lands on a spot you'd already given someone by hand, TikTok wins. The other person is moved to the first open division, and an alert tells you to pull that stock and let them know.

### Manual fallback
Everything can be typed by hand at any time. If the app itself is unreachable, do what you did before (Seller Center + notes); the app's history isn't affected.

## Sharing the run log with the Whatnot Control Center (optional)
1. Make one long random value (for example from a password manager, 32+ characters).
2. In Render, on **this** service's *Environment* tab, add `RUNLOG_SHARE_KEY` with that value.
3. Put the **same** value in `RUNLOG_SHARE_KEY` on the Whatnot Control Center, plus `TIKTOK_CONTROL_CENTER_URL` = this app's address.
4. Start a run here as usual. Hits typed on the Whatnot side (VIP Level and domes) show up in this run log as "Whatnot VIP" / "Whatnot dome".
Without the key, nothing changes and the link doesn't exist.
