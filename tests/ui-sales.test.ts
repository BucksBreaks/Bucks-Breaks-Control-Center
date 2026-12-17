import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, Browser, Page } from 'playwright';
import type { FastifyInstance } from 'fastify';
import { existsSync, mkdirSync } from 'node:fs';
import type { Db } from '../src/db.js';
import { buildApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import * as B from '../src/boxbreak.js';
import { FakeTikTokShop, FAKE_CREDENTIALS } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import { freshDb } from './helpers.js';

// Sales log through the real web UI: add a dome sold off TikTok, see it in tonight's total, remove it.
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const run = existsSync('dist/web/index.html') && existsSync(CHROME) ? describe : describe.skip;
const SHOTS = 'test-results';

let db: Db, app: FastifyInstance, browser: Browser, page: Page, base: string;

run('sales log UI', () => {
  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    db = await freshDb();
    const rehearsal = new TikTokClient(db, { appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher, apiBase: '', authBase: '', seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken }, 's');
    app = await buildApp({ db, config: { ...loadConfig({}), consolePasscode: 'pw' }, fake: new FakeTikTokShop(), clients: { live: null, rehearsal } });
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as any).port}`;
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  });
  afterAll(async () => { await browser?.close(); await app?.close(); await db?.end(); });

  it('adds a dome and supplies sold off TikTok to tonight, next to off-platform teams, and removes one', async () => {
    await B.assignTeam(db, 't', { team: 'BUF', buyer: 'Orod', how: 'bought', payment: 'offplatform', price: 40 });

    await page.goto(base);
    await page.fill('input[type=password]', 'pw');
    await page.keyboard.press('Enter');
    await page.click('button.tab:has-text("Sales log")');
    await page.click('.other-sale button:has-text("Dome")');
    await page.fill('input[aria-label="Buyer"]', 'Dome Dan');
    await page.fill('input[aria-label="Quantity"]', '2');
    await page.fill('input[aria-label="Price each"]', '12');
    await page.fill('input[aria-label="Note"]', 'Venmo');
    await page.click('.other-sale button[type=submit]');
    await expect.poll(() => page.locator('.other-sale .okc').innerText()).toBe('Added 2 × Dome for Dome Dan.');
    await page.fill('input[aria-label="What was sold"]', 'Toploaders');
    await page.fill('input[aria-label="Price each"]', '5');
    await page.fill('input[aria-label="Quantity"]', '1');
    await page.click('.other-sale button[type=submit]');
    await expect.poll(() => page.locator('.sales-total').innerText()).toContain('$69 from 3 sales');
    expect(await page.locator('.tbl tbody tr', { hasText: 'Dome' }).innerText()).toContain('Venmo');
    await page.screenshot({ path: `${SHOTS}/sales-log-other.png`, fullPage: true });

    page.once('dialog', (d) => d.accept());
    await page.locator('.tbl tbody tr', { hasText: 'Toploaders' }).locator('button:has-text("Remove")').click();
    await expect.poll(() => page.locator('.sales-total').innerText()).toContain('$64 from 2 sales');
    expect(await page.locator('.tbl tbody tr', { hasText: 'Buffalo' }).locator('button').count()).toBe(0);
  });
});
