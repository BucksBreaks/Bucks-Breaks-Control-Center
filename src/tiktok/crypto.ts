import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

// Tokens are stored encrypted (AES-256-GCM) with a key derived from SESSION_SECRET.
const keyFrom = (secret: string) => createHash('sha256').update('bucks-token-key:' + secret).digest();

export function encrypt(plain: string, secret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyFrom(secret), iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}

export function decrypt(enc: string, secret: string): string {
  const [iv, tag, data] = enc.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = createDecipheriv('aes-256-gcm', keyFrom(secret), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
}
