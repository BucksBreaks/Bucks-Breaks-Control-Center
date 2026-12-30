import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, Browser, Page } from 'playwright';
import { existsSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { buildApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { FakeTikTokShop } from '../src/fake/fakeTikTok.js';
import * as E from '../src/engine.js';
import { D, freshDb, rounds } from './helpers.js';

const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const run = existsSync('dist/web/index.html') && existsSync(CHROME) ? describe : describe.skip;

run('stream overlay: a buyer\'s name flashes and lands in the spot they bought (Bailey, 29 Dec)', () => {
  let db: Db, app: FastifyInstance, browser: Browser, ov: Page, url: string;
  beforeAll(async () => {
    db = await freshDb();
    app = await buildApp({ db, config: { ...loadConfig({}), consolePasscode: 'pw' }, fake: new FakeTikTokShop(), clients: { live: null, rehearsal: null } } as any);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const token = (await db.query('select display_token from board where id = 1')).rows[0].display_token;
    url = `http://127.0.0.1:${(app.server.address() as any).port}/overlay/suppy/${token}`;
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    await E.openRound(db, 't', 'L3', '1-1-1');
    await E.openRound(db, 't', 'L2', '1-1-1');
    const L3 = (await rounds(db, 'L3')).current!;
    await E.addManualClaim(db, 't', { roundId: L3.id, division: D('AFC East'), buyer: 'BeforeOpen' });
    ov = await browser.newPage({ viewport: { width: 1206, height: 260 } });
    ov.setDefaultTimeout(8000);
    await ov.goto(url);
    await ov.waitForSelector('.so-panel');
  });
  afterAll(async () => { await browser?.close(); await app?.close(); await db?.end(); });
  const tile = (p: Page, i: number) => p.locator('.so-t').nth(i);
  const buy = async (level: string, div: string, buyer: string, which: 'current' | 'next' = 'current') =>
    E.addManualClaim(db, 't', { roundId: (await rounds(db, level))[which]!.id, division: D(div), buyer });
  const idle = () => ov.locator('.bf').waitFor({ state: 'detached' });

  it('says SOLD while the name is up, then the name is in the spot', async () => {
    expect(await ov.locator('.bf').count()).toBe(0); // bought before the page opened: not replayed
    await buy('L3', 'NFC West', 'jeffreystar99');
    await ov.locator('.bf.show').waitFor();
    expect(await ov.locator('.bf-name').innerText()).toBe('jeffreystar99');
    expect(await ov.locator('.bf-label').innerText()).toBe('L3 · NFC WEST');
    expect(await tile(ov, D('NFC West')).locator('.so-n').innerText()).toBe('SOLD');
    // Up on the strip even when the overlay source is tall: TikTok's chat covers the lower part.
    await ov.setViewportSize({ width: 1206, height: 900 });
    const [band, strip] = [await ov.locator('.bf-band').boundingBox(), await ov.locator('.so-panel').boundingBox()];
    expect(band!.y + band!.height).toBeLessThan(strip!.y + strip!.height + 30);
    await ov.locator('.bf.land').waitFor();
    // The flying name ended inside the tile.
    const d = await ov.evaluate(() => { const c = (e: Element) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
      const a = c(document.querySelector('.bf-name')!), b = c(document.querySelector('.so-t.absorb')!); return Math.hypot(a[0] - b[0], a[1] - b[1]); });
    expect(d).toBeLessThan(5);
    expect(await tile(ov, D('NFC West')).locator('.so-n').innerText()).toBe('jeffreystar99');
    await idle();
    expect(await ov.textContent('body')).not.toMatch(/suppy/i);
  });

  it('shows a buyer of two spots once, and the strip follows a purchase in the next round', async () => {
    await Promise.all([buy('L2', 'AFC North', 'TwoSpots'), buy('L2', 'NFC South', 'TwoSpots')]);
    await ov.locator('.bf.land').waitFor();
    await idle();
    // Whether they came in together or one after the other, both end up on the strip.
    expect(await ov.locator('.so-t', { hasText: 'TwoSpots' }).count()).toBe(2);

    await E.openRound(db, 't', 'L3', '1-1-1');
    await buy('L3', 'AFC South', 'NextGuy', 'next');
    await ov.locator('.bf.show').waitFor();
    expect(await ov.locator('.bf-label').innerText()).toBe('NEXT L3 · AFC SOUTH');
    expect(await ov.locator('.so-title').innerText()).toMatch(/^NEXT L3/);
    await ov.locator('.so-t.absorb', { hasText: 'NextGuy' }).waitFor();
    await idle();
    expect(await ov.locator('.so-title').innerText()).toMatch(/^BREAK/);
  });

  it('skips a buyer removed while waiting, other levels when pinned, and everything with ?flash=0', async () => {
    const off = await browser.newPage({ viewport: { width: 1206, height: 260 } });
    await off.goto(url + '?flash=0');
    await off.waitForSelector('.so-panel');
    await buy('L2', 'AFC East', 'First');
    await ov.locator('.bf.show').waitFor();
    await off.locator('.so-t', { hasText: 'First' }).waitFor();
    expect(await off.locator('.bf').count()).toBe(0);
    const { claimId } = await buy('L2', 'AFC West', 'Removed');
    await E.removeClaim(db, 't', claimId, 'test');
    await idle();
    await ov.waitForTimeout(500);
    expect(await ov.locator('.bf').count()).toBe(0);

    await E.setSuppyPin(db, 't', 'L2');
    await ov.waitForTimeout(500);
    await buy('L3', 'NFC East', 'OtherLevel');
    await buy('L2', 'NFC East', 'PinnedLevel');
    await ov.locator('.bf-name', { hasText: 'PinnedLevel' }).waitFor();
    await idle();
    await ov.waitForTimeout(500);
    expect(await ov.locator('.bf').count()).toBe(0);
    expect(await ov.locator('.so-tab.on').innerText()).toMatch(/^L2 /);
  });
});
