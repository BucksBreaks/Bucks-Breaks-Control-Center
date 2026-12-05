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
