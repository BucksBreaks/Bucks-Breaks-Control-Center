import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, Browser, Page } from 'playwright';
import { existsSync, mkdirSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import * as E from '../src/engine.js';
import * as B from '../src/boxbreak.js';
import { buildApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { FakeTikTokShop, FAKE_CREDENTIALS, FAKE_TEAM_PRODUCT } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import { freshDb, rounds, fillRound } from './helpers.js';

// A Main winner keeps the credit or takes one of the open teams, picked on the Main card.
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const run = existsSync('dist/web/index.html') && existsSync(CHROME) ? describe : describe.skip;
const SHOTS = 'test-results';

let db: Db, app: FastifyInstance, browser: Browser, page: Page, base: string;
const dialogs: string[] = [];

run('Main card: credit or a team (UI)', () => {
  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    db = await freshDb();
    const config = { ...loadConfig({}), consolePasscode: 'pw' };
    const fake = new FakeTikTokShop();
    const rehearsal = new TikTokClient(db, { appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher, apiBase: '', authBase: '', seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken }, 's');
    app = await buildApp({ db, config, fake, clients: { live: null, rehearsal } });
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as any).port}`;
    (rehearsal as any).s.apiBase = base + '/fake-tiktok';
    await E.setTikTokMode(db, 't', 'rehearsal');
    await B.setTeamListing(db, 't', await B.readTeamListing(rehearsal, FAKE_TEAM_PRODUCT, 'rehearsal'));
    await B.assignTeam(db, 't', { team: 'KC', buyer: 'Zed', how: 'bought', payment: 'offplatform' });
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, deviceScaleFactor: 2 });
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept(); });
  });
  afterAll(async () => { await browser?.close(); await app?.close(); await db?.end(); });

  it('picks a team on one Main card, keeps credit on another, and finishing Main gives the team out', async () => {
    await E.setLevels(db, 't', ['L1']);
    await E.openRound(db, 't', 'L1', '2');
    const L1 = (await rounds(db, 'L1')).current!;
    await fillRound(db, L1.id, 'Buyer');
    await page.goto(base);
    await page.fill('input[type=password]', 'pw');
    await page.keyboard.press('Enter');
    const cards = page.locator('.flips .card');
    await cards.nth(0).locator('select').first().selectOption({ label: 'AFC North' });
    await cards.nth(0).locator('input.small').fill('100');
    await cards.nth(0).locator('input.small').blur();
    await cards.nth(1).locator('select').first().selectOption({ label: 'NFC East' });
    await cards.nth(1).locator('input.small').fill('100');
    await cards.nth(1).locator('input.small').blur();
    const pick = cards.nth(0).locator('.mainprize select');
    // Kansas City is already taken, so it is not offered.
    expect(await pick.locator('option', { hasText: 'Chiefs' }).count()).toBe(0);
    await pick.selectOption({ label: 'Bills ($110)' });
    await expect.poll(() => cards.nth(0).locator('.mainprize small').textContent()).toBe('owes $10.00');
    await page.waitForTimeout(300);
    await page.locator('.flips').screenshot({ path: `${SHOTS}/main-card-credit-or-team.png` });
    await page.click('button:has-text("Finish Main")');
    await expect.poll(async () => (await B.getBoxState(db)).teams.find((t) => t.abbr === 'BUF')?.sale?.buyer).toBe('Buyer1');
    expect(dialogs.at(-1)).toMatch(/The team picked on the cards will be given out/);
    const bal = Number((await db.query(`select coalesce(sum(amount),0) b from credit_entries where buyer_key = 'buyer4'`)).rows[0].b);
    expect(bal).toBe(100);
  });
});
