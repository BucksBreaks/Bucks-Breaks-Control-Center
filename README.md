# Bucks Breaks Control Center

Live suppy tracker for Bucks Breaks: rounds, plucks, flips, winner transfers, credit, a read-only breaker display, and **read-only** TikTok Shop order auto-fill.

TikTok writes are stock quantities of **0 or 1 only**: the automatic stock pull (0 for spots taken by hand) and the **Restock in TikTok** button (1 for open spots, 0 for taken ones) on each suppy round and on the Divisionals tab. The only other product write is a suppy listing's **price**, when the operator taps the price at the top of a level and confirms. Listings and activation are still changed by hand in Seller Center.

- Owner's setup and Sunday checklist: [docs/SETUP-SUNDAY.md](docs/SETUP-SUNDAY.md)
- Requirements, research, architecture, plan, decisions: [docs/](docs/README.md)

## How it works
- `src/engine.ts`: all suppy rules. Each change is one Postgres transaction. A unique index makes two owners on one spot impossible.
- `src/tiktok/`: signed, read-only TikTok client; order search poller (every 1.5 s, and at once when a signed TikTok order webhook hits `POST /api/tiktok/webhook`; 60 s overlap, idempotent by order + line ID); encrypted token storage and refresh.
- `src/fake/fakeTikTok.ts`: practice shop used by tests and Rehearsal mode (signature checks, fault injection).
- `web/`: React console (`/`) and display pages (`/display/<token>`).

## Develop
```
npm ci
npm run build        # web app
npm run typecheck
npm test             # needs Postgres at TEST_DATABASE_URL (default postgres://postgres@127.0.0.1:5433/bucks_test)
npm run dev          # http://localhost:3000, passcode "bucks" unless CONSOLE_PASSCODE is set
```
Tests include full-night scenarios, concurrency (50 simultaneous claims), duplicate/late/unpaid/cancelled orders, TikTok outages, signature checks, token refresh, and a real-browser walkthrough (Playwright with system Chrome; set CHROME_PATH).

## Safety rules
Never commit secrets. Never add TikTok write calls without the owner's explicit approval and a tested plan (see docs/04-implementation-plan.md).
