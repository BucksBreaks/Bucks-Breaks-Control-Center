import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, Browser, Page } from 'playwright';
import { existsSync, mkdirSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { buildApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { FakeTikTokShop, FAKE_CREDENTIALS } from '../src/fake/fakeTikTok.js';
import { TikTokClient } from '../src/tiktok/client.js';
import { OrderPoller } from '../src/tiktok/poller.js';
import { freshDb } from './helpers.js';

// Full-night walkthrough through the real web UI, as an operator would click it.
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const run = existsSync('dist/web/index.html') && existsSync(CHROME) ? describe : describe.skip;
const SHOTS = 'test-results';

let db: Db, app: FastifyInstance, browser: Browser, page: Page, poller: OrderPoller, base: string;

run('operator UI end to end', () => {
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
    poller = new OrderPoller(db, { live: null, rehearsal }, 300);
    poller.start();
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('dialog', (d) => d.accept());
  });
  afterAll(async () => { poller?.stop(); await browser?.close(); await app?.close(); await db?.end(); });

  const level = (name: string) => page.locator('section.level', { has: page.locator('h2', { hasText: new RegExp('^' + name) }) });
  const row = (lvl: string, div: string, which = 'CURRENT') => level(lvl).locator('.round', { has: page.locator('.tag', { hasText: which }) }).locator('li.spot', { has: page.locator('.div', { hasText: div }) });

  it('runs a night: rounds, TikTok auto-fill, manual buyers, plucks, flips, transfer, credit, display', async () => {
    try { await night(); } catch (e) { await page.screenshot({ path: `${SHOTS}/FAILED.png`, fullPage: true }); throw e; }
  }, 120000);

  async function night() {
    page.setDefaultTimeout(8000);
    await page.goto(base);
    await page.fill('input[type=password]', 'pw');
    await page.click('button:has-text("Enter")');
    await page.waitForSelector('nav >> text=Suppy');

    for (const [lvl, label] of [['L3', 'Open L3 round'], ['L2', 'Open L2 round'], ['L1', 'Open L1 round']]) {
      await level(lvl).locator('button', { hasText: label }).click();
      await level(lvl).locator('.tag', { hasText: 'CURRENT' }).waitFor();
    }

    // Rehearsal: a paid TikTok order appears by itself.
    await page.click('nav >> text=TikTok');
    await page.click('text=Rehearsal (practice shop)');
    await page.waitForSelector('text=Practice shop');
    await page.locator('.rehearsal select').nth(2).selectOption({ label: 'AFC East' });
    await page.fill('.rehearsal input', 'TokBuyer');
    await page.click('text=Buy (paid)');
    await page.click('nav >> text=Suppy');
    await expect.poll(async () => (await row('L3', 'AFC East').textContent()) ?? '', { timeout: 8000 }).toContain('TokBuyer');

    // Manual entries for the rest of L3 (fast typing + Enter).
    const names = ['Ann', 'Bob', 'Cat', 'Dan', 'Eve', 'Fay', 'Gus'];
    const divs = ['AFC North', 'AFC South', 'AFC West', 'NFC East', 'NFC North', 'NFC South', 'NFC West'];
    for (let i = 0; i < divs.length; i++) {
      await row('L3', divs[i]).locator('input').fill(names[i]);
      await row('L3', divs[i]).locator('input').press('Enter');
      await expect.poll(async () => (await row('L3', divs[i]).textContent()) ?? '').toContain(names[i]);
    }
    expect(await level('L3').locator('.count').first().textContent()).toContain('8/8');
    // Fix a typo in a typed name from the spot's menu.
    await row('L3', 'AFC North').locator('button.dots').click();
    await row('L3', 'AFC North').locator('.fixname input').fill('Abe');
    await row('L3', 'AFC North').locator('button:has-text("Save name")').click();
    await expect.poll(async () => (await row('L3', 'AFC North').locator('.who').textContent()) ?? '').toBe('Abe');
    await row('L3', 'AFC North').locator('button.dots').click();
    await row('L3', 'AFC North').locator('.fixname input').fill('Ann');
    await row('L3', 'AFC North').locator('button:has-text("Save name")').click();
    await expect.poll(async () => (await row('L3', 'AFC North').locator('.who').textContent()) ?? '').toBe('Ann');
    // Manual buyers carry a "Pull stock" reminder; TikTok buyers don't.
    expect(await row('L3', 'AFC North').locator('.pull').count()).toBe(1);
    expect(await row('L3', 'AFC East').locator('.pull').count()).toBe(0);

    // Pluck 3 L2 divisions for the L3 winners.
    await level('L3').locator('button', { hasText: '+ Pluck a division' }).click();
    for (const d of ['AFC East', 'NFC North', 'NFC West']) {
      await level('L3').locator('.picker .grid4 button', { hasText: d }).first().click();
      await expect.poll(async () => (await row('L2', d).textContent()) ?? '').toContain('Reserved for L3');
    }
    await page.screenshot({ path: `${SHOTS}/1-board-before-flips.png`, fullPage: true });

    // Flip three cards and pick destinations.
    const flips = [['AFC East', 'L2 AFC East'], ['NFC South', 'L2 NFC North'], ['AFC North', 'L2 NFC West']];
    for (let i = 0; i < 3; i++) {
      const card = level('L3').locator('.card').nth(i);
      await card.locator('select').first().selectOption({ label: flips[i][0] });
      await card.locator('select').nth(1).waitFor();
      await card.locator('select').nth(1).selectOption({ label: flips[i][1] });
      await expect.poll(async () => card.locator('select').nth(1).inputValue()).not.toBe('');
    }
    await level('L3').locator('button', { hasText: 'Finish round & move winners' }).click();
    await expect.poll(async () => (await row('L2', 'AFC East').textContent()) ?? '').toContain('TokBuyer');
    expect(await row('L2', 'NFC North').textContent()).toContain('Fay');
    expect(await row('L2', 'NFC West').textContent()).toContain('Ann');
    await page.screenshot({ path: `${SHOTS}/2-after-l3-finished.png`, fullPage: true });

    // Credit: add and see the balance.
    await page.click('nav >> text=Credit');
    await page.fill('input[placeholder=Buyer]', 'Ann');
    await page.fill('.panel input[placeholder="$"]', '50');
    await page.click('button:has-text("Add credit")');
    await expect.poll(async () => (await page.locator('.tbl').first().textContent()) ?? '').toContain('$50.00');
    await page.fill('input[placeholder=Buyer]', 'Big_Dom_22');
    await page.fill('.panel input[placeholder="$"]', '40');
    await page.click('button:has-text("Add credit")');
    await expect.poll(async () => (await page.locator('.tbl').first().textContent()) ?? '').toContain('$40.00');

    // Name help: buyer boxes suggest known names (TikTok usernames, credit holders); paying with credit
    // under a name that has none offers the close match.
    const opts = await page.locator('datalist#buyers option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
    expect(opts.slice(0, 2).sort()).toEqual(['Ann', 'Big_Dom_22']); // credit holders first
    expect(opts).toContain('TokBuyer'); // from TikTok orders
    await page.click('nav >> text=Suppy');
    const spot = row('L1', 'AFC East');
    expect(await spot.locator('input.who-in').getAttribute('list')).toBe('buyers');
    await spot.locator('input.who-in').fill('bigdom22');
    await spot.locator('select').selectOption('credit');
    await expect.poll(async () => (await spot.locator('.creditcheck').textContent()) ?? '').toContain('No credit under “bigdom22”. Did you mean Big_Dom_22 ($40.00)?');
    await spot.screenshot({ path: `${SHOTS}/5-name-help.png` });
    await spot.locator('.creditcheck button').click();
    expect(await spot.locator('input.who-in').inputValue()).toBe('Big_Dom_22');
    await expect.poll(async () => (await spot.locator('.creditcheck').textContent()) ?? '').toBe('Credit $40.00');
    await spot.locator('input.who-in').fill('');
    await page.click('nav >> text=Credit');
    // End of night: clear all credit (needs CLEAR typed), balances list empties.
    const clear = page.locator('.clearcredit');
    expect(await clear.locator('button:has-text("Clear all credit")').isDisabled()).toBe(true);
    await clear.locator('input').fill('CLEAR');
    await clear.screenshot({ path: `${SHOTS}/4-clear-credit.png` });
    await clear.locator('button:has-text("Clear all credit")').click();
    await expect.poll(async () => (await page.locator('.tbl').first().textContent()) ?? '').toContain('No open balances');
    expect(await page.locator('.clearcredit').count()).toBe(0);

    // A spot held for the NEXT L3 round's winner looks different on the breaker screen.
    const s0 = await (await page.request.get(base + '/api/state')).json();
    const roundOf = (st: any, lvl: string, status: string) => st.view.find((l: any) => l.level === lvl).rounds.find((r: any) => r.status === status);
    if (!roundOf(s0, 'L3', 'current')) expect((await page.request.post(base + '/api/rounds', { data: { level: 'L3', format: '1-1-1' } })).ok()).toBe(true);
    if (!roundOf(s0, 'L3', 'next')) expect((await page.request.post(base + '/api/rounds', { data: { level: 'L3', format: '1-1-1' } })).ok()).toBe(true);
    const s1 = await (await page.request.get(base + '/api/state')).json();
    const l2cur = roundOf(s1, 'L2', 'current');
    const freeDiv = l2cur.spots.find((sp: any) => !sp.claim).division;
    expect((await page.request.post(base + '/api/plucks', { data: { sourceRoundId: roundOf(s1, 'L3', 'next').id, targetRoundId: l2cur.id, division: freeDiv } })).ok()).toBe(true);

    // Display page shows the names, read-only.
    const s = await (await page.request.get(base + '/api/state')).json();
    const display = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await display.goto(`${base}/display/${s.displayToken}`);
    await expect.poll(async () => (await display.textContent('body')) ?? '').toContain('TokBuyer');
    await expect.poll(async () => display.locator('.dspots li.reserved.next .dbuyer').first().textContent()).toBe('Reserved (next)');
    await display.screenshot({ path: `${SHOTS}/3-display.png`, fullPage: true });

    // Stream overlay (Suppy strip): see-through, follows the level being sold, can be pinned.
    const ov = await browser.newPage({ viewport: { width: 1206, height: 260 } });
    await ov.goto(`${base}/overlay/suppy/${s.displayToken}`);
    await ov.waitForSelector('.so-panel');
    expect(await ov.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    expect(await ov.locator('.so-tab.on').innerText()).toMatch(/^L2 /); // newest action: the pluck held in L2
    expect(await ov.locator('.so-t.held .so-n').first().innerText()).toBe('NEXT');
    expect(await ov.locator('.so-t', { hasText: 'TokBuyer' }).count()).toBe(1);
    expect(await ov.textContent('body')).not.toMatch(/suppy/i); // TikTok flags the word: never on stream
    await ov.screenshot({ path: `${SHOTS}/6-suppy-overlay.png`, omitBackground: true });
    // Pin L3 from the board, then back to auto.
    await page.click('nav >> text=Suppy');
    await page.locator('.overlaypin button', { hasText: 'L3' }).click();
    await expect.poll(async () => ov.locator('.so-tab.on').innerText(), { timeout: 8000 }).toMatch(/^L3 0\/8/);
    expect(await ov.locator('.so-t.open').count()).toBe(8);
    expect(await ov.locator('.so-open').innerText()).toBe('8 OPEN');
    await page.locator('.overlaypin button', { hasText: 'Auto' }).click();
    await expect.poll(async () => ov.locator('.so-tab.on').innerText(), { timeout: 8000 }).toMatch(/^L2 /);
    const slim = await browser.newPage({ viewport: { width: 1206, height: 200 } });
    await slim.goto(`${base}/overlay/suppy/${s.displayToken}?style=slim`);
    await slim.waitForSelector('.so-panel.slim .so-badge');
    expect(await slim.locator('.so-badge b').innerText()).toBe('L2');
    expect(await slim.textContent('body')).not.toMatch(/suppy/i);
    await slim.screenshot({ path: `${SHOTS}/6b-suppy-overlay-slim.png`, omitBackground: true });
    // Bad token → nothing.
    const bad = await page.request.get(base + '/api/display/deadbeef/state');
    expect(bad.status()).toBe(404);
    // Console API needs the passcode.
    const anon = await (await browser.newContext()).request.get(base + '/api/state');
    expect(anon.status()).toBe(401);
  }
});
