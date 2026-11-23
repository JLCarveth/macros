# Stripe setup (MacroScope Pro)

Billing has three pieces in Stripe: **prices** (what we sell), **Checkout /
Customer Portal** (where the user pays and manages billing), and a **webhook**
(how Stripe tells us they paid). The webhook is the only thing that sets
`users.plan` to `pro`. Without it, a customer pays and stays on Free.

## Test vs live: two separate worlds

Test mode (or a Stripe Sandbox) and live mode share **nothing**. Do every step
below once per environment:

| Thing | Dev (test mode) | Prod (live mode) |
|---|---|---|
| API key | `sk_test_...` | `sk_live_...` |
| Price IDs | test prices | live prices (different IDs) |
| Webhook | Stripe CLI forwards to localhost | Dashboard endpoint at the public URL |
| Webhook secret | printed by `stripe listen` | shown on the dashboard endpoint |
| Customer portal settings | configure in test mode | configure again in live mode |
| Coupons / promo codes | test | live |

Never put live keys in a dev `.env`, and don't mix test and live values in one
`.env`. Every request fails if you do.

## 1. Products and prices (both modes)

Product catalog → **Add product** "MacroScope Pro" with two recurring prices:

- $3.99 / month → `STRIPE_PRICE_MONTHLY`
- $24 / year → `STRIPE_PRICE_ANNUAL`

## 2. Customer portal (both modes)

Settings → Billing → **Customer portal**. Enable *update payment method*,
*view invoices* and *cancel subscription*, then **Save**. Portal sessions fail
until this has been saved at least once in that mode.

## 3. Failed payments (both modes)

Settings → Billing → **Subscriptions and emails** → manage failed payments:
turn on Smart Retries, and choose **cancel the subscription** (or *mark as
unpaid*) once all retries fail. Users keep Pro while `past_due`, so this
setting decides how long a non-paying user keeps access.

## 4. Webhook events

The endpoint must receive these events (see `routes/api/billing/webhook.ts`):

```
checkout.session.completed
customer.subscription.created
customer.subscription.updated
customer.subscription.deleted
customer.subscription.paused
customer.subscription.resumed
invoice.paid
invoice.payment_failed
```

### Dev: Stripe CLI

There's no public URL in dev, so the CLI forwards events to localhost:

```bash
stripe login
stripe listen --forward-to localhost:8000/api/billing/webhook \
  --events checkout.session.completed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,customer.subscription.paused,customer.subscription.resumed,invoice.paid,invoice.payment_failed
```

`stripe listen` prints `Your webhook signing secret is whsec_...`. Put that in
your local `.env` as `STRIPE_WEBHOOK_SECRET` and restart the web server. The
secret stays the same across runs on the same machine. `listen` must be
running whenever you test checkout, or the plan never flips.

Test through the real app flow, not `stripe trigger`. Triggered events create
fixture customers with no `user_id`, so the webhook logs "could not resolve
user" and does nothing.

Test cards (any future expiry and any CVC):

- `4242 4242 4242 4242`: succeeds
- `4000 0000 0000 0341`: attaches fine, then declines on renewal (use it to test `past_due`)
- `4000 0025 0000 3155`: requires 3D Secure

### Prod: dashboard endpoint

Developers → **Webhooks** → **Add endpoint**:

- URL: `https://macros.jlcarveth.dev/api/billing/webhook`
- Events: the list above (not "all events")

Copy the endpoint's **Signing secret** into `/opt/macros/.env` as
`STRIPE_WEBHOOK_SECRET`, then restart the web service. The endpoint page shows
every delivery and its response. Check it after the first real payment.

The server clock must be NTP-synced. Signatures older than 5 minutes are
rejected as replays.

## 5. Environment variables

```bash
STRIPE_SECRET_KEY=sk_test_...        # sk_live_... in prod
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_PRICE_MONTHLY=price_...
STRIPE_PRICE_ANNUAL=price_...
# STRIPE_TAX_ENABLED=true            # only once GST/HST-registered
APP_URL=https://macros.jlcarveth.dev # Checkout/portal return URLs
```

## 6. Founder promo code (optional)

Product catalog → **Coupons** → create one (e.g. a lifetime discount or "first
year at $X"), then add a promotion code such as `FOUNDER`. Checkout shows an
"Add promotion code" field.

## Checklist before taking real money

- [ ] Live prices, portal, failed-payment settings and webhook endpoint created
- [ ] Live env vars set on the server, service restarted
- [ ] One real subscription bought with your own card: plan flips to Pro and the
      webhook shows 200s in the dashboard
- [ ] Clicking "Go Pro" again opens the portal, not a second checkout
- [ ] Cancel in the portal → Pro until period end → Free
- [ ] Refund yourself
