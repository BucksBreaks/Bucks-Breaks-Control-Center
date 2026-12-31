import type { FastifyInstance } from 'fastify';
import { LISTINGS, SKU_MAP, DIVISIONS } from '../catalog.js';
import { signRequest, safeEqualHex } from '../tiktok/sign.js';
import { TEAMS } from '../teams.js';

/** Practice box-break team listing: 32 variants named like a real listing, with prices. */
export const FAKE_TEAM_PRODUCT = '1799000000000000001';
const FAKE_TEAM_PRICES: Record<string, number> = { KC: 120, BUF: 110, PHI: 100, DET: 95, BAL: 95, SF: 90, DAL: 85, GB: 80, CIN: 75, HOU: 70 };
export const FAKE_TEAM_SKUS = TEAMS.map((t, i) => ({
  id: String(1799000000000001000n + BigInt(i)), abbr: t.abbr,
  variant: i % 3 === 0 ? `${t.city} ${t.name}` : t.name, price: FAKE_TEAM_PRICES[t.abbr] ?? 40,
}));
/** Practice spot prices for the five suppy listings. */
export const FAKE_SUPPY_PRICES: Record<string, number> = { 'L3 1-1-0': 8, 'L3 1-1-1': 10, 'L2 1-1-0': 20, 'L2 1-1-1': 25, 'L1 MAIN': 60 };
/** Practice divisional helmet-break listing: 8 divisions, one price. */
export const FAKE_DIV_PRODUCT = '1799000000000000002';
export const FAKE_DIV_SKUS = DIVISIONS.map((d, i) => ({ id: String(1799000000000002000n + BigInt(i)), abbr: d as string, variant: `${d.toUpperCase()} DIVISION`, price: 150 }));
const FAKE_BOX_PRODUCTS = [
  { id: FAKE_TEAM_PRODUCT, title: 'Practice 10 Box Team Break', skus: FAKE_TEAM_SKUS },
  { id: FAKE_DIV_PRODUCT, title: 'Practice Divisional Helmet Break', skus: FAKE_DIV_SKUS },
];

/**
 * Fake TikTok Shop for tests and Rehearsal mode. Implements the read endpoints the app uses,
 * checks signatures like the real API, and can inject faults (errors, timeouts, delays).
 */
export const FAKE_CREDENTIALS = { appKey: 'fake-app-key', appSecret: 'fake-app-secret', shopCipher: 'FAKE_CIPHER', accessToken: 'fake-access-token' };

export interface FakeOrder {
  id: string; status: string; buyer_nickname: string; user_id: string;
  create_time: number; update_time: number; paid_time?: number;
  line_items: { id: string; sku_id: string; product_id: string; display_status: string; is_gift: boolean; sale_price?: string }[];
}

export class FakeTikTokShop {
  orders: FakeOrder[] = [];
  private seq = 1000;
  faults = { failNext: 0, failCode: 36009003, hangNext: 0, delayMs: 0 };
  calls = 0;
  detailCalls = 0;
  /** Orders Order Search doesn't return yet (TikTok's search index runs a few seconds behind). */
  hiddenFromSearch = new Set<string>();
  /** Webhook address per event type, as set with PUT /event/202309/webhooks. */
  webhooks = new Map<string, string>();
  /** Stock per SKU in the practice shop (starts at 1 = open). */
  stock = new Map<string, number>([...[...SKU_MAP.keys()].map((k) => [k, 1] as [string, number]), ...[...FAKE_TEAM_SKUS, ...FAKE_DIV_SKUS].map((t) => [t.id, 1] as [string, number])]);
  writes: { productId: string; skuId: string; quantity: number }[] = [];
  /** Suppy prices changed with prices/update, per SKU (default FAKE_SUPPY_PRICES). */
  prices = new Map<string, string>();
  /** Products in a promotion: TikTok refuses price changes on them. */
  inPromotion = new Set<string>();
  /** Listing status per product (default ACTIVATE). */
  status = new Map<string, string>();
  private clock = () => Math.floor(Date.now() / 1000);

