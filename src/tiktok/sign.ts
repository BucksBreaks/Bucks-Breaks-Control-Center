import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * TikTok Shop API request signature (same algorithm the previous, verified integration used):
 * HMAC-SHA256(secret, secret + path + sorted(key+value, excluding sign/access_token) + body + secret), hex.
 */
export function signRequest(path: string, params: Record<string, string>, body: string, secret: string): string {
  const keys = Object.keys(params).filter((k) => k !== 'sign' && k !== 'access_token').sort();
  const base = secret + path + keys.map((k) => k + params[k]).join('') + body + secret;
  return createHmac('sha256', secret).update(base, 'utf8').digest('hex');
}

export function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8'), y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * TikTok webhook signature (same check the old Cloudflare Worker made):
 * the Authorization header is HMAC-SHA256(app secret, app key + raw body), hex.
 */
export function verifyWebhook(authorization: string, rawBody: string, appKey: string, appSecret: string): boolean {
  if (!appKey || !appSecret || !/^[a-fA-F0-9]{64}$/.test(authorization)) return false;
  const want = createHmac('sha256', appSecret).update(appKey + rawBody, 'utf8').digest('hex');
  return safeEqualHex(authorization.toLowerCase(), want);
}
