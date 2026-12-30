import Fastify, { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyCookie from '@fastify/cookie';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import type { Db } from './db.js';
import { audit } from './db.js';
import type { Config } from './config.js';
import * as E from './engine.js';
import * as B from './boxbreak.js';
import * as R from './runlog.js';
import * as Dc from './discord.js';
import * as S from './sales.js';
import * as RS from './restock.js';
import * as H from './history.js';
import { FAKE_TEAM_SKUS, FAKE_DIV_SKUS } from './fake/fakeTikTok.js';
import { UserError } from './format.js';
import { LISTINGS, DIVISIONS, SKU_MAP, WAREHOUSE_ID } from './catalog.js';
import { loadListingSkus } from './tiktok/skus.js';
import { FakeTikTokShop } from './fake/fakeTikTok.js';
import { TikTokClient } from './tiktok/client.js';
import { safeEqualHex, verifyWebhook } from './tiktok/sign.js';

export interface AppDeps {
  db: Db; config: Config; fake: FakeTikTokShop; clients: { live: TikTokClient | null; rehearsal: TikTokClient };
  /** Called when TikTok signals an order change (with its order ID when the alert has one), so the order reader checks at once. */
  onOrderWebhook?: (orderId: string | null) => void;
}

const COOKIE = 'bb_session';

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { db, config, fake } = deps;
  const app = Fastify({ logger: false, bodyLimit: 100_000 });
  await app.register(fastifyCookie);

  const sessionValue = createHmac('sha256', config.sessionSecret).update('console:' + config.consolePasscode).digest('hex');
  const authed = (req: FastifyRequest) => safeEqualHex(String(req.cookies[COOKIE] ?? ''), sessionValue);
  const displayOk = async (token: string) => {
    const r = await db.query('select display_token from board where id = 1');
    return safeEqualHex(String(token ?? ''), r.rows[0].display_token);
  };

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof UserError) return reply.code(err.status).send({ error: err.message });
    if (err?.code === '23505') return reply.code(409).send({ error: 'Someone else just took that spot. The board has been refreshed.' });
    if (err?.validation || err?.statusCode === 400) return reply.code(400).send({ error: 'That request was not valid.' });
    console.error('[api]', err?.message);
    return reply.code(500).send({ error: 'Something went wrong and nothing was changed. Try again.' });
  });

  // ---------------------------------------------------------------- live updates
  const listeners = new Set<(v: string) => void>();
  let listenClient: pg.PoolClient | null = null;
  let fanout: NodeJS.Timeout | null = null;
  const connectListener = async () => {
    try {
      listenClient = await db.connect();
      // A burst of changes (several orders, a pluck and its stock pull) goes out as one "changed", so screens refresh once.
      listenClient.on('notification', () => {
        fanout ??= setTimeout(() => { fanout = null; listeners.forEach((fn) => fn('changed')); }, 60);
      });
      listenClient.on('error', () => { listenClient = null; setTimeout(connectListener, 2000); });
      await listenClient.query('listen board_changed');
    } catch { setTimeout(connectListener, 2000); }
  };
  await connectListener();
  app.addHook('onClose', async () => { if (fanout) clearTimeout(fanout); listenClient?.release(true); });

  const sse = (req: FastifyRequest, reply: FastifyReply) => {
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    reply.raw.write('retry: 2000\n\n');
    const send = (v: string) => reply.raw.write(`data: ${v}\n\n`);
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 15000);
    listeners.add(send);
    req.raw.on('close', () => { clearInterval(ping); listeners.delete(send); });
  };

  // ---------------------------------------------------------------- public
  app.get('/api/health', async () => {
    await db.query('select 1');
    return { ok: true };
  });
  app.post('/api/login', async (req, reply) => {
    const pass = String((req.body as any)?.passcode ?? '');
    if (!safeEqualHex(createHmac('sha256', 'x').update(pass).digest('hex'), createHmac('sha256', 'x').update(config.consolePasscode).digest('hex'))) {
      await new Promise((r) => setTimeout(r, 500));
      return reply.code(401).send({ error: 'Wrong passcode.' });
    }
    reply.setCookie(COOKIE, sessionValue, { path: '/', httpOnly: true, sameSite: 'lax', secure: req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https', maxAge: 60 * 60 * 24 * 30 });
    return { ok: true };
  });
  app.get('/api/display/:token/state', async (req, reply) => {
    if (!(await displayOk((req.params as any).token))) return reply.code(404).send({ error: 'Not found' });
    return E.getDisplayState(db);
  });
  app.get('/api/display/:token/events', async (req, reply) => {
    if (!(await displayOk((req.params as any).token))) return reply.code(404).send({ error: 'Not found' });
    sse(req, reply);
  });

  // TikTok order webhook (ORDER_STATUS_CHANGE). Only a "check now" signal: the order reader then
  // reads the order from TikTok as usual, so a fake, lost, late or repeated webhook can never place anyone.
  await app.register(async (hook) => {
    hook.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body));
    hook.post('/api/tiktok/webhook', async (req, reply) => {
      const raw = typeof req.body === 'string' ? req.body : '';
      if (!verifyWebhook(String(req.headers.authorization ?? ''), raw, config.tiktok.appKey, config.tiktok.appSecret)) return reply.code(401).send({ error: 'Unauthorized' });
      let orderId: string | null = null;
      try { const id = JSON.parse(raw)?.data?.order_id; if (typeof id === 'string' && /^\d{1,30}$/.test(id)) orderId = id; } catch { /* not JSON: still a valid nudge */ }
      deps.onOrderWebhook?.(orderId);
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- shared run log (Whatnot Control Center)
  // Locked by RUNLOG_SHARE_KEY (same value on both apps). Unset = these links don't exist.
  const shareOk = (req: FastifyRequest) => {
    const key = process.env.RUNLOG_SHARE_KEY ?? '';
    const got = String(req.headers['x-share-key'] ?? '');
    if (key.length < 16) return false;
    const a = Buffer.from(got), bb = Buffer.from(key);
    return a.length === bb.length && timingSafeEqual(a, bb);
  };
  const shareGate = (req: FastifyRequest, reply: FastifyReply) => {
    if ((process.env.RUNLOG_SHARE_KEY ?? '').length < 16) { reply.code(404).send({ error: 'Not found' }); return false; }
    if (!shareOk(req)) { reply.code(401).send({ error: 'Share key does not match.' }); return false; }
    return true;
  };
  app.post('/api/remote/run-hits', { bodyLimit: 256 * 1024 }, async (req, reply) => {
    if (!shareGate(req, reply)) return reply;
    return R.importRemoteHits(db, ((req.body ?? {}) as any).items);
  });
  app.get('/api/remote/run-summary', async (req, reply) => {
    if (!shareGate(req, reply)) return reply;
    return R.runSummary(db);
  });

  // ---------------------------------------------------------------- console (passcode)
  app.addHook('preHandler', async (req, reply) => {
    const url = req.url.split('?')[0];
    if (!url.startsWith('/api/') || url === '/api/login' || url === '/api/health' || url === '/api/tiktok/webhook' || url.startsWith('/api/display/') || url.startsWith('/api/remote/')) return;
    if (!authed(req)) return reply.code(401).send({ error: 'Please enter the passcode.' });
  });
  const actor = 'console';
  const b = (req: FastifyRequest) => (req.body ?? {}) as any;
  const id = (req: FastifyRequest) => Number((req.params as any).id);

  app.get('/api/state', async () => {
    const s = await E.getState(db);
    const token = (await db.query('select display_token from board where id = 1')).rows[0].display_token;
    return { ...s, displayToken: token, divisions: DIVISIONS, listings: LISTINGS.map((l) => ({ level: l.level, format: l.format, productId: l.productId })), liveConfigured: !!deps.clients.live };
  });
  app.get('/api/events', async (req, reply) => sse(req, reply));

  app.post('/api/levels', async (req) => E.setLevels(db, actor, b(req).levels));
  app.post('/api/roster-overlay', async (req) => E.setRosterShow(db, actor, b(req).show ?? null));
  app.post('/api/suppy-overlay/pin', async (req) => E.setSuppyPin(db, actor, b(req).level ?? null));
  app.post('/api/rounds', async (req) => E.openRound(db, actor, b(req).level, b(req).format));
  app.post('/api/rounds/:id/format', async (req) => E.setRoundFormat(db, actor, id(req), b(req).format));
  app.post('/api/rounds/:id/complete', async (req) => E.completeRound(db, actor, id(req)));
  app.post('/api/claims', async (req) => E.addManualClaim(db, actor, { roundId: Number(b(req).roundId), division: b(req).division, buyer: b(req).buyer, payment: b(req).payment, amount: b(req).amount, note: b(req).note }));
  app.post('/api/claims/:id/remove', async (req) => E.removeClaim(db, actor, id(req), b(req).reason ?? 'removed by operator'));
  app.post('/api/claims/:id/move', async (req) => E.moveClaim(db, actor, id(req), b(req).division));
  app.post('/api/claims/:id/rename', async (req) => E.renameClaim(db, actor, id(req), String(b(req).buyer ?? '')));
  app.post('/api/claims/:id/payment', async (req) => E.setPayment(db, actor, id(req), b(req).payment, b(req).amount));
  app.post('/api/claims/:id/stock', async (req) => E.setStockDone(db, actor, id(req), !!b(req).done));
  app.post('/api/claims/:id/clear-flag', async (req) => E.clearFlag(db, actor, id(req)));
  app.post('/api/plucks', async (req) => E.reserveSpot(db, actor, { sourceRoundId: Number(b(req).sourceRoundId), targetRoundId: Number(b(req).targetRoundId), division: b(req).division }));
  app.post('/api/cards', async (req) => E.setCard(db, actor, { roundId: Number(b(req).roundId), cardNo: Number(b(req).cardNo), division: b(req).division, credit: b(req).credit, team: b(req).team }));
  app.post('/api/cards/:id/destinations', async (req) => E.setCardDestinations(db, actor, id(req), (b(req).claimIds ?? []).map(Number)));
  app.post('/api/clear-all', async (req) => {
    if (b(req).confirm !== 'CLEAR') throw new UserError('Type CLEAR to confirm.');
    return E.clearAll(db, actor);
  });
  app.post('/api/alerts/:id/resolve', async (req) => E.resolveAlert(db, actor, id(req)));
  app.post('/api/orders/place', async (req) => E.placeUnplacedLine(db, actor, { orderId: String(b(req).orderId), lineId: String(b(req).lineId), roundId: Number(b(req).roundId), division: b(req).division }));
  app.post('/api/credit', async (req) => E.adjustCredit(db, actor, b(req)));
  app.post('/api/credit/clear-all', async (req) => E.clearAllCredit(db, actor, { confirm: b(req).confirm }));
  app.get('/api/credit/history', async (req) => E.creditHistory(db, String((req.query as any).buyer ?? '')));
  app.post('/api/tiktok/mode', async (req) => {
    const mode = b(req).mode;
    if (mode === 'live' && !deps.clients.live) throw new UserError('TikTok settings are not on the server yet. Follow the setup steps first.');
    return E.setTikTokMode(db, actor, mode);
  });
  app.post('/api/tiktok/auto-pull', async (req) => E.setAutoPull(db, actor, !!b(req).on));
  // Where TikTok sends order webhooks. Registering points them at this server (replacing the old Worker's address).
  const webhookTarget = (req: FastifyRequest) => {
    const t = (req.query as any)?.target ?? b(req).target;
    const c = t === 'rehearsal' ? deps.clients.rehearsal : deps.clients.live;
    if (!c) throw new UserError('TikTok settings are not on the server yet.');
    return c;
  };
  const ourWebhookAddress = (req: FastifyRequest) => {
    const proto = String(req.headers['x-forwarded-proto'] ?? req.protocol).split(',')[0].trim();
    return `${proto}://${req.headers.host}/api/tiktok/webhook`;
  };
  const orderWebhookAddress = async (c: TikTokClient) =>
    ((await c.getWebhooks())?.webhooks ?? []).find((w: any) => w.event_type === 'ORDER_STATUS_CHANGE')?.address ?? null;
  app.get('/api/tiktok/webhook-status', async (req) => {
    const ours = ourWebhookAddress(req);
    const current = await orderWebhookAddress(webhookTarget(req));
    return { ours, current, pointsHere: current === ours };
  });
  app.post('/api/tiktok/webhook-register', async (req) => {
    const c = webhookTarget(req);
    const ours = ourWebhookAddress(req);
    if (!ours.startsWith('https://') && b(req).target !== 'rehearsal') throw new UserError('Open the console on its https:// address (the Render link) and try again: TikTok only sends to https.');
    const before = await orderWebhookAddress(c);
    await c.setOrderWebhook(ours);
    const current = await orderWebhookAddress(c);
    await audit(db, actor, 'tiktok_webhook_registered', { before, after: current });
    return { ours, current, before, pointsHere: current === ours };
  });
  /** Safe write test: finds a SKU whose stock is already 0 and sets it to 0 again (changes nothing). */
  app.post('/api/tiktok/test-write', async (req) => {
    const which = b(req).target === 'live' ? deps.clients.live : deps.clients.rehearsal;
    if (!which) throw new UserError('TikTok settings are not on the server yet.');
    for (const l of LISTINGS) {
      const p = await which.getProduct(l.productId);
      const zero = (p?.skus ?? []).find((s: any) => (s.inventory ?? []).some((i: any) => String(i.warehouse_id) === WAREHOUSE_ID && Number(i.quantity) === 0));
      if (!zero) continue;
      const t0 = Date.now();
      await which.zeroStock(l.productId, [String(zero.id)], WAREHOUSE_ID);
      const ms = Date.now() - t0;
      const after = await which.getProduct(l.productId);
      const q = (after?.skus ?? []).find((s: any) => String(s.id) === String(zero.id))?.inventory?.find((i: any) => String(i.warehouse_id) === WAREHOUSE_ID)?.quantity;
      const entry = SKU_MAP.get(String(zero.id));
      return { ok: Number(q) === 0, message: `Wrote 0 to ${l.level} ${l.format} ${entry ? DIVISIONS[entry.division] : zero.id} (it was already 0) in ${ms} ms. Stock now: ${q}.` };
    }
    throw new UserError('No SKU is at 0 right now, so there is nothing safe to test on. Try again when a division is sold out.');
  });
  // Restock in TikTok: stock 1 for open spots, 0 for taken ones. Only when the operator taps it.
  const restockClient = async () => {
    const mode = (await db.query('select tiktok_mode from board where id = 1')).rows[0].tiktok_mode;
    if (mode === 'off') throw new UserError('TikTok is OFF. Turn on Live (or Rehearsal to practise) on the TikTok tab first.');
    const c = mode === 'live' ? deps.clients.live : deps.clients.rehearsal;
    if (!c) throw new UserError('TikTok settings are not on the server yet.');
    return { client: c, mode };
  };
  app.post('/api/rounds/:id/restock/preview', async (req) => {
    const p = await RS.previewSuppyRestock(db, id(req), b(req).listing);
    return { level: p.round.level, seq: p.round.seq, listing: p.listing.format, others: p.others.map((o) => o.format), open: p.open.map((d) => DIVISIONS[d]), taken: p.taken.map((d) => DIVISIONS[d]) };
  });
  app.post('/api/rounds/:id/restock', async (req) => { const { client, mode } = await restockClient(); return RS.restockSuppy(db, client, mode, actor, { roundId: id(req), listing: b(req).listing }); });
  /** Remove a round with no buyers; then set that level's listings to 0 in TikTok (best effort, shown in the message). */
  app.post('/api/rounds/:id/remove', async (req) => {
    const r = await E.removeRound(db, actor, id(req));
    const mode = (await db.query('select tiktok_mode from board where id = 1')).rows[0].tiktok_mode;
    const c = mode === 'live' ? deps.clients.live : mode === 'rehearsal' ? deps.clients.rehearsal : null;
    let stock = ' TikTok is OFF, so stock was not changed: set it to 0 in Seller Center if needed.';
    const still = (await db.query(`select id from rounds where level = $1 and status in ('current','next')`, [r.level])).rows.length;
    if (c && still) stock = ` ${r.level} stock was not changed because another ${r.level} round is still open: tap Restock on it if it should sell.`;
    else if (c) {
      try {
        for (const l of LISTINGS.filter((x) => x.level === r.level && x.skus.length)) await c.zeroStock(l.productId, l.skus, WAREHOUSE_ID);
        stock = ` Both ${r.level} listings set to 0 in TikTok${mode === 'rehearsal' ? ' (practice shop)' : ''}.`;
      } catch (e: any) { stock = ` Could not set ${r.level} stock to 0 in TikTok (${String(e?.message ?? e).slice(0, 80)}): do it in Seller Center.`; }
    }
    return { ...r, message: `${r.level} round ${r.seq} removed${r.released ? `, ${r.released} pluck${r.released === 1 ? '' : 's'} released` : ''}.` + stock };
  });
  app.post('/api/box/restock', async (req) => { const { client, mode } = await restockClient(); return RS.restockBoard(db, client, mode, actor, kind(req)); });
  app.post('/api/tiktok/watch-since', async (req) => E.setWatchSince(db, actor, b(req).time));

  /** Read-only check that every SKU in the catalog exists in TikTok with the expected division. */
  app.post('/api/tiktok/check', async (req) => {
    const which = b(req).target === 'live' ? deps.clients.live : deps.clients.rehearsal;
    if (!which) throw new UserError('TikTok settings are not on the server yet.');
    const results: { listing: string; ok: boolean; problems: string[] }[] = [];
    // New listings whose SKUs didn't load at startup: try again now (read only).
    const loadProblems = b(req).target === 'live' && LISTINGS.some((l) => !l.skus.length) ? await loadListingSkus(db, deps.clients.live).catch((e) => [String(e?.message ?? e)]) : [];
    for (const l of LISTINGS) {
      const problems: string[] = [];
      if (!l.skus.length) { results.push({ listing: `${l.level} ${l.format}`, ok: false, problems: [`SKU IDs not loaded from TikTok yet (${loadProblems.find((p) => p.startsWith(`${l.level} ${l.format}:`))?.replace(/^[^:]*: /, '') ?? 'switch to Live and check again'}). Each variant needs a division name, like "AFC North".`] }); continue; }
      try {
        const p = await which.getProduct(l.productId);
        const skus = new Map<string, string>((p?.skus ?? []).map((s: any) => [String(s.id), (s.sales_attributes ?? []).map((a: any) => a.value_name).join(' ')]));
        for (const skuId of l.skus) {
          const entry = SKU_MAP.get(skuId)!;
          const name = skus.get(skuId);
          if (name === undefined) problems.push(`${DIVISIONS[entry.division]}: SKU missing in TikTok`);
          else if (!name.toLowerCase().replace(/\s+/g, '').includes(DIVISIONS[entry.division].toLowerCase().replace(/\s+/g, ''))) problems.push(`${DIVISIONS[entry.division]}: TikTok calls this SKU "${name}"`);
        }
      } catch (e: any) { problems.push(e.message); }
      results.push({ listing: `${l.level} ${l.format}`, ok: problems.length === 0, problems });
    }
    return { results };
  });

  // ---------------------------------------------------------------- box breaks, giveaway, overlay
  const clientFor = async (target: unknown) => {
    const mode = (await db.query('select tiktok_mode from board where id = 1')).rows[0].tiktok_mode;
    const t = target === 'live' || target === 'rehearsal' ? target : mode === 'rehearsal' ? 'rehearsal' : 'live';
    const c = t === 'live' ? deps.clients.live : deps.clients.rehearsal;
    if (!c) throw new UserError('TikTok settings are not on the server yet.');
    return { client: c, mode: t as 'live' | 'rehearsal' };
  };
  app.get('/api/box', async () => ({ ...(await B.getBoxState(db)), runs: await R.breakRuns(db) }));
  app.post('/api/box/run', async (req) => R.setBreakRun(db, actor, { kind: b(req).kind, runId: b(req).runId, which: b(req).which }));
  app.get('/api/box/listings', async (req) => { const { client } = await clientFor((req.query as any).target); return B.searchTeamListings(client); });
  const kind = (req: FastifyRequest): B.BoardKind => (b(req).kind === 'divisions' ? 'divisions' : 'teams');
  app.post('/api/box/listing/preview', async (req) => { const { client, mode } = await clientFor(b(req).target); return B.readTeamListing(client, b(req).productId, mode, kind(req)); });
  app.post('/api/box/listing/use', async (req) => {
    const { client, mode } = await clientFor(b(req).target);
    const listing = await B.readTeamListing(client, b(req).productId, mode, kind(req)); // read again so prices are current
    await B.setTeamListing(db, actor, listing, kind(req));
    return listing;
  });
  app.post('/api/box/listing/clear', async (req) => B.clearTeamListing(db, actor, kind(req)));
  app.post('/api/box/teams', async (req) => B.assignTeam(db, actor, { kind: kind(req), team: b(req).team, buyer: b(req).buyer, how: b(req).how === 'suppy' ? 'suppy' : 'bought', payment: b(req).payment, price: b(req).price }));
  app.post('/api/box/teams/:id/remove', async (req) => B.removeTeam(db, actor, id(req)));
  app.post('/api/box/teams/:id/payment', async (req) => B.setTeamPayment(db, actor, id(req), { how: String(b(req).how ?? ''), price: b(req).price }));
  app.post('/api/box/teams/:id/hits', async (req) => B.setHits(db, actor, id(req), b(req).hits));
  app.post('/api/box/teams/:id/clear-flag', async (req) => B.clearTeamFlag(db, actor, id(req)));
  app.post('/api/box/new-break', async (req) => {
    if (b(req).confirm !== 'NEW') throw new UserError('Type NEW to confirm.');
    return B.newBoxBreak(db, actor, kind(req));
  });
  app.post('/api/box/last-break/done', async (req) => B.closeLastBreak(db, actor, kind(req)));
  app.get('/api/runs', async () => ({ ...(await R.getRunState(db)), discord: await Dc.discordStatus(db) }));
  app.post('/api/runs/discord', async (req) => Dc.setDiscord(db, actor, { on: b(req).on, url: b(req).url }, process.env.OVERLAY_ALLOW_LOCAL === '1'));
  app.post('/api/runs/discord/post-now', async () => Dc.forceDiscordPost(db, actor));
  app.post('/api/runs/start', async (req) => R.startRun(db, actor, b(req)));
  app.post('/api/runs/end', async (req) => R.endRun(db, actor, b(req).runId));
  app.post('/api/runs/discord-style', async (req) => R.setDiscordStyle(db, actor, b(req).runId, b(req).style));
  app.post('/api/runs/rename', async (req) => R.renameRun(db, actor, b(req).runId, b(req).name));
  app.post('/api/runs/size', async (req) => R.setRunBoxes(db, actor, b(req).runId, b(req).boxes));
  app.post('/api/runs/boxes', async (req) => R.setBoxesOpened(db, actor, b(req)));
  app.post('/api/runs/singles', async (req) => R.addSingle(db, actor, b(req)));
  app.post('/api/runs/import', async (req) => R.importRunPaste(db, actor, String(b(req).text ?? ''), b(req).runId));
  app.post('/api/runs/import/undo', async (req) => R.undoImport(db, actor, String(b(req).batch ?? '')));
  app.post('/api/runs/singles/:id', async (req) => R.updateSingle(db, actor, id(req), { hit: b(req).hit, buyer: b(req).buyer, remove: !!b(req).remove }));
  app.post('/api/giveaway/adjust', async (req) => B.adjustEntries(db, actor, b(req)));
  app.post('/api/giveaway/draw', async (req) => B.drawWinner(db, actor, { excludePrevious: b(req).excludePrevious !== false }));
  app.post('/api/giveaway/new-count', async (req) => {
    if (b(req).confirm !== 'NEW') throw new UserError('Type NEW to confirm.');
    return B.startNewCount(db, actor);
  });
  app.post('/api/overlay', async (req) => B.setOverlay(db, actor, { kind: kind(req), on: !!b(req).on, url: b(req).url }, process.env.OVERLAY_ALLOW_LOCAL === '1'));
  const sendCsv = (reply: FastifyReply, name: string, body: string) =>
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${name}"`).send(body);
  const stamp = () => new Date().toISOString().slice(0, 10);
  app.get('/api/export/teams.csv', async (_req, reply) => sendCsv(reply, `teams-${stamp()}.csv`, await B.teamsCsv(db, 'teams')));
  app.get('/api/export/divisionals.csv', async (_req, reply) => sendCsv(reply, `divisionals-${stamp()}.csv`, await B.teamsCsv(db, 'divisions')));
  app.get('/api/sales', async (req) => S.salesLog(db, (req.query as any).night));
  app.get('/api/history', async (req) => H.roundHistory(db, (req.query as any).night));
  app.get('/api/break-history', async (req) => H.breakHistory(db, (req.query as any).night));
  app.get('/api/export/sales.csv', async (req, reply) => { const f = await S.salesCsv(db, (req.query as any).night); return sendCsv(reply, f.name, f.body); });
  app.post('/api/sales/other', async (req) => S.addOtherSale(db, actor, b(req)));
  app.post('/api/sales/other/:id/remove', async (req) => S.removeOtherSale(db, actor, id(req)));
  app.post('/api/suppy-prices', async (req) => S.setSuppyPrices(db, actor, b(req).prices));
  app.post('/api/suppy-prices/read', async (req) => { const { client } = await clientFor(b(req).target); return S.readSuppyPrices(client); });
  app.get('/api/export/entries.csv', async (_req, reply) => sendCsv(reply, `giveaway-entries-${stamp()}.csv`, await B.entriesCsv(db)));

  // ---------------------------------------------------------------- rehearsal (fake TikTok)
  const rehearsalOnly = async () => {
    const m = (await db.query('select tiktok_mode from board where id = 1')).rows[0].tiktok_mode;
    if (m !== 'rehearsal') throw new UserError('Switch to Rehearsal mode first.');
  };
  app.post('/api/rehearsal/order', async (req) => {
    await rehearsalOnly();
    const { level, format, division, buyer, paid } = b(req);
    const sku = fake.skuFor(level, format, DIVISIONS[Number(division)]);
    const o = fake.createOrder({ skuId: sku, buyer: String(buyer || 'TestBuyer'), paid: paid !== false });
    return { orderId: o.id };
  });
  app.post('/api/rehearsal/team-order', async (req) => {
    await rehearsalOnly();
    const t = (b(req).kind === 'divisions' ? FAKE_DIV_SKUS : FAKE_TEAM_SKUS).find((x) => x.abbr === String(b(req).team));
    if (!t) throw new UserError('Pick a team.');
    const o = fake.createOrder({ skuId: t.id, buyer: String(b(req).buyer || 'TestBuyer') });
    return { orderId: o.id };
  });
  app.post('/api/rehearsal/pay', async (req) => { await rehearsalOnly(); fake.pay(String(b(req).orderId)); return { ok: true }; });
  app.post('/api/rehearsal/cancel', async (req) => { await rehearsalOnly(); fake.cancel(String(b(req).orderId)); return { ok: true }; });
  app.post('/api/rehearsal/fault', async (req) => { await rehearsalOnly(); fake.faults.failNext = Math.min(20, Number(b(req).failNext ?? 0)); return { ok: true }; });
  app.get('/api/rehearsal/orders', async () => fake.orders.slice(-30).reverse().map((o) => ({ id: o.id, buyer: o.buyer_nickname, status: o.status, sku: o.line_items[0]?.sku_id })));

  fake.register(app);

  // ---------------------------------------------------------------- web app
  const here = path.dirname(fileURLToPath(import.meta.url));
  const webDir = path.resolve(here, '../dist/web');
  if (existsSync(webDir)) {
    await app.register(fastifyStatic, { root: webDir, prefix: '/' });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/fake-tiktok/')) return reply.code(404).send({ error: 'Not found' });
      return reply.sendFile('index.html');
    });
  }
  return app;
}
