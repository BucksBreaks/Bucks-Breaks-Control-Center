import { loadConfig, tiktokConfigured } from './config.js';
import { createPool, migrate } from './db.js';
import { buildApp } from './server.js';
import { FakeTikTokShop, FAKE_CREDENTIALS } from './fake/fakeTikTok.js';
import { TikTokClient } from './tiktok/client.js';
import { OrderPoller } from './tiktok/poller.js';
import { PriceSync } from './pricing.js';
import { StockPuller } from './tiktok/puller.js';
import { OverlaySync } from './overlay.js';
import { DiscordSync } from './discord.js';
import { usePracticeSkus } from './catalog.js';
import { loadListingSkus, keepLoadingSkus, carryRetiredPrices } from './tiktok/skus.js';

async function main() {
  const config = loadConfig();
  if (process.env.NODE_ENV === 'production') {
    if (!process.env.CONSOLE_PASSCODE || !process.env.SESSION_SECRET) throw new Error('CONSOLE_PASSCODE and SESSION_SECRET must be set in production.');
  }
  const db = createPool(config.databaseUrl);
  // The database may still be starting (first deploy, restarts): retry for up to 2 minutes.
  for (let attempt = 1; ; attempt++) {
    try { await migrate(db); break; } catch (e: any) {
      if (attempt >= 24) throw e;
      console.error(`Database not ready (attempt ${attempt}): ${e.message}. Retrying in 5 s.`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }

  const self = `http://127.0.0.1:${config.port}/fake-tiktok`;
  const rehearsal = new TikTokClient(db, {
    appKey: FAKE_CREDENTIALS.appKey, appSecret: FAKE_CREDENTIALS.appSecret, shopCipher: FAKE_CREDENTIALS.shopCipher,
    apiBase: self, authBase: self, seedAccessToken: '', seedAccessExpiry: 0, seedRefreshToken: '', staticToken: FAKE_CREDENTIALS.accessToken,
  }, config.sessionSecret);
  const live = tiktokConfigured(config) ? new TikTokClient(db, config.tiktok, config.sessionSecret) : null;

  // New suppy listings only have a product ID in the catalog: read their SKU IDs from TikTok (read only).
  await carryRetiredPrices(db);
  let stopSkuLoader = () => {};
  if (live) {
    const problems = await loadListingSkus(db, live).catch((e) => [String(e?.message ?? e)]);
    if (problems.length) { console.error('Suppy SKUs not loaded yet, retrying every minute: ' + problems.join(' | ')); stopSkuLoader = keepLoadingSkus(db, live); }
  } else usePracticeSkus();
  const fake = new FakeTikTokShop();

  const poller = new OrderPoller(db, { live, rehearsal }, config.pollIntervalMs);
  const app = await buildApp({ db, config, fake, clients: { live, rehearsal }, onOrderWebhook: (orderId) => { if (orderId) poller.fetchOrders([orderId]); poller.nudge(); } });
  await app.listen({ port: config.port, host: '0.0.0.0' });
  poller.start();
  const puller = new StockPuller(db, { live, rehearsal });
  puller.start();
  const prices = new PriceSync(db, live);
  prices.start();
  const overlay = new OverlaySync(db);
  overlay.start();
  const discord = new DiscordSync(db, Number(process.env.DISCORD_INTERVAL_MS ?? 15000));
  discord.start();
  console.log(`Bucks Breaks Control Center listening on ${config.port}. TikTok live settings ${live ? 'present' : 'not set'}.`);

  const shutdown = async () => { stopSkuLoader(); poller.stop(); puller.stop(); prices.stop(); overlay.stop(); discord.stop(); await app.close(); await db.end(); process.exit(0); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((e) => { console.error('Startup failed:', e.message); process.exit(1); });
