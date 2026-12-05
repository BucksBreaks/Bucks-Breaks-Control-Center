# TikTok Shop API: Research Notes

Checked 5 Dec 2026 against the official TikTok Shop Partner Center docs (partner.tiktokshop.com/docv2). Re-check before each integration phase, because these pages change (for example, the inventory "mode" field was added in October 2026).

Labels: **[Official]** = stated in TikTok's docs. **[Observed]** = seen in Bailey's previous tests. **[Unverified]** = to confirm in the sandbox.

## 1. Webhooks (Order Status Change)

- **[Official]** TikTok POSTs to the registered HTTPS URL when an order is created or its status changes. It is configured per shop with `PUT /event/202309/webhooks` (`event_type: ORDER_STATUS_CHANGE`).
- **[Official]** Signature: the `Authorization` header holds lowercase hex `HMAC-SHA256(app_key + raw_body, app_secret)`. Verify it against the raw bytes, using a constant-time comparison. The old Worker already does this correctly.
- **[Official]** Payload: `type`, `tts_notification_id` (unique, to be stored for idempotency), `shop_id`, `timestamp`, `data { order_id, order_status, is_on_hold_order, update_time }`.
- **[Official]** "Do not rely on webhooks as the only source of truth": reconcile with scheduled API polling. Delivery can be late, retried or duplicated.
- **[Official]** TikTok recommends treating a duplicate `tts_notification_id` as idempotent and responding quickly.
- **[Third party, Hookdeck]** Respond 200 within about 3 seconds. Retries come about 4 times over about 15 hours. No ordering guarantee. *Design consequence:* store the raw event and respond at once; do the work afterwards; poll as a backstop.
- **[Official]** Subscribe to `UPCOMING_AUTHORIZATION_EXPIRATION` (sent 30 days before, then daily) and `SELLER_DEAUTHORIZATION`, so the app warns before access lapses.

## 2. Orders

- **[Official]** `GET /order/202309/orders?ids=…` takes 1–50 IDs. If any ID is invalid, the **whole request fails**. Look up one order at a time, or validate IDs first.
- **[Official]** Order `status` values: UNPAID, ON_HOLD, AWAITING_SHIPMENT, PARTIALLY_SHIPPING, AWAITING_COLLECTION, IN_TRANSIT, DELIVERED, COMPLETED, CANCELLED. `is_on_hold_order` only means the order *passed through* ON_HOLD; use `status` for the current state.
- **[Official]** `buyer_nickname` is the display nickname. TikTok says to use `user_id` to identify the buyer in code.
- **[Official]** Line items have `id`, `sku_id`, `product_id`, `display_status`, `is_gift`, cancel fields. There is **no per-line quantity field**, so one line item is one unit. **[Observed]** matches.
- **[Official]** Order Search (`POST /order/202309/orders/search`) supports pagination. **[Unverified]** the exact filters (create/update time ranges) and the maximum window. The old code failed when its window passed 7 days. The new design uses a rolling `update_time` cursor with overlap, never a fixed "activation cutoff".

## 3. Inventory

- **[Official]** `POST /product/202309/products/{id}/inventory/update` sets **absolute** quantities per SKU per warehouse (0–999,999). It is not a +/- delta.
- **[Official]** `sku_warehouse_stock_update_mode` (added Oct 2026): `INCREMENTAL` means "update only the warehouses listed". It does **not** mean "add to the quantity". This explains the "partial absolute 0/1 updates" seen in earlier tests.
- **[Official]** The product must be ACTIVATE, DRAFT, PENDING, FAILED or SELLER_DEACTIVATED status to update stock. Listings never need deactivating.
- **[Official]** Notable errors: 12052037 (update failed for SKU/warehouse, check before retrying), 36009003 (internal error, retry), 12052393 (promotion lock), 12052561 (insufficient stock).
- *Design consequence:* setting stock to 0 is safe to repeat (idempotent). Setting stock to 1 is *not* safe to repeat blindly, because a sale may have happened in between. So "open" writes happen only once per offer, after checking for orders.

## 4. Auth and tokens

- **[Official]** Access tokens last about **7 days** by default. Refresh them with `GET https://auth.tiktok-shops.com/api/v2/token/refresh`. The refresh token lasts for the authorization period the seller granted.
- *Design consequence:* a scheduled job refreshes tokens well before expiry, stores them encrypted, and shows a health warning at 3 days left.

## 5. Rate limits

- **[Official]** Limits are dynamic, per App × Shop pair. There is no fixed published number. Conservative starting points: standard write APIs 1–3 req/s, standard reads 3–10 req/s. Back off with jitter on HTTP 429 or code 36009002.
- *Design consequence:* one rate-limited queue per shop. A burst of 8 inventory writes (one product, 8 SKUs) fits in **one** request, because one call updates many SKUs of one product.

## 6. Sandbox

- **[Official]** Partner Center offers a **Development Shop (Sandbox)** whose data is isolated from production. It has test seller and buyer accounts and full order flows.
- **[Official]** A TikTok account linked to the sandbox is **permanently converted** to a test account. Never use a production account. The test account must be in the US region.
- **[Official]** Unpublished apps can only be tested with sandbox sellers. Our app is custom and published, so we must confirm whether it can authorize a sandbox shop, or whether we need a second "dev" app. **[Q-18]**

## 7. What this means for the design

1. Order intake and inventory are **separate pipelines**. Placing a buyer is a database transaction only; stock sync is a separate job that can fail and retry without blocking buyers.
2. Webhooks are a fast hint; polling is the safety net; the database is the truth.
3. Each order line is attributed to the **offer** (stock opening) for that SKU, not to a time window. Only one offer per SKU can be open at a time, because stock is never above 1. That makes attribution clear.
4. Every external call has a timeout, a retry with backoff, and a recorded result. "Unknown" outcomes are re-read before any further write.

## Sources
- Webhooks overview: https://partner.tiktokshop.com/docv2/page/tts-webhooks-overview
- Update Inventory 202309: https://partner.tiktokshop.com/docv2/page/update-inventory-202309
- Get Order Detail 202309: https://partner.tiktokshop.com/docv2/page/get-order-detail-202309
- Rate limits: https://partner.tiktokshop.com/docv2/page/rate-limits
- Test your app / Development Shop: https://partner.tiktokshop.com/docv2/page/test-your-app
- Authorization (Get / Refresh Access Token): https://partner.tiktokshop.com/docv2/page/678e3a3292b0f40314a92d75
- Third-party summary of retry and timeout behavior: https://hookdeck.com/webhooks/tiktok-shop/guide-duplicates-ordering-retries-timeouts
