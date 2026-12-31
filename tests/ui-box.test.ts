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
const divWrites: any[] = [];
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
    fb.patch('/boards/bucks-breaks-main/sold.json', async (req) => { divWrites.push(req.body); return req.body; });
    await fb.listen({ port: 0, host: '127.0.0.1' });
    await E.setTikTokMode(db, 't', 'rehearsal');
    await E.setAutoPull(db, 't', true);
    await B.setOverlay(db, 't', { on: true, url: `http://127.0.0.1:${(fb.server.address() as any).port}/boards/bucks-breaks-main/teamBreakSold` }, true);
    await B.setOverlay(db, 't', { kind: 'divisions', on: true, url: `http://127.0.0.1:${(fb.server.address() as any).port}/boards/bucks-breaks-main/sold` }, true);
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
      // Wait for the save: tapping the row while it is still the open "give" form would close it instead.
      await expect.poll(async () => teamRow('Lions').innerText()).toMatch(/Kadie[\s\S]*Off-platform/);
      // Change how it was paid after the team is reserved: to credit (Kadie has none, so she owes), then back.
      await teamRow('Lions').locator('.teamline').click();
      await teamRow('Lions').locator('.teampay select').selectOption('credit');
      await expect.poll(async () => teamRow('Lions').locator('.teampay').innerText()).toMatch(/owes \$/);
      await teamRow('Lions').locator('.teampay').screenshot({ path: `${SHOTS}/box-2b-change-payment.png` });
      await teamRow('Lions').locator('button:has-text("Save payment")').click();
      await expect.poll(() => dialogs.at(-1)).toMatch(/Kadie: \$0 credit used, OWES \$/);
      await expect.poll(async () => teamRow('Lions').innerText()).toMatch(/Credit[\s\S]*owes \$/);
      await teamRow('Lions').locator('.teamline').click();
      await teamRow('Lions').locator('.teampay select').selectOption('offplatform');
      await teamRow('Lions').locator('button:has-text("Save payment")').click();
      await expect.poll(async () => teamRow('Lions').innerText()).toMatch(/Off-platform/);
      expect(await teamRow('Lions').innerText()).not.toMatch(/owes/);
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
      await expect.poll(() => overlayWrites.at(-1), { timeout: 5000 }).toMatchObject({ KC: 'Orod', DET: 'Kadie', BUF: 'Mossy', PHI: null });
      await expect.poll(async () => (await page.locator('.bcard', { hasText: 'Stream board' }).innerText())).toMatch(/synced/);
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

      // Hits card for Discord: hits typed with commas, colors guessed then tapped, black bags counted.
      await page.click('button.tab:has-text("Teams")');
      await teamRow('Chiefs').locator('input.hits').fill('Patrick Mahomes, Kelce/Mahomes dual, Jamaal Charles custom SF, Hunt **BLK');
      await teamRow('Chiefs').locator('input.hits').press('Enter');
      await teamRow('Bills').locator('input.hits').fill('Josh Allen **BLK');
      await teamRow('Bills').locator('input.hits').press('Enter');
      await page.click('button:has-text("Make hits card")');
      const card = page.locator('.bcard', { hasText: 'Hits card for Discord' });
      await expect.poll(async () => card.innerText()).toMatch(/black bags this run: 2/);
      const chip = (t: string) => card.locator('button.hitchip', { hasText: t });
      await expect.poll(async () => chip('Kelce/Mahomes dual').getAttribute('class')).toContain('c-multi');
      await expect.poll(async () => chip('Jamaal Charles custom SF').getAttribute('class')).toContain('c-paint');
      // Patrick Mahomes: blue. Jamaal Charles custom SF: purple and blue paper (two colors on one hit).
      await chip('Patrick Mahomes').first().click();
      await card.locator('.chipcolors button:has-text("Blue")').click();
      await expect.poll(async () => chip('Patrick Mahomes').first().getAttribute('class')).toContain('c-chaser');
      await card.locator('.chipcolors button:has-text("done")').click();
      await chip('Jamaal Charles custom SF').click();
      await card.locator('.chipcolors button:has-text("Blue")').click();
      await expect.poll(async () => chip('Jamaal Charles custom SF').getAttribute('class')).toMatch(/c-paint c-chaser/);
      expect(await card.locator('.chipcolors button:has-text("Purple")').getAttribute('aria-pressed')).toBe('true');
      await card.locator('.chipcolors').screenshot({ path: `${SHOTS}/box-5b-two-colors.png` });
      await card.locator('.chipcolors button:has-text("done")').click();
      expect((await db.query(`select hits from team_sales where team = 'KC' and board = 'teams'`)).rows[0].hits).toBe('Patrick Mahomes #c, Kelce/Mahomes dual, Jamaal Charles custom SF #pc, Hunt **BLK');
      // the card has a column for every hit (Chiefs has 4)
      expect(await card.locator('canvas').evaluate((c: HTMLCanvasElement) => {
        const ctx = c.getContext('2d')!; const d = ctx.getImageData(Math.round(c.width * 0.97), 25, 1, 1).data; return [d[0], d[1], d[2]];
      })).toEqual([255, 255, 255]);
      await card.locator('canvas').scrollIntoViewIfNeeded();
      await card.screenshot({ path: `${SHOTS}/box-5-hits-card.png` });
      // Teams that didn't hit are left off the image unless asked for.
      const lions = (await db.query(`select id from team_sales where team = 'DET' and board = 'teams' and status = 'active'`)).rows[0].id;
      expect(await card.locator('canvas').evaluate((c: HTMLCanvasElement) => c.height)).toBe(150);
      await B.setHits(db, 't', lions, '');
      await expect.poll(async () => card.locator('canvas').evaluate((c: HTMLCanvasElement) => c.height), { timeout: 8000 }).toBe(100);
      await card.locator('label:has-text("include teams with no hits") input').check();
      await expect.poll(async () => card.locator('canvas').evaluate((c: HTMLCanvasElement) => c.height)).toBe(150);
      await card.locator('label:has-text("include teams with no hits") input').uncheck();
      await B.setHits(db, 't', lions, 'Barry Sanders script');
      await expect.poll(async () => card.locator('canvas').evaluate((c: HTMLCanvasElement) => c.height), { timeout: 8000 }).toBe(150);

      // Divisionals: own listing and board, credit allowed, no giveaway entries, division board crosses off 4 teams.
      await page.click('button.tab:has-text("Divisionals")');
      await page.click('button:has-text("Show my practice shop listings")');
      await page.locator('tr', { hasText: 'Practice Divisional Helmet Break' }).locator('button:has-text("Check this one")').click();
      await page.waitForSelector('.preview');
      expect(await page.locator('.preview tbody tr').count()).toBe(8);
      await page.click('button:has-text("Use this listing")');
      await page.waitForSelector('text=Practice Divisional Helmet Break');
      await teamRow('AFC East').locator('.teamline').click();
      await teamRow('AFC East').locator('input[placeholder=Buyer]').fill('Golfdad');
      await teamRow('AFC East').locator('button:has-text("Give division")').click();
      await page.locator('.rehearsal select').selectOption('NFC North');
      await page.fill('.rehearsal input', 'Chelsea');
      await page.click('button:has-text("Buy division (paid)")');
      await expect.poll(async () => (await teamRow('NFC North').innerText()), { timeout: 8000 }).toMatch(/Chelsea[\s\S]*TikTok/);
      await expect.poll(() => divWrites.at(-1), { timeout: 5000 }).toMatchObject({ BUF: 'Golfdad', MIA: 'Golfdad', NE: 'Golfdad', NYJ: 'Golfdad', CHI: 'Chelsea', DET: 'Chelsea', GB: 'Chelsea', MIN: 'Chelsea', KC: null });
      expect(overlayWrites.at(-1)).toMatchObject({ KC: 'Orod', MIA: null, CHI: null }); // team board unaffected
      await page.screenshot({ path: `${SHOTS}/box-6-divisionals.png`, fullPage: true });
      expect((await B.computeEntries(db)).total).toBe(44);

      // Who has what, for viewers to screenshot: see-through until shown, then every team and its owner.
      const tok = (await db.query('select display_token from board where id = 1')).rows[0].display_token;
      const who = await browser.newPage({ viewport: { width: 540, height: 960 }, deviceScaleFactor: 2 });
      await who.goto(`${base}/overlay/who/${tok}`);
      await who.waitForTimeout(800);
      expect(await who.locator('.ro-panel').count()).toBe(0);
      await page.click('button.tab:has-text("Teams")');
      await page.click('button:has-text("Show who-has-what on stream")');
      await who.waitForSelector('.ro-panel', { timeout: 8000 });
      expect(await who.locator('.ro-row').count()).toBe(32);
      expect(await who.locator('.ro-row', { hasText: 'CHIEFS' }).innerText()).toMatch(/Orod/);
      expect(await who.locator('.ro-team.suppy').count()).toBe(0); // Suppy wins are for the console only, not viewers
      expect(await who.locator('.ro-row', { hasText: 'LIONS' }).innerText()).toMatch(/Kadie/);
      expect(await who.locator('.ro-row.open', { hasText: 'RAVENS' }).count()).toBe(1);
      await who.waitForTimeout(600);
      await who.screenshot({ path: `${SHOTS}/box-10-who-has-what-teams.png`, omitBackground: true });
      await page.click('button.tab:has-text("Divisionals")');
      await page.click('button:has-text("Show who-has-what on stream")');
      await expect.poll(async () => who.locator('.ro-row').count(), { timeout: 8000 }).toBe(8);
      expect(await who.locator('.ro-row', { hasText: 'AFC EAST' }).innerText()).toMatch(/Golfdad/);
      await who.waitForTimeout(600);
      await who.screenshot({ path: `${SHOTS}/box-11-who-has-what-divisions.png`, omitBackground: true });
      await page.click('button:has-text("Hide who-has-what from stream")');
      await expect.poll(async () => who.locator('.ro-panel').count(), { timeout: 8000 }).toBe(0);
      await who.close();

      // Run log: start a 100 box run, open boxes, log a dome, divisional hits count by themselves.
      await page.click('button.tab:has-text("Run log")');
      await page.fill('input[placeholder^="Name (optional)"]', 'Fresh run');
      await page.click('button:has-text("Start 100 box run")');
      await page.click('button:has-text("+1 box")');
      await page.waitForTimeout(300);
      await page.click('button:has-text("+1 box")');
      await page.fill('input[placeholder^="e.g. Emmitt"]', 'Emmitt Smith Dome **BLK');
      await page.fill('input[placeholder^="Who got it"]', 'Bad Santa');
      await page.click('button:has-text("Log hit")');
      const d = await B.assignTeam(db, 't', { kind: 'divisions', team: 'NFC West', buyer: 'Rob', how: 'bought', price: 150 });
      await B.setHits(db, 't', d.id, 'Kurt Warner Custom SF, Puka Nacua #c');
      const tile = (k: string) => page.locator(`.tile.t-${k} .v`).innerText();
      await expect.poll(() => tile('black'), { timeout: 8000 }).toBe('1');
      await expect.poll(() => tile('purple'), { timeout: 8000 }).toBe('1');
      await expect.poll(() => tile('sf')).toBe('1');
      await expect.poll(() => tile('blue')).toBe('1');
      await expect.poll(() => tile('all')).toBe('3');
      await expect.poll(async () => page.locator('.panel').innerText()).toMatch(/Boxes opened: 5 of 100/); // 3 hits + 2 by hand
      expect(await page.locator('.panel').innerText()).toContain('3 hits logged, 5 boxes counted.');
      await page.screenshot({ path: `${SHOTS}/box-7a-runlog-count.png` });
      await page.click('button:has-text("Match the hits")');
      await expect.poll(async () => page.locator('.panel').innerText()).toMatch(/Boxes opened: 3 of 100/);
      // Paste rows from the old spreadsheet into the run.
      await page.click('summary:has-text("Paste hits from your spreadsheet")');
      await page.fill('textarea.paste', 'ALPHA\tRAIDERS\tJEANTY SCRIPT **BLK\n\tRAMS\tADAMS CUSTOM SF\nBRAVO\tBEARS\tURLACHER\tDIVISIONAL\tNN\n\n\tCOLTS\tEDGERRIN JAMES');
      await page.click('button:has-text("Add to this run")');
      await expect.poll(() => tile('all'), { timeout: 8000 }).toBe('7');
      // The Colts row came in with no owner (after an empty line): type it in.
      const colts = page.locator('tr', { hasText: 'EDGERRIN JAMES' });
      await colts.locator('input.ownerin').fill('Charlie');
      await colts.locator('button:has-text("Save")').click();
      await expect.poll(async () => (await db.query(`select buyer from run_singles where hit = 'EDGERRIN JAMES'`)).rows[0].buyer).toBe('Charlie');
      await expect.poll(async () => colts.locator('button.owner').innerText()).toBe('Charlie');
      await expect.poll(() => tile('black')).toBe('2');
      await expect.poll(() => tile('sf')).toBe('2');
      await page.screenshot({ path: `${SHOTS}/box-7-runlog.png`, fullPage: true });
      await expect.poll(async () => page.locator('.teamcounts').innerText()).toMatch(/Raiders\s+1/);
      // Hits this run, grouped by team: each hit under the team it counted for, A to Z, no-team hits last.
      // A team code at the start of a hit puts it with that team, same as the full name.
      await page.fill('input[placeholder^="e.g. Emmitt"]', 'GB Jordan Love SF');
      await page.click('button:has-text("Log hit")');
      await expect.poll(() => page.inputValue('input[placeholder^="e.g. Emmitt"]'), { timeout: 8000 }).toBe(''); // logged and cleared
      await page.fill('input[placeholder^="e.g. Emmitt"]', 'Packers Brett Favre Custom');
      await page.click('button:has-text("Log hit")');
      await expect.poll(async () => page.locator('.teamcounts').innerText(), { timeout: 8000 }).toMatch(/Packers\s+2/);
      await page.click('button:has-text("By team")');
      await page.waitForSelector('.hitsbyteam');
      expect(await page.locator('.hitsbyteam').innerText()).toMatch(/Packers\s+2 hits[\s\S]*GB Jordan Love SF[\s\S]*Brett Favre Custom[\s\S]*Raiders/);
      const heads = await page.locator('.hitsbyteam tr.teamhead').allInnerTexts();
      expect(heads.map((h) => h.split(/\s+/)[0])).toEqual([...heads.map((h) => h.split(/\s+/)[0])].sort((a, b) => (a === 'No' ? 1 : b === 'No' ? -1 : a.localeCompare(b))));
      expect(await page.locator('.hitsbyteam').innerText()).toMatch(/Raiders\s+1 hit[\s\S]*ALPHA[\s\S]*JEANTY SCRIPT/);
      await page.screenshot({ path: `${SHOTS}/box-7b-runlog-by-team.png`, fullPage: true });
      // A divisional hit logged under the wrong team: tap the chip and pick the right one (Bailey, 17 Dec).
      const kurt = () => page.locator('.hitsbyteam tr', { hasText: 'Kurt Warner' });
      const kurtHits = async () => (await db.query('select hits from team_sales where id = $1', [d.id])).rows[0].hits;
      await kurt().locator('.hitchip').click();
      expect(await kurt().locator('.chipteam optgroup[label="This division"] option').allInnerTexts()).toEqual(['Cardinals', 'Rams', '49ers', 'Seahawks']);
      await kurt().locator('.chipteam select').selectOption('ARI');
      await expect.poll(kurtHits, { timeout: 8000 }).toBe('Kurt Warner Custom SF @ARI, Puka Nacua #c');
      await expect.poll(async () => page.locator('.hitsbyteam').innerText()).toMatch(/Cardinals\s+1 hit[\s\S]*Kurt Warner/);
      await kurt().locator('.hitchip').click();
      await page.screenshot({ path: `${SHOTS}/box-7c-runlog-change-team.png`, fullPage: true });
      await kurt().locator('.chipteam select').selectOption('LAR'); // oops, it was the Rams
      await expect.poll(kurtHits, { timeout: 8000 }).toBe('Kurt Warner Custom SF @LAR, Puka Nacua #c');
      await expect.poll(async () => page.locator('.teamcounts').innerText()).toMatch(/Rams\s+2/);
      expect(await page.locator('.teamcounts').innerText()).toMatch(/Cardinals\s+0/);
      // Same picker in the "In order logged" list.
      await page.click('button:has-text("In order logged")');
      const row = page.locator('tr', { hasText: 'Kurt Warner' });
      await row.locator('.hitchip', { hasText: 'Kurt Warner' }).click();
      expect(await row.locator('.chipteam select').inputValue()).toBe('LAR');
      await row.locator('.chipteam select').selectOption('*auto'); // back to no team
      await expect.poll(kurtHits, { timeout: 8000 }).toBe('Kurt Warner Custom SF, Puka Nacua #c');
      // A typo in the player's name: "fix name" in the same popup (Bailey, 17 Dec). Colors and team stay.
      const puka = page.locator('tr', { hasText: 'Puka Nacua' });
      await puka.locator('.hitchip', { hasText: 'Puka Nacua' }).click();
      await puka.locator('button:has-text("fix name")').click();
      await puka.locator('input[aria-label="Hit name"]').fill('Puka Nakua, Rams');
      await page.screenshot({ path: `${SHOTS}/box-7d-runlog-fix-name.png`, fullPage: true });
      await puka.locator('input[aria-label="Hit name"]').press('Enter');
      await expect.poll(kurtHits, { timeout: 8000 }).toBe('Kurt Warner Custom SF, Puka Nakua Rams #c');
      await page.click('button:has-text("By team")');
      await page.reload();
      await page.click('button.tab:has-text("Run log")');
      await page.waitForSelector('.hitsbyteam'); // the choice is remembered
      await page.click('button:has-text("In order logged")');
      await expect.poll(async () => page.locator('.hitsbyteam').count()).toBe(0);

      // Breaker screen: remaining teams bar along the bottom.
      const token = (await db.query('select display_token from board where id = 1')).rows[0].display_token;
      await page.goto(`${base}/display/${token}`);
      await page.waitForSelector('.dteams');
      const bar = await page.locator('.dteams').innerText();
      expect(bar).toMatch(/TEAMS LEFT \(29\)/);
      expect(bar).not.toMatch(/CHIEFS|LIONS|BILLS/);
      expect(bar).toMatch(/RAIDERS/);
      // Divisional break board below the levels: scroll down to see who has each division.
      const divs = await page.locator('.ddivs').innerText();
      expect(divs).toMatch(/DIVISIONAL BREAK\s+3\/8/);
      expect(divs).toMatch(/AFC East[\s\S]*Golfdad/);
      expect(divs).toMatch(/NFC North[\s\S]*Chelsea/);
      expect(await page.locator(".ddivs li.open").count()).toBe(5);
      await page.locator('.ddivs').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/box-9-breaker-divisionals.png` });
      await page.screenshot({ path: `${SHOTS}/box-8-breaker-screen.png`, fullPage: true });

      // Next break sells while the last one is still being ripped: the last break stays on the Teams tab with its hits card.
      await page.goto(base);
      await page.click('button.tab:has-text("Teams")');
      await page.fill('input[placeholder="Type NEW"]', 'NEW');
      await page.click('button:has-text("Start next box break")');
      const last = page.locator('.lastbreak');
      await expect.poll(async () => last.count(), { timeout: 8000 }).toBe(1);
      expect(await last.innerText()).toMatch(/Last box break[\s\S]*Chiefs/);
      const bills = last.locator('.teamline', { hasText: 'Bills' }).locator('input.hits');
      await bills.fill('Josh Allen **BLK, Jim Kelly custom');
      await bills.press('Enter');
      await expect.poll(async () => (await db.query(`select hits from team_sales where team = 'BUF' and board = 'teams' and status = 'archived'`)).rows[0].hits, { timeout: 8000 }).toBe('Josh Allen **BLK, Jim Kelly custom');
      await last.locator('button:has-text("Make hits card")').click();
      await expect.poll(async () => last.locator('canvas').evaluate((c: HTMLCanvasElement) => c.height)).toBeGreaterThan(0);
      expect(await page.locator('.teamgrid .who').count()).toBe(0); // the board itself is empty for the next break
      await last.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/box-10-last-break.png`, fullPage: true });
      await last.locator('button:has-text("Done with last break")').click();
      await expect.poll(async () => page.locator('.lastbreak').count(), { timeout: 8000 }).toBe(0);
    } catch (e) { await page.screenshot({ path: `${SHOTS}/BOX-FAILED.png`, fullPage: true }); throw e; }
  }, 120000);
});
