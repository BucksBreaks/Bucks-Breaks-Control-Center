import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, Browser, Page } from 'playwright';
import Fastify, { FastifyInstance } from 'fastify';
import { existsSync, mkdirSync } from 'node:fs';
import type { Db } from '../src/db.js';
import { buildApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import * as E from '../src/engine.js';
import * as B from '../src/boxbreak.js';
import { FakeTikTokShop, FAKE_CREDENTIALS, FAKE_TEAM_SKUS } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import { OrderPoller } from '../src/tiktok/poller.js';
import { StockPuller } from '../src/tiktok/puller.js';
import { OverlaySync } from '../src/overlay.js';
import { freshDb, D, rounds } from './helpers.js';

// Box break + giveaway walkthrough through the real web UI, in Rehearsal mode.
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const run = existsSync('dist/web/index.html') && existsSync(CHROME) ? describe : describe.skip;
const SHOTS = 'test-results';

let db: Db, app: FastifyInstance, fb: FastifyInstance, browser: Browser, page: Page;
let poller: OrderPoller, puller: StockPuller, overlay: OverlaySync, fake: FakeTikTokShop, base: string;
const overlayWrites: any[] = [];
const dialogs: string[] = [];

run('box break and giveaway UI end to end', () => {
  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    db = await freshDb();
    const config = { ...loadConfig({}), consolePasscode: 'pw' };
    fake = new FakeTikTokShop();
    const rehearsal = new TikTokClient(db, { appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher, apiBase: '', authBase: '', seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken }, 's');
    app = await buildApp({ db, config, fake, clients: { live: null, rehearsal } });
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as any).port}`;
    (rehearsal as any).s.apiBase = base + '/fake-tiktok';
    fb = Fastify();
    fb.patch('/boards/bucks-breaks-main/teamBreakSold.json', async (req) => { overlayWrites.push(req.body); return req.body; });
    await fb.listen({ port: 0, host: '127.0.0.1' });
    await E.setTikTokMode(db, 't', 'rehearsal');
    await E.setAutoPull(db, 't', true);
    await B.setOverlay(db, 't', { on: true, url: `http://127.0.0.1:${(fb.server.address() as any).port}/boards/bucks-breaks-main/teamBreakSold` }, true);
    poller = new OrderPoller(db, { live: null, rehearsal }, 300); poller.start();
    puller = new StockPuller(db, { live: null, rehearsal }, 300); puller.start();
    overlay = new OverlaySync(db, 300); overlay.start();
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept(); });
  });
  afterAll(async () => { poller?.stop(); puller?.stop(); overlay?.stop(); await browser?.close(); await app?.close(); await fb?.close(); await db?.end(); });

  const teamRow = (name: string) => page.locator('.teamrow', { has: page.locator('.tname', { hasText: new RegExp(`^${name}$`) }) });

  it('picks the listing, gives teams, fills a TikTok team order, crosses off the stream board and draws a winner', async () => {
    try {
      // Tonight so far: Orod won Main ($100 credit) and bought an L3 spot; Rob bought an L2 spot.
      await E.openRound(db, 't', 'L3', '1-1-1');
      await E.openRound(db, 't', 'L2', '1-1-1');
      await E.addManualClaim(db, 't', { roundId: (await rounds(db, 'L3')).current!.id, division: D('AFC East'), buyer: 'Orod', payment: 'offplatform' });
      await E.addManualClaim(db, 't', { roundId: (await rounds(db, 'L2')).current!.id, division: D('NFC West'), buyer: 'Rob', payment: 'credit' });
      await E.adjustCredit(db, 't', { buyer: 'Orod', amount: 100, direction: 'add', reason: 'main_win' });

      await page.goto(base);
      await page.fill('input[type=password]', 'pw');
      await page.keyboard.press('Enter');
      await page.click('button.tab:has-text("Teams")');

      // Pick the listing from the shop and check it before using it.
      await page.click('button:has-text("Show my practice shop listings")');
      await page.click('button:has-text("Check this one")');
      await page.waitForSelector('.preview');
      expect(await page.locator('.preview tbody tr').count()).toBe(32);
      await page.screenshot({ path: `${SHOTS}/box-1-listing-check.png`, fullPage: true });
      await page.click('button:has-text("Use this listing")');
      await page.waitForSelector('text=Practice 10 Box Team Break');

      // Main winner takes the Chiefs ($120) with $100 credit: owes $20.
      await teamRow('Chiefs').locator('.teamline').click();
      await teamRow('Chiefs').locator('input[placeholder=Buyer]').fill('Orod');
      await page.waitForSelector('text=owes $20');
      await teamRow('Chiefs').locator('button:has-text("Give team")').click();
      await page.waitForFunction(() => document.querySelector('.teamrow.suppy') !== null);
      expect(dialogs.at(-1)).toMatch(/Orod has the Chiefs: \$100 credit used, OWES \$20/);
      await expect.poll(async () => (await teamRow('Chiefs').innerText())).toMatch(/Main credit[\s\S]*owes \$20/);

      // Bought outright off-platform, with a hit typed in.
      await teamRow('Lions').locator('.teamline').click();
      await teamRow('Lions').locator('input[placeholder=Buyer]').fill('Kadie');
      await teamRow('Lions').locator('select').selectOption('offplatform');
      await teamRow('Lions').locator('button:has-text("Give team")').click();
      await teamRow('Lions').locator('input.hits').fill('Barry Sanders script');
      await teamRow('Lions').locator('input.hits').press('Enter');

      // A practice TikTok buyer buys the Bills: fills in by itself.
      await page.locator('.rehearsal select').selectOption('BUF');
      await page.fill('.rehearsal input', 'Mossy');
      await page.click('button:has-text("Buy team (paid)")');
      await expect.poll(async () => (await teamRow('Bills').innerText()), { timeout: 8000 }).toMatch(/Mossy[\s\S]*TikTok/);

      // Stock: the hand-given teams go to 0; the stream board crosses off all three.
      await expect.poll(() => fake.stock.get(FAKE_TEAM_SKUS.find((t) => t.abbr === 'KC')!.id), { timeout: 5000 }).toBe(0);
      await expect.poll(() => fake.stock.get(FAKE_TEAM_SKUS.find((t) => t.abbr === 'DET')!.id), { timeout: 5000 }).toBe(0);
      expect(fake.writes.every((w) => w.quantity === 0)).toBe(true);
      await expect.poll(() => overlayWrites.at(-1), { timeout: 5000 }).toMatchObject({ KC: true, DET: true, BUF: true, PHI: null });
      await expect.poll(async () => (await page.locator('.card', { hasText: 'Stream board' }).innerText())).toMatch(/synced/);
      await page.screenshot({ path: `${SHOTS}/box-2-teams.png`, fullPage: true });

      // Giveaway: L3 = 1, L2 = 3, team outright = 20, Main-credit team = 0.
      await page.click('button.tab:has-text("Giveaway")');
      const rowText = async (name: string) => page.locator('tr', { has: page.locator('td', { hasText: new RegExp(`^${name}$`) }) }).first().innerText();
      await expect.poll(() => rowText('Mossy')).toMatch(/^Mossy\s+20/);
      await expect.poll(() => rowText('Kadie')).toMatch(/^Kadie\s+20/);
      await expect.poll(() => rowText('Orod')).toMatch(/^Orod\s+1\b/);
      await expect.poll(() => rowText('Rob')).toMatch(/^Rob\s+3\b/);
      await page.screenshot({ path: `${SHOTS}/box-3-giveaway.png`, fullPage: true });

      await page.click('button:has-text("Recording view")');
      await page.click('button:has-text("Spin the wheel")');
      await page.waitForSelector('.winnerbox', { timeout: 12000 });
      const winner = (await page.locator('.winnerbox b').innerText()).trim();
      expect(['Mossy', 'Kadie', 'Orod', 'Rob']).toContain(winner);
      await page.screenshot({ path: `${SHOTS}/box-4-wheel.png` });
      const saved = (await db.query('select winner, total_entries from giveaway_draws')).rows;
      expect(saved).toEqual([{ winner, total_entries: 44 }]);
      await page.click('button:has-text("Exit recording view")');
      await expect.poll(async () => page.locator('h3:has-text("Winners this count") + table').innerText()).toContain(winner);
    } catch (e) { await page.screenshot({ path: `${SHOTS}/BOX-FAILED.png`, fullPage: true }); throw e; }
  }, 120000);
});
