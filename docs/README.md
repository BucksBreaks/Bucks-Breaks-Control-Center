# Bucks Breaks Control Center: Project Docs

These files are the project's memory. Any future session (or developer) should read them first. When the code repository exists, they move into its `/docs` folder and stay versioned there.

**Current status (5 Dec 2026):** Discovery and architecture planning done. Waiting for Bailey to answer the open questions and approve the plan. No code written, no accounts created, and nothing in the live TikTok shop, Google Sheet, Apps Script or Cloudflare Worker has been touched.

| File | What it holds |
|---|---|
| [01-requirements.md](01-requirements.md) | Business workflow, glossary, rules, functional and quality requirements |
| [02-tiktok-api-research.md](02-tiktok-api-research.md) | What TikTok's official docs say (webhooks, orders, inventory, tokens, limits, sandbox) and what it means for the design |
| [03-architecture.md](03-architecture.md) | Why the last attempt failed, options compared, recommended stack, how it fits together |
| [04-implementation-plan.md](04-implementation-plan.md) | Phases with acceptance criteria, and when Bailey is needed |
| [05-open-questions.md](05-open-questions.md) | Questions for Bailey (🔴 = needed before building) |
| [06-decision-log.md](06-decision-log.md) | Every decision, with its reason and status |

## Standing rules for anyone working on this
1. Don't modify the existing live integration or production inventory without Bailey's explicit approval for that step.
2. Never put credentials or customer data in code, docs, logs, tickets or chat.
3. A feature isn't done until its end-to-end scenario test passes.
4. Group Bailey's manual testing into rehearsals; don't send hundreds of small checks.
5. Keep the manual fallback working at all times.
6. Update the decision log whenever a decision is made or changed.