  /** Buyer checkout. paid=false leaves it UNPAID (pay later with pay()). */
  createOrder(p: { skuId: string; buyer: string; paid?: boolean; gift?: boolean; userId?: string; lines?: number }): FakeOrder {
    const boxP = FAKE_BOX_PRODUCTS.find((bp) => bp.skus.some((t) => t.id === p.skuId));
    const team = boxP?.skus.find((t) => t.id === p.skuId);
    const sku = team ? { skuId: team.id, productId: boxP!.id } : SKU_MAP.get(p.skuId);
    if (!sku) throw new Error('Unknown SKU ' + p.skuId);
    const now = this.clock();
    const id = String(5770000000000000000n + BigInt(this.seq++));
    const status = p.paid === false ? 'UNPAID' : 'AWAITING_SHIPMENT';
    const o: FakeOrder = {
      id, status, buyer_nickname: p.buyer, user_id: p.userId ?? 'u-' + p.buyer.toLowerCase(),
      create_time: now, update_time: now, paid_time: p.paid === false ? undefined : now,
      line_items: Array.from({ length: p.lines ?? 1 }, (_, i) => ({ id: id + '-L' + i, sku_id: sku.skuId, product_id: sku.productId, display_status: status, is_gift: !!p.gift, ...(team ? { sale_price: String(team.price) } : {}) })),
    };
    this.orders.push(o);
    return o;
  }
  pay(orderId: string) { this.update(orderId, 'AWAITING_SHIPMENT', true); }
  cancel(orderId: string) { this.update(orderId, 'CANCELLED'); }
  private update(orderId: string, status: string, paid = false) {
    const o = this.orders.find((x) => x.id === orderId);
    if (!o) throw new Error('No order ' + orderId);
    o.status = status; o.update_time = this.clock();
    if (paid) o.paid_time = this.clock();
    o.line_items.forEach((l) => (l.display_status = status));
  }
  skuFor(level: string, format: string, division: string): string {
    const l = LISTINGS.find((x) => x.level === level && x.format === format);
    const d = DIVISIONS.indexOf(division as any);
    const sku = [...SKU_MAP.values()].find((s) => s.productId === l?.productId && s.division === d);
    if (!sku) throw new Error('No SKU for ' + level + ' ' + format + ' ' + division);
    return sku.skuId;
  }

