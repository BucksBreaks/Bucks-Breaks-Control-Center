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
import { freshDb } from './helpers.js';

// Right side of the Teams tab: teams nobody holds, their prices and the total.
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const run = existsSync('dist/web/index.html') && existsSync(CHROME) ? describe : describe.skip;
const SHOTS = 'test-results';

let db: Db, app: FastifyInstance, browser: Browser, page: Page, rehearsal: TikTokClient;
const give = (team: string) => B.assignTeam(db, 't', { team, buyer: `Fan${team}`, how: 'bought', payment: 'offplatform', price: 5 });
const panel = () => page.locator('.teamsleft');
const total = () => panel().locator('.tl-total b').textContent();
const rows = () => panel().locator('li').evaluateAll((els) => els.map((e) => [...e.children].map((c) => c.textContent).join(' ')));

run('Teams tab: teams left panel (UI)', () => {
  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    db = await freshDb();
    const fake = new FakeTikTokShop();
    rehearsal = new TikTokClient(db, { appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher, apiBase: '', authBase: '', seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken }, 's');
    app = await buildApp({ db, config: { ...loadConfig({}), consolePasscode: 'pw' }, fake, clients: { live: null, rehearsal } });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const base = `http://127.0.0.1:${(app.server.address() as any).port}`;
    (rehearsal as any).s.apiBase = base + '/fake-tiktok';
    await E.setTikTokMode(db, 't', 'rehearsal');
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 2 });
    await page.goto(base);
    await page.fill('input[type=password]', 'pw');
    await page.keyboard.press('Enter');
    await page.click('button.tab:has-text("Teams")');
  });
  afterAll(async () => { await browser?.close(); await app?.close(); await db?.end(); });

  it('lists open teams highest price first, drops taken ones and adds up what is left', async () => {
    // No listing yet: the teams show, but there is nothing to add up.
    await expect.poll(total).toBe('no prices');
    await B.setTeamListing(db, 't', await B.readTeamListing(rehearsal, FAKE_TEAM_PRODUCT, 'rehearsal'));
    const all = (await B.getBoxState(db)).teams;
    const sum = all.reduce((n, t) => n + Number(t.price), 0);
    // Live updates connect up to 2 s after login.
    await expect.poll(total, { timeout: 8000 }).toBe(`$${sum}`);
    expect((await rows()).length).toBe(32);
    expect((await rows())[0]).toBe('Chiefs $120');

    // Sold for a different price ($5): the total still drops by the list price.
    const keep = ['BUF', 'BAL', 'SF', 'NYJ'];
    for (const t of all) if (!keep.includes(t.abbr)) await give(t.abbr);
    await expect.poll(rows).toEqual(['Bills $110', 'Ravens $95', '49ers $90', 'Jets $40']);
    expect(await total()).toBe('$335');

    // It sits right of the board and stays in view when the board scrolls.
    const board = (await page.locator('.withleft > .panel').boundingBox())!;
    expect((await panel().boundingBox())!.x).toBeGreaterThanOrEqual(board.x + board.width);
    await page.evaluate(() => window.scrollTo(0, 300));
    await expect.poll(async () => Math.round((await panel().boundingBox())!.y)).toBe(10);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/teams-left.png` });
  });

  it('puts a cleared team back, and says so when every team is taken', async () => {
    const sold = (await B.getBoxState(db)).teams.find((t) => t.abbr === 'KC')!.sale!;
    await B.removeTeam(db, 't', sold.id);
    await expect.poll(async () => (await rows())[0]).toBe('Chiefs $120');
    for (const t of ['KC', 'BUF', 'BAL', 'SF', 'NYJ']) await give(t);
    await expect.poll(() => panel().textContent()).toContain('All teams are taken.');
  });

  it('is not on the Divisionals tab', async () => {
    await page.click('button.tab:has-text("Divisionals")');
    await page.waitForSelector('h2:has-text("Divisional helmet break")');
    expect(await panel().count()).toBe(0);
  });
});
