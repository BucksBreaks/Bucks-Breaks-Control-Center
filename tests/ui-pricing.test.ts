import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, Browser, Page } from 'playwright';
import type { FastifyInstance } from 'fastify';
import { existsSync, mkdirSync } from 'node:fs';
import type { Db } from '../src/db.js';
import * as E from '../src/engine.js';
import * as P from '../src/pricing.js';
import * as S from '../src/sales.js';
import { buildApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { LISTINGS } from '../src/catalog.js';
import { FakeTikTokShop, FAKE_CREDENTIALS, FAKE_SUPPY_PRICES } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import { freshDb } from './helpers.js';

// Changing a level's price from the Suppy tab, with the fake shop standing in for live TikTok.
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const run = existsSync('dist/web/index.html') && existsSync(CHROME) ? describe : describe.skip;
let live: TikTokClient;
let db: Db, app: FastifyInstance, browser: Browser, page: Page, base: string;
const fake = new FakeTikTokShop();

run('level price UI', () => {
  beforeAll(async () => {
    mkdirSync('test-results', { recursive: true });
    db = await freshDb();
    const settings = { appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher, apiBase: '', authBase: '', seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken };
    const c = live = new TikTokClient(db, settings, 's');
    app = await buildApp({ db, config: { ...loadConfig({}), consolePasscode: 'pw' }, fake, clients: { live: c, rehearsal: c } });
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as any).port}`;
    settings.apiBase = base + '/fake-tiktok';
    await S.setSuppyPrices(db, 't', Object.fromEntries(LISTINGS.map((l) => [l.productId, FAKE_SUPPY_PRICES[`${l.level} ${l.format}`]])));
    await E.setTikTokMode(db, 't', 'live');
    await E.openRound(db, 't', 'L3', '1-1-1');
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    page = await browser.newPage({ viewport: { width: 1400, height: 800 }, deviceScaleFactor: 2 });
  });
  afterAll(async () => { await browser?.close(); await app?.close(); await db?.end(); });

  it('asks first, then changes TikTok and the price shown; cancel changes nothing', async () => {
    await page.goto(base);
    await page.fill('input[type=password]', 'pw');
    await page.keyboard.press('Enter');
    const l3 = page.locator('.level').first();
    await l3.locator('.levelprices button:has-text("1-1-1")').click();
    await page.fill('input[aria-label="New L3 1-1-1 price"]', '12');
    await page.screenshot({ path: 'test-results/level-price-edit.png' });

    const texts: string[] = [];
    page.once('dialog', (d) => { texts.push(d.message()); d.dismiss(); });
    await l3.locator('button:has-text("Change in TikTok")').click();
    await expect.poll(() => texts.length).toBe(1);
    expect(texts[0]).toContain('$10  →  $12');
    expect(fake.prices.size).toBe(0);

    page.once('dialog', (d) => d.accept());
    await l3.locator('button:has-text("Change in TikTok")').click();
    await expect.poll(() => l3.locator('.levelprices').innerText()).toContain('1-1-1 $12');
    expect(await page.locator('.toast').innerText()).toBe('L3 1-1-1 is now $12 in TikTok and here.');
    expect(fake.prices.size).toBe(8);
    await page.screenshot({ path: 'test-results/level-price-done.png' });
  });

  it('Settings shows a Seller Center change by itself', async () => {
    await page.click('button.tab:has-text("Settings")');
    await expect.poll(() => page.locator('.liveprices').innerText()).toContain('1-1-1 $12');
    for (const id of LISTINGS.find((l) => l.format === 'MAIN')!.skus) fake.prices.set(id, '75');
    await P.syncListingPrices(db, live);
    await expect.poll(() => page.locator('.liveprices').innerText(), { timeout: 10000 }).toContain('Price $75');
    await page.locator('.liveprices').scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/settings-prices.png' });
  });
});
