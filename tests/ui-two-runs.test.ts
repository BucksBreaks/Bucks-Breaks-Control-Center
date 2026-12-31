import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, Browser, Page } from 'playwright';
import type { FastifyInstance } from 'fastify';
import { existsSync, mkdirSync } from 'node:fs';
import type { Db } from '../src/db.js';
import { buildApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import * as B from '../src/boxbreak.js';
import * as R from '../src/runlog.js';
import { FakeTikTokShop, FAKE_CREDENTIALS } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import { freshDb } from './helpers.js';

// Two case runs at once (Shield Stars 100 box + Splash 50 box) through the real web UI.
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const run = existsSync('dist/web/index.html') && existsSync(CHROME) ? describe : describe.skip;
const SHOTS = 'test-results';

let db: Db, app: FastifyInstance, browser: Browser, page: Page, base: string;

run('two runs UI', () => {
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

  it('starts Splash next to Shield Stars, marks the box break with its run, and keeps their logs apart', async () => {
    await R.startRun(db, 't', { boxes: 100, name: 'Shield Stars' });
    const kc = await B.assignTeam(db, 't', { team: 'KC', buyer: 'Rob', how: 'bought', payment: 'other', price: 50 });
    await B.setHits(db, 't', kc.id, 'Patrick Mahomes **BLK');

    await page.goto(base);
    await page.fill('input[type=password]', 'pw');
    await page.keyboard.press('Enter');
    await page.click('button.tab:has-text("Run log")');
    await page.click('button:has-text("+ Start another run")');
    await page.fill('input[placeholder="Name, e.g. Splash"]', 'Splash');
    await page.click('button:has-text("Start 50 box run")');
    await page.waitForSelector('.runpicker button:has-text("Splash")');
    // The new run is the one shown; its log is empty and its box counter is its own.
    await expect.poll(() => page.locator('.panel').innerText()).toContain('of 50');
    await page.click('button:has-text("+1 box")');
    await expect.poll(() => page.locator('.panel').innerText()).toContain('Boxes opened: 1 of 50');
    expect(await page.locator('.panel').innerText()).toContain('No hits yet this run.');
    await page.screenshot({ path: `${SHOTS}/two-runs-runlog.png`, fullPage: true });

    // Teams tab: the break is still Shield Stars; switch it to Splash.
    await page.click('button.tab:has-text("Teams")');
    await page.waitForSelector('.breakrun');
    expect(await page.locator('.breakrun button.on').innerText()).toContain('Shield Stars');
    await page.click('.breakrun button:has-text("Splash")');
    await expect.poll(() => page.locator('.breakrun button.on').innerText()).toContain('Splash');
    await page.screenshot({ path: `${SHOTS}/two-runs-teams.png` });

    // Mahomes now counts for Splash, not Shield Stars.
    await page.click('button.tab:has-text("Run log")');
    await page.click('.runpicker button:has-text("Splash")');
    await expect.poll(() => page.locator('.panel').innerText()).toContain('Patrick Mahomes');
    await page.click('.runpicker button:has-text("Shield Stars")');
    await expect.poll(() => page.locator('.panel').innerText()).toContain('No hits yet this run.');
    expect(await page.locator('.panel').innerText()).toContain('of 100');

    // Split break: Mahomes was really from the Shield Stars box. Tap the hit, pick its run.
    await page.click('.runpicker button:has-text("Splash")');
    await page.click('.hitchip:has-text("Patrick Mahomes")');
    await page.selectOption('select[aria-label="Run"]', { label: 'Shield Stars' });
    // It leaves the Splash log and shows in Shield Stars, marked as moved there.
    await expect.poll(() => page.locator('.panel').innerText()).toContain('No hits yet this run.');
    await page.click('.runpicker button:has-text("Shield Stars")');
    await expect.poll(() => page.locator('.tile.t-black .v').innerText()).toBe('1');
    expect(await page.locator('.hitchip:has-text("Patrick Mahomes")').innerText()).toContain('Shield Stars');
    await page.click('.hitchip:has-text("Patrick Mahomes")');
    await page.screenshot({ path: `${SHOTS}/split-break-hit-run.png`, fullPage: true });

    // A third run of any size (The Chosen 12), and correcting the size of a run already open.
    await page.click('button:has-text("+ Start another run")');
    await page.fill('input[placeholder="Name, e.g. Splash"]', 'The Chosen 12');
    await page.fill('input[aria-label="Number of boxes"]', '14');
    await page.screenshot({ path: `${SHOTS}/custom-size-start.png` });
    await page.click('button:has-text("Start 14 box run")');
    await expect.poll(() => page.locator('.panel').innerText()).toContain('Boxes opened: 0 of 14');
    expect(await page.locator('.panel').innerText()).toContain('No hits yet this run.');
    await page.click('button:has-text("change size")');
    await page.fill('input[aria-label="Boxes in this run"]', '12');
    await page.click('button:has-text("Save size")');
    await expect.poll(() => page.locator('.panel').innerText()).toContain('Boxes opened: 0 of 12');
    await page.screenshot({ path: `${SHOTS}/custom-size-run.png` });
  });

  it('opens a past run and shows how many helmets each team hit', async () => {
    const { id } = await R.startRun(db, 't', { boxes: 50, name: 'Old Splash' });
    await R.importRunPaste(db, 't', 'ALPHA\tRAIDERS\tJEANTY SCRIPT **BLK\tBOWERS SF\n\tRAMS\tADAMS CUSTOM SF\nBRAVO\t\tMYSTERY LEGEND', id);
    await R.endRun(db, 't', id);
    await page.goto(base);
    await page.click('button.tab:has-text("Run log")');
    await page.click('.pastrun:has-text("Old Splash")');
    const count = (team: string) => page.locator(`.pastdetail .tc:has-text("${team}") b`).innerText();
    await expect.poll(() => count('Raiders')).toBe('2');
    expect(await count('Rams')).toBe('1');
    expect(await count('Bears')).toBe('0');
    expect(await page.locator('.pastdetail .tc').count()).toBe(32);
    expect(await page.locator('.pasthits tr:has-text("Raiders")').innerText()).toContain('JEANTY SCRIPT');
    // A hit that never got a team can still be given one, and the count follows.
    await page.selectOption('.pastdetail select', 'CHI');
    await expect.poll(() => count('Bears')).toBe('1');
    await page.locator('.pastruns').screenshot({ path: `${SHOTS}/past-run-by-team.png` });
    // Clicking it again closes it.
    await page.click('.pastrun:has-text("Old Splash")');
    await expect.poll(() => page.locator('.pastdetail').count()).toBe(0);
  });
});
