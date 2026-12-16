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

// Break history tab through the real web UI: pick a break, find a buyer.
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const run = existsSync('dist/web/index.html') && existsSync(CHROME) ? describe : describe.skip;
const SHOTS = 'test-results';

let db: Db, app: FastifyInstance, browser: Browser, page: Page, base: string;

run('break history UI', () => {
  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    db = await freshDb();
    const rehearsal = new TikTokClient(db, { appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher, apiBase: '', authBase: '', seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken }, 's');
    app = await buildApp({ db, config: { ...loadConfig({}), consolePasscode: 'pw' }, fake: new FakeTikTokShop(), clients: { live: null, rehearsal } });
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as any).port}`;
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
  });
  afterAll(async () => { await browser?.close(); await app?.close(); await db?.end(); });

  it('shows each break with owners and hits, and finds a buyer', async () => {
    const a = await B.assignTeam(db, 't', { team: 'BUF', buyer: 'Orod', how: 'bought', payment: 'offplatform', price: 40 });
    await B.setHits(db, 't', a.id, 'Allen auto #c, Cook custom');
    await B.assignTeam(db, 't', { team: 'KC', buyer: 'Rob', how: 'bought', payment: 'other', price: 50 });
    await B.newBoxBreak(db, 't');
    await B.assignTeam(db, 't', { team: 'BUF', buyer: 'Jess', how: 'bought', payment: 'other', price: 40 });

    await page.goto(base);
    await page.fill('input[type=password]', 'pw');
    await page.keyboard.press('Enter');
    await page.click('button.tab:has-text("Break history")');
    await page.waitForSelector('.histround');
    expect(await page.locator('.histround').count()).toBe(2);
    await page.click('.levelpick button:has-text("Teams break 1")');
    expect(await page.locator('.histround').count()).toBe(1);
    const buf = page.locator('.histround tr', { hasText: 'Buffalo Bills' });
    await expect.poll(() => buf.innerText()).toContain('Orod');
    expect(await buf.locator('.hitchip').allInnerTexts()).toEqual(['Allen auto', 'Cook custom']);
    await page.click('.levelpick button:has-text("All breaks")');
    await page.fill('input[placeholder="Find a buyer or hit"]', 'jess');
    expect(await page.locator('.histround').count()).toBe(1);
    expect(await page.locator('.histround tr.hit').innerText()).toContain('Jess');
    await page.fill('input[placeholder="Find a buyer or hit"]', '');
    await page.screenshot({ path: `${SHOTS}/break-history.png`, fullPage: true });
  });
});
