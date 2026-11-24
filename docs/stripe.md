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

Open the subscription retry settings page at
<https://dashboard.stripe.com/revenue_recovery/retries> (open it while in the
mode you're configuring), or search the dashboard for **"retries"**.

The page has these sections. Set them as follows:

- **Card payments:** leave the default retry policy (Stripe's automatic
  retries, on by default). Click **Manage** only if you want to check it.
- **Local payment methods:** leave as is (no retries enabled). We only take
  cards.
- **Subscription status**
  - *When the first payment attempt for a renewal fails:* **leave the
    subscription past-due**. Users keep Pro while `past_due`, so this is the
    grace period while Stripe retries.
  - *If all retries for a payment fail:* **cancel the subscription**. This
    sends `customer.subscription.deleted` and the webhook drops the user to
    Free. Never choose "leave past-due" here, or a non-paying user keeps Pro
    forever.
- **Invoice status:** the default (leave the invoice past-due) is fine.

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

**Don't create a destination in the dashboard for dev.** The dashboard wizard
asks for a public endpoint URL, and Stripe's servers can't reach `localhost`.
Use the Stripe CLI instead. It connects to your sandbox / test mode and
forwards events to your local server. Nothing needs to be configured in the
dashboard.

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

Make sure the dashboard is in **live mode** (the test-mode toggle is off).
Then open Developers → **Webhooks** (Stripe Workbench) and click **Add
destination** (older UI: *Create an event destination*). The wizard has
these steps:

**Step 1: Select events**

| Field | Choose | Why |
|---|---|---|
| Events from | **Your account** | "Connected accounts" is for Stripe Connect platforms. We aren't one. |
| API version | **The account's default version** (pre-selected; it's the one shown under Developers → *API version*) | We don't pin a version in code (`utils/stripe.ts` sends no `Stripe-Version`), so API calls use the account default. Keep the webhook on the same version so payloads match what the API returns. The handler already copes with both the old and new invoice shapes. |
| Payload style | **Snapshot** | The handler reads `event.data.object`. "Thin" events send only IDs and use a different, v2-only event format that the code doesn't parse. |
| Events | Search for and tick each of the 8 events listed above | Don't pick "all events": every extra event costs a request and adds log noise. |

Click **Continue**.

**Step 2: Choose destination type**

Pick **Webhook endpoint**. The other options (Amazon EventBridge, Azure Event
Grid) aren't used here. Click **Continue**.

**Step 3: Configure your destination**

| Field | Value |
|---|---|
| Destination name | anything, e.g. `macroscope-prod` |
| Endpoint URL | `https://macros.jlcarveth.dev/api/billing/webhook` |
| Description | optional |

Click **Create destination**.

**After creating it**

On the destination's page, click **Reveal** next to *Signing secret*. Copy
the `whsec_...` value into `/opt/macros/.env` as `STRIPE_WEBHOOK_SECRET`, then
restart the web service. Each destination has its own secret, and it isn't the
same as the CLI secret you use in dev.

The destination page lists every delivery with its HTTP response. After the
first real payment, check it for 200s. A 400 there usually means the signing
secret is wrong or the server clock is off.

To change events later, open the destination and use **⋯** → **Edit
destination**. The URL and secret stay the same.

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
