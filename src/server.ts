import Fastify, { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyCookie from '@fastify/cookie';
import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import type { Db } from './db.js';
import type { Config } from './config.js';
import * as E from './engine.js';
import { UserError } from './format.js';
import { LISTINGS, DIVISIONS, SKU_MAP, WAREHOUSE_ID } from './catalog.js';
import { FakeTikTokShop } from './fake/fakeTikTok.js';
import { TikTokClient } from './tiktok/client.js';
import { safeEqualHex } from './tiktok/sign.js';

export interface AppDeps { db: Db; config: Config; fake: FakeTikTokShop; clients: { live: TikTokClient | null; rehearsal: TikTokClient } }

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
    if (err instanceof UserError) return reply.code(400).send({ error: err.message });
    if (err?.code === '23505') return reply.code(409).send({ error: 'Someone else just took that spot. The board has been refreshed.' });
    if (err?.validation || err?.statusCode === 400) return reply.code(400).send({ error: 'That request was not valid.' });
    console.error('[api]', err?.message);
    return reply.code(500).send({ error: 'Something went wrong and nothing was changed. Try again.' });
  });

  // ---------------------------------------------------------------- live updates
  const listeners = new Set<(v: string) => void>();
  let listenClient: pg.PoolClient | null = null;
  const connectListener = async () => {
    try {
      listenClient = await db.connect();
      listenClient.on('notification', () => listeners.forEach((fn) => fn('changed')));
      listenClient.on('error', () => { listenClient = null; setTimeout(connectListener, 2000); });
      await listenClient.query('listen board_changed');
    } catch { setTimeout(connectListener, 2000); }
  };
  await connectListener();
  app.addHook('onClose', async () => { listenClient?.release(true); });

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

  // ---------------------------------------------------------------- console (passcode)
  app.addHook('preHandler', async (req, reply) => {
    const url = req.url.split('?')[0];
    if (!url.startsWith('/api/') || url === '/api/login' || url === '/api/health' || url.startsWith('/api/display/')) return;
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
  app.post('/api/rounds', async (req) => E.openRound(db, actor, b(req).level, b(req).format));
  app.post('/api/rounds/:id/format', async (req) => E.setRoundFormat(db, actor, id(req), b(req).format));
  app.post('/api/rounds/:id/complete', async (req) => E.completeRound(db, actor, id(req)));
  app.post('/api/claims', async (req) => E.addManualClaim(db, actor, { roundId: Number(b(req).roundId), division: b(req).division, buyer: b(req).buyer, payment: b(req).payment, amount: b(req).amount, note: b(req).note }));
  app.post('/api/claims/:id/remove', async (req) => E.removeClaim(db, actor, id(req), b(req).reason ?? 'removed by operator'));
  app.post('/api/claims/:id/move', async (req) => E.moveClaim(db, actor, id(req), b(req).division));
  app.post('/api/claims/:id/payment', async (req) => E.setPayment(db, actor, id(req), b(req).payment, b(req).amount));
  app.post('/api/claims/:id/stock', async (req) => E.setStockDone(db, actor, id(req), !!b(req).done));
  app.post('/api/claims/:id/clear-flag', async (req) => E.clearFlag(db, actor, id(req)));
  app.post('/api/plucks', async (req) => E.reserveSpot(db, actor, { sourceRoundId: Number(b(req).sourceRoundId), targetRoundId: Number(b(req).targetRoundId), division: b(req).division }));
  app.post('/api/cards', async (req) => E.setCard(db, actor, { roundId: Number(b(req).roundId), cardNo: Number(b(req).cardNo), division: b(req).division, credit: b(req).credit }));
  app.post('/api/cards/:id/destinations', async (req) => E.setCardDestinations(db, actor, id(req), (b(req).claimIds ?? []).map(Number)));
  app.post('/api/clear-all', async (req) => {
    if (b(req).confirm !== 'CLEAR') throw new UserError('Type CLEAR to confirm.');
    return E.clearAll(db, actor);
  });
  app.post('/api/alerts/:id/resolve', async (req) => E.resolveAlert(db, actor, id(req)));
  app.post('/api/orders/place', async (req) => E.placeUnplacedLine(db, actor, { orderId: String(b(req).orderId), lineId: String(b(req).lineId), roundId: Number(b(req).roundId), division: b(req).division }));
  app.post('/api/credit', async (req) => E.adjustCredit(db, actor, b(req)));
  app.get('/api/credit/history', async (req) => E.creditHistory(db, String((req.query as any).buyer ?? '')));
  app.post('/api/tiktok/mode', async (req) => {
    const mode = b(req).mode;
    if (mode === 'live' && !deps.clients.live) throw new UserError('TikTok settings are not on the server yet. Follow the setup steps first.');
    return E.setTikTokMode(db, actor, mode);
  });
  app.post('/api/tiktok/auto-pull', async (req) => E.setAutoPull(db, actor, !!b(req).on));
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
  app.post('/api/tiktok/watch-since', async (req) => E.setWatchSince(db, actor, b(req).time));

  /** Read-only check that every SKU in the catalog exists in TikTok with the expected division. */
  app.post('/api/tiktok/check', async (req) => {
    const which = b(req).target === 'live' ? deps.clients.live : deps.clients.rehearsal;
    if (!which) throw new UserError('TikTok settings are not on the server yet.');
    const results: { listing: string; ok: boolean; problems: string[] }[] = [];
    for (const l of LISTINGS) {
      const problems: string[] = [];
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