  register(app: FastifyInstance, prefix = '/fake-tiktok') {
    const check = (req: any, path: string, body: string) => {
      const q = req.query as Record<string, string>;
      if (q.app_key !== FAKE_CREDENTIALS.appKey) return { code: 106001, message: 'bad app_key' };
      if (req.headers['x-tts-access-token'] !== FAKE_CREDENTIALS.accessToken) return { code: 105002, message: 'access token expired' };
      const expected = signRequest(path, { ...q }, body, FAKE_CREDENTIALS.appSecret);
      if (!safeEqualHex(expected, String(q.sign ?? ''))) return { code: 106001, message: 'invalid sign' };
      return null;
    };
    const faults = async () => {
      this.calls++;
      if (this.faults.delayMs) await new Promise((r) => setTimeout(r, this.faults.delayMs));
      if (this.faults.hangNext > 0) { this.faults.hangNext--; await new Promise((r) => setTimeout(r, 15000)); }
      if (this.faults.failNext > 0) { this.faults.failNext--; return { code: this.faults.failCode, message: 'Internal error. Please try again.' }; }
      return null;
    };
    app.get(prefix + '/order/202309/orders', async (req, reply) => {
      const bad = check(req, '/order/202309/orders', '') ?? (await faults());
      if (bad) return reply.send({ ...bad, request_id: 'fake' });
      this.detailCalls++;
      const ids = String((req.query as any).ids ?? '').split(',').filter(Boolean);
      // Like TikTok, Order Detail sees an order as soon as it exists, even while Order Search still lags.
      const orders = this.orders.filter((o) => ids.includes(o.id));
      return { code: 0, message: 'Success', request_id: 'fake', data: { orders: JSON.parse(JSON.stringify(orders)) } };
    });
    app.post(prefix + '/order/202309/orders/search', async (req, reply) => {
      const raw = JSON.stringify(req.body ?? {});
      const bad = check(req, '/order/202309/orders/search', raw) ?? (await faults());
      if (bad) return reply.send({ ...bad, request_id: 'fake' });
      const q = req.query as Record<string, string>;
      const ge = Number((req.body as any)?.update_time_ge ?? 0);
      const size = Math.min(100, Number(q.page_size ?? 50));
      const offset = Number(q.page_token ?? 0);
      const all = this.orders.filter((o) => o.update_time >= ge && !this.hiddenFromSearch.has(o.id)).sort((a, b) => a.update_time - b.update_time);
      const page = all.slice(offset, offset + size);
      return { code: 0, message: 'Success', request_id: 'fake', data: { total_count: all.length, next_page_token: offset + size < all.length ? String(offset + size) : '', orders: JSON.parse(JSON.stringify(page)) } };
    });
    app.get(prefix + '/event/202309/webhooks', async (req, reply) => {
      const bad = check(req, '/event/202309/webhooks', '') ?? (await faults());
      if (bad) return reply.send(bad);
      const webhooks = [...this.webhooks.entries()].map(([event_type, address]) => ({ event_type, address, create_time: 0, update_time: 0 }));
      return { code: 0, data: { webhooks, total_count: webhooks.length } };
    });
    app.put(prefix + '/event/202309/webhooks', async (req, reply) => {
      const bad = check(req, '/event/202309/webhooks', JSON.stringify(req.body ?? {})) ?? (await faults());
      if (bad) return reply.send(bad);
      const { address, event_type } = (req.body ?? {}) as any;
      if (!/^https?:\/\//.test(String(address ?? '')) || !event_type) return { code: 36009004, message: 'invalid address' };
      this.webhooks.set(String(event_type), String(address));
      return { code: 0, message: 'Success', data: {} };
    });
    app.post(prefix + '/product/202309/products/search', async (req, reply) => {
      const bad = check(req, '/product/202309/products/search', JSON.stringify(req.body ?? {})) ?? (await faults());
      if (bad) return reply.send(bad);
      const products = [
        ...LISTINGS.map((l) => ({ id: l.productId, title: `${l.level} ${l.format}`, status: 'ACTIVATE', skus: l.skus.map((id) => ({ id })) })),
        ...FAKE_BOX_PRODUCTS.map((bp) => ({ id: bp.id, title: bp.title, status: 'ACTIVATE', skus: bp.skus.map((t) => ({ id: t.id })) })),
      ];
      return { code: 0, data: { products, total_count: products.length, next_page_token: '' } };
    });
    app.get(prefix + '/product/202309/products/:id', async (req, reply) => {
      const path = '/product/202309/products/' + (req.params as any).id;
      const bad = check(req, path, '') ?? (await faults());
      if (bad) return reply.send(bad);
      const bp = FAKE_BOX_PRODUCTS.find((x) => x.id === (req.params as any).id);
      if (bp) {
        return { code: 0, data: { id: bp.id, title: bp.title, status: this.status.get(bp.id) ?? 'ACTIVATE', skus: bp.skus.map((t) => ({
          id: t.id, sales_attributes: [{ name: 'Team', value_name: t.variant }], price: { currency: 'USD', sale_price: String(t.price), tax_exclusive_price: String(t.price) },
          inventory: [{ warehouse_id: '7644432494744798990', quantity: this.stock.get(t.id) ?? 0 }] })) } };
      }
      const l = LISTINGS.find((x) => x.productId === (req.params as any).id);
      if (!l) return { code: 12052032, message: 'The product does not exist' };
      return { code: 0, data: { id: l.productId, title: `${l.level} ${l.format}`, status: this.status.get(l.productId) ?? 'ACTIVATE', skus: [...SKU_MAP.values()].filter((s) => s.productId === l.productId).map((s) => ({ id: s.skuId, sales_attributes: [{ value_name: DIVISIONS[s.division] }], price: { currency: 'USD', sale_price: this.prices.get(s.skuId) ?? String(FAKE_SUPPY_PRICES[`${l.level} ${l.format}`] ?? 10) }, inventory: [{ warehouse_id: '7644432494744798990', quantity: this.stock.get(s.skuId) ?? 0 }] })) } };
    });
    app.post(prefix + '/product/202309/products/:id/inventory/update', async (req, reply) => {
      const productId = (req.params as any).id;
      const path = '/product/202309/products/' + productId + '/inventory/update';
      const bad = check(req, path, JSON.stringify(req.body ?? {})) ?? (await faults());
      if (bad) return reply.send(bad);
      for (const sku of (req.body as any)?.skus ?? []) {
        const bpx = FAKE_BOX_PRODUCTS.find((x) => x.skus.some((t) => t.id === String(sku.id)));
        const e = SKU_MAP.get(String(sku.id)) ?? (bpx ? { productId: bpx.id } : undefined);
        if (!e || e.productId !== productId) return { code: 12052556, message: 'The SKU id not exist.' };
      }
      for (const sku of (req.body as any)?.skus ?? []) {
        for (const inv of sku.inventory ?? []) { this.stock.set(String(sku.id), Number(inv.quantity)); this.writes.push({ productId, skuId: String(sku.id), quantity: Number(inv.quantity) }); }
      }
      return { code: 0, message: 'Success', data: {} };
    });
    app.post(prefix + '/product/202309/products/:id/prices/update', async (req, reply) => {
      const productId = (req.params as any).id;
      const bad = check(req, '/product/202309/products/' + productId + '/prices/update', JSON.stringify(req.body ?? {})) ?? (await faults());
      if (bad) return reply.send(bad);
      const skus = (req.body as any)?.skus ?? [];
      if ((this.status.get(productId) ?? 'ACTIVATE') !== 'ACTIVATE') return { code: 12052023, message: 'The product status does not allow this' };
      if (this.inPromotion.has(productId)) return { code: 12052393, message: 'The product is in a promotion' };
      for (const s of skus) {
        if (SKU_MAP.get(String(s.id))?.productId !== productId) return { code: 12052556, message: 'The SKU id not exist.' };
        if (s.price?.currency !== 'USD' || !/^\d+(\.\d{1,2})?$/.test(s.price?.amount)) return { code: 36009004, message: 'invalid price' };
      }
      for (const s of skus) this.prices.set(String(s.id), String(s.price.amount));
      return { code: 0, message: 'Success', data: {} };
    });
    app.get(prefix + '/api/v2/token/refresh', async () => ({ code: 0, data: { access_token: FAKE_CREDENTIALS.accessToken, access_token_expire_in: this.clock() + 7 * 86400, refresh_token: 'fake-refresh', refresh_token_expire_in: this.clock() + 365 * 86400 } }));
  }
}
