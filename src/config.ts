// All settings come from environment variables. Secrets are never logged.
export interface Config {
  databaseUrl: string;
  port: number;
  consolePasscode: string;
  sessionSecret: string;
  tiktok: {
    appKey: string;
    appSecret: string;
    shopCipher: string;
    apiBase: string;
    authBase: string;
    seedAccessToken: string;
    seedAccessExpiry: number;
    seedRefreshToken: string;
  };
  pollIntervalMs: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    databaseUrl: env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:5433/bucks_dev',
    port: Number(env.PORT ?? 3000),
    consolePasscode: env.CONSOLE_PASSCODE ?? 'bucks',
    sessionSecret: env.SESSION_SECRET ?? 'dev-only-session-secret-change-me',
    tiktok: {
      appKey: env.TIKTOK_APP_KEY ?? '',
      appSecret: env.TIKTOK_APP_SECRET ?? '',
      shopCipher: env.TIKTOK_SHOP_CIPHER ?? '',
      apiBase: env.TIKTOK_API_BASE ?? 'https://open-api.tiktokglobalshop.com',
      authBase: env.TIKTOK_AUTH_BASE ?? 'https://auth.tiktok-shops.com',
      seedAccessToken: env.TIKTOK_ACCESS_TOKEN ?? '',
      seedAccessExpiry: Number(env.TIKTOK_ACCESS_EXPIRY ?? 0),
      seedRefreshToken: env.TIKTOK_REFRESH_TOKEN ?? '',
    },
    pollIntervalMs: Number(env.POLL_INTERVAL_MS ?? 4000),
  };
}

export function tiktokConfigured(c: Config): boolean {
  return !!(c.tiktok.appKey && c.tiktok.appSecret && c.tiktok.shopCipher && (c.tiktok.seedRefreshToken || c.tiktok.seedAccessToken));
}
