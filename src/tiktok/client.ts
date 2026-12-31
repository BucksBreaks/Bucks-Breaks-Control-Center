import type { Db } from '../db.js';
import type { Config } from '../config.js';
import { signRequest } from './sign.js';
import { encrypt, decrypt } from './crypto.js';

export class TikTokError extends Error {
  constructor(message: string, public code?: number, public retryable = true) { super(message); this.name = 'TikTokError'; }
}

export interface TikTokSettings {
  appKey: string; appSecret: string; shopCipher: string; apiBase: string; authBase: string;
  seedAccessToken: string; seedAccessExpiry: number; seedRefreshToken: string;
  /** Rehearsal only: fixed fake token, never stored. */
  staticToken?: string;
}

const AUTH_ERROR_CODES = new Set([105001, 105002, 105003, 105005, 36004004]);

/** TikTok Shop client: order search, product detail, token refresh, stock writes of 0 or 1 only, and suppy spot prices. */
export class TikTokClient {
  private refreshing: Promise<string> | null = null;
  constructor(private db: Db, private s: TikTokSettings, private sessionSecret: string, private fetchImpl: typeof fetch = fetch) {}

  /** Returns a valid access token, refreshing it when it expires within 24 hours. */
  async accessToken(): Promise<string> {
    if (this.s.staticToken) return this.s.staticToken;
    const row = (await this.db.query('select * from tiktok_tokens where id = 1')).rows[0];
    const now = Math.floor(Date.now() / 1000);
    if (!row) {
      // First start: seed from environment (copied once from the old setup).
      await this.db.query(
        `insert into tiktok_tokens (id, access_token_enc, access_expires_at, refresh_token_enc) values (1,$1,$2,$3) on conflict (id) do nothing`,
        [this.s.seedAccessToken ? encrypt(this.s.seedAccessToken, this.sessionSecret) : null, this.s.seedAccessExpiry || null,
         this.s.seedRefreshToken ? encrypt(this.s.seedRefreshToken, this.sessionSecret) : null],
      );
      return this.accessToken();
    }
    const access = row.access_token_enc ? decrypt(row.access_token_enc, this.sessionSecret) : '';
    const expires = Number(row.access_expires_at || 0);
    const needsRefresh = !access || (expires > 0 && expires - now < 24 * 3600);
    if (!needsRefresh) return access;
    if (!row.refresh_token_enc) {
      if (access) return access; // nothing to refresh with; use what we have
      throw new TikTokError('No TikTok access token or refresh token is set.', undefined, false);
    }
    this.refreshing ??= this.refresh(decrypt(row.refresh_token_enc, this.sessionSecret)).finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  private async refresh(refreshToken: string): Promise<string> {
    const u = new URL(this.s.authBase + '/api/v2/token/refresh');
    u.search = new URLSearchParams({ app_key: this.s.appKey, app_secret: this.s.appSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }).toString();
    let json: any;
    try {
      const res = await this.fetchImpl(u, { signal: AbortSignal.timeout(10000) });
      json = await res.json();
    } catch (e) {
      throw new TikTokError('Could not reach TikTok to renew the access token.');
    }
    if (json?.code !== 0 || !json?.data?.access_token) {
      await this.db.query('update tiktok_tokens set last_error = $1 where id = 1', [`refresh failed: code ${json?.code}`]);
      throw new TikTokError(`TikTok refused to renew the access token (code ${json?.code}). Re-authorize the app.`, json?.code, false);
    }
    const d = json.data;
    await this.db.query(
      `update tiktok_tokens set access_token_enc = $1, access_expires_at = $2, refresh_token_enc = $3, refresh_expires_at = $4, updated_at = now(), last_error = null where id = 1`,
      [encrypt(d.access_token, this.sessionSecret), d.access_token_expire_in ?? null,
       encrypt(d.refresh_token ?? refreshToken, this.sessionSecret), d.refresh_token_expire_in ?? null],
    );
    return d.access_token;
  }

  async request(method: 'GET' | 'POST' | 'PUT', path: string, query: Record<string, string> = {}, body?: unknown): Promise<any> {
    const token = await this.accessToken();
    const params: Record<string, string> = { app_key: this.s.appKey, timestamp: String(Math.floor(Date.now() / 1000)), shop_cipher: this.s.shopCipher, ...query };
    const bodyText = body === undefined ? '' : JSON.stringify(body);
    params.sign = signRequest(path, params, bodyText, this.s.appSecret);
    const url = this.s.apiBase + path + '?' + new URLSearchParams(params).toString();
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method, headers: { 'content-type': 'application/json', 'x-tts-access-token': token },
        body: bodyText || undefined, signal: AbortSignal.timeout(10000),
      });
    } catch (e: any) {
      throw new TikTokError(e?.name === 'TimeoutError' ? 'TikTok did not answer within 10 seconds.' : 'Could not reach TikTok.');
    }
    let json: any;
    try { json = await res.json(); } catch { throw new TikTokError(`TikTok returned an unreadable answer (HTTP ${res.status}).`); }
    if (json?.code !== 0) {
      const auth = AUTH_ERROR_CODES.has(json?.code);
      if (auth) await this.db.query('update tiktok_tokens set access_expires_at = 1 where id = 1'); // force a refresh next time
      throw new TikTokError(`TikTok error ${json?.code}: ${String(json?.message ?? '').slice(0, 120)}`, json?.code, true);
    }
    return json.data;
  }

  searchOrdersUpdatedSince(updateTimeGe: number, pageToken?: string) {
    const q: Record<string, string> = { page_size: '50', sort_field: 'update_time', sort_order: 'ASC' };
    if (pageToken) q.page_token = pageToken;
    return this.request('POST', '/order/202309/orders/search', q, { update_time_ge: updateTimeGe });
  }

  /** Order Detail: reads orders straight by ID (up to 50), without waiting for them to show up in Order Search. */
  getOrders(ids: string[]) {
    return this.request('GET', '/order/202309/orders', { ids: ids.join(',') });
  }

  /** Automatic stock pull: set the given SKUs of one product to 0. */
  zeroStock(productId: string, skuIds: string[], warehouseId: string) {
    return this.setStock(productId, skuIds.map((skuId) => ({ skuId, quantity: 0 as const })), warehouseId);
  }

  /**
   * The only stock write the app makes. Quantities are absolute (not +/-) and only ever 0 or 1:
   * 1 is written only by the operator's Restock button, for spots nobody holds.
   * INCREMENTAL means "only the warehouses listed" (docs/02), not "add to the quantity".
   */
  async setStock(productId: string, lines: { skuId: string; quantity: 0 | 1 }[], warehouseId: string) {
    for (const l of lines) if (l.quantity !== 0 && l.quantity !== 1) throw new TikTokError('Stock can only be set to 0 or 1.', undefined, false);
    return this.request('POST', `/product/202309/products/${productId}/inventory/update`, {}, {
      skus: lines.map((l) => ({ id: l.skuId, inventory: [{ warehouse_id: warehouseId, quantity: l.quantity }] })),
      sku_warehouse_stock_update_mode: 'INCREMENTAL',
    });
  }

  /**
   * Sets the same price on the given SKUs of one product (POST .../prices/update). Only from the operator's
   * Change price button. TikTok takes it only for ACTIVATE products that are not in a promotion.
   */
  async setPrice(productId: string, skuIds: string[], amount: number, currency = 'USD') {
    if (!skuIds.length || !Number.isFinite(amount) || amount <= 0) throw new TikTokError('A price must be more than $0.', undefined, false);
    return this.request('POST', `/product/202309/products/${productId}/prices/update`, {}, {
      skus: skuIds.map((id) => ({ id, price: { amount: amount.toFixed(2), currency } })),
    });
  }

  /** Where TikTok sends its webhooks (one address per event type). */
  getWebhooks() {
    return this.request('GET', '/event/202309/webhooks');
  }

  /** Point TikTok's order webhook (ORDER_STATUS_CHANGE) at this address. Replaces the previous address. */
  setOrderWebhook(address: string) {
    return this.request('PUT', '/event/202309/webhooks', {}, { address, event_type: 'ORDER_STATUS_CHANGE' });
  }

  getProduct(productId: string) {
    return this.request('GET', `/product/202309/products/${productId}`);
  }
}
