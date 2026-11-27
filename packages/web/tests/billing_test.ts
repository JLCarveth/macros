/**
 * Minimal integration tests for the highest-risk money paths:
 * the Pro gate and Stripe webhook signature verification.
 *
 * Run: cd packages/web && deno test --allow-env
 */

import { assert, assertEquals, assertRejects } from "$std/assert/mod.ts";
import { encodeHex } from "$std/encoding/hex.ts";
import {
  aiBlockedResponse,
  isOnTrial,
  isPaidPro,
  isPro,
  trialDaysLeft,
} from "../utils/plan.ts";
import {
  cancelSubscription,
  constructWebhookEvent,
  createCheckoutSession,
  isLiveSubscriptionStatus,
  listCustomerSubscriptions,
  subscriptionPeriodEnd,
  subscriptionWillCancel,
} from "../utils/stripe.ts";

// deno-lint-ignore no-explicit-any
const user = (plan: string): any => ({ id: "u1", plan });

Deno.test("isPro: true only for the pro plan", () => {
  assert(isPro(user("pro")));
  assertEquals(isPro(user("free")), false);
  assertEquals(isPro(null), false);
  assertEquals(isPro(undefined), false);
  assertEquals(isPro({}), false);
});

const WEBHOOK_SECRET = "whsec_test_secret";

async function sign(
  payload: string,
  timestamp: number,
  secret = WEBHOOK_SECRET,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${payload}`),
  );
  return encodeHex(new Uint8Array(sig));
}

Deno.test("constructWebhookEvent: accepts a valid signature", async () => {
  Deno.env.set("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);
  const payload = JSON.stringify({
    id: "evt_1",
    type: "customer.subscription.updated",
    data: { object: {} },
  });
  const t = Math.floor(Date.now() / 1000);
  const header = `t=${t},v1=${await sign(payload, t)}`;

  const event = await constructWebhookEvent(payload, header);
  assertEquals(event.id, "evt_1");
  assertEquals(event.type, "customer.subscription.updated");
});

Deno.test("constructWebhookEvent: rejects a forged signature", async () => {
  Deno.env.set("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);
  const payload = JSON.stringify({
    id: "evt_2",
    type: "x",
    data: { object: {} },
  });
  const t = Math.floor(Date.now() / 1000);
  const header = `t=${t},v1=deadbeef`;

  await assertRejects(
    () => constructWebhookEvent(payload, header),
    Error,
    "signature",
  );
});

Deno.test("constructWebhookEvent: rejects a stale timestamp (replay)", async () => {
  Deno.env.set("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);
  const payload = JSON.stringify({
    id: "evt_3",
    type: "x",
    data: { object: {} },
  });
  const t = Math.floor(Date.now() / 1000) - 10_000; // well outside tolerance
  const header = `t=${t},v1=${await sign(payload, t)}`;

  await assertRejects(
    () => constructWebhookEvent(payload, header),
    Error,
    "tolerance",
  );
});

Deno.test("constructWebhookEvent: rejects a missing signature header", async () => {
  Deno.env.set("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);
  await assertRejects(
    () => constructWebhookEvent("{}", null),
    Error,
    "Missing",
  );
});

// ---- Stripe client helpers (fetch stubbed; no network) ----------------------

interface CapturedRequest {
  url: string;
  method: string;
  body: string | null;
}

/** Replace fetch for one call, returning what was requested. */
async function captureStripeCall(
  run: () => Promise<unknown>,
  responseBody: unknown = {},
): Promise<CapturedRequest> {
  Deno.env.set("STRIPE_SECRET_KEY", "sk_test_dummy");
  const original = globalThis.fetch;
  let captured: CapturedRequest | null = null;
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    captured = {
      url: String(input),
      method: init?.method ?? "GET",
      body: (init?.body as string | undefined) ?? null,
    };
    return Promise.resolve(
      new Response(JSON.stringify(responseBody), { status: 200 }),
    );
  };
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
  return captured!;
}

Deno.test("subscriptionPeriodEnd: reads legacy top-level field", () => {
  assertEquals(
    subscriptionPeriodEnd({ current_period_end: 1700000000 })?.getTime(),
    1700000000 * 1000,
  );
});

Deno.test("subscriptionPeriodEnd: falls back to the item field (newer API)", () => {
  const sub = { items: { data: [{ current_period_end: 1800000000 }] } };
  assertEquals(subscriptionPeriodEnd(sub)?.getTime(), 1800000000 * 1000);
  assertEquals(subscriptionPeriodEnd({}), null);
});

Deno.test("subscriptionWillCancel: legacy cancel_at_period_end", () => {
  assert(
    subscriptionWillCancel({ cancel_at_period_end: true, cancel_at: null }),
  );
});

Deno.test("subscriptionWillCancel: flexible billing sets cancel_at only", () => {
  assert(
    subscriptionWillCancel({
      cancel_at_period_end: false,
      cancel_at: 1827069692,
    }),
  );
  assert(
    !subscriptionWillCancel({ cancel_at_period_end: false, cancel_at: null }),
  );
});

Deno.test("isLiveSubscriptionStatus: blocks re-checkout for unpaid subs", () => {
  for (const s of ["active", "trialing", "past_due", "unpaid", "incomplete"]) {
    assert(isLiveSubscriptionStatus(s), s);
  }
  for (const s of ["canceled", "incomplete_expired"]) {
    assertEquals(isLiveSubscriptionStatus(s), false, s);
  }
});

Deno.test("listCustomerSubscriptions: GET with params in the query string", async () => {
  const req = await captureStripeCall(
    () => listCustomerSubscriptions("cus_123"),
    { data: [] },
  );
  assertEquals(req.method, "GET");
  assertEquals(req.body, null);
  const url = new URL(req.url);
  assertEquals(url.pathname, "/v1/subscriptions");
  assertEquals(url.searchParams.get("customer"), "cus_123");
  assertEquals(url.searchParams.get("status"), "all");
});

Deno.test("cancelSubscription: sends DELETE to the subscription", async () => {
  const req = await captureStripeCall(() => cancelSubscription("sub_abc"));
  assertEquals(req.method, "DELETE");
  assertEquals(new URL(req.url).pathname, "/v1/subscriptions/sub_abc");
});

Deno.test("createCheckoutSession: allows promotion codes", async () => {
  const req = await captureStripeCall(
    () =>
      createCheckoutSession({
        customerId: "cus_1",
        priceId: "price_1",
        userId: "u1",
      }),
    { url: "https://checkout.stripe.com/x" },
  );
  assertEquals(req.method, "POST");
  const form = new URLSearchParams(req.body ?? "");
  assertEquals(form.get("allow_promotion_codes"), "true");
  assertEquals(form.get("customer"), "cus_1");
});

// ---- No-card Pro trial ----------------------------------------------------

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-11-27T12:00:00Z");
const trialUser = (plan: string, endsInMs: number | null) => ({
  plan,
  proTrialEndsAt: endsInMs === null ? null : new Date(NOW.getTime() + endsInMs),
});

Deno.test("trial: active trial unlocks Pro features but isn't paid", () => {
  const u = trialUser("free", 3 * DAY);
  assert(isPro(u, NOW));
  assert(isOnTrial(u, NOW));
  assertEquals(isPaidPro(u), false);
  assertEquals(trialDaysLeft(u, NOW), 3);
});

Deno.test("trial: partial days round up", () => {
  assertEquals(trialDaysLeft(trialUser("free", 2 * 60 * 60 * 1000), NOW), 1);
});

Deno.test("trial: expired or missing trial is free", () => {
  for (const u of [trialUser("free", -1000), trialUser("free", null), { plan: "free" }]) {
    assertEquals(isPro(u, NOW), false);
    assertEquals(isOnTrial(u, NOW), false);
    assertEquals(trialDaysLeft(u, NOW), 0);
  }
});

Deno.test("trial: paying users are Pro, not on trial", () => {
  const u = trialUser("pro", 3 * DAY);
  assert(isPro(u, NOW));
  assert(isPaidPro(u));
  assertEquals(isOnTrial(u, NOW), false);
});

Deno.test("aiBlockedResponse: Pro daily limit is a 429 with no upgrade link", async () => {
  const res = aiBlockedResponse({
    allowed: false,
    reason: "daily_limit",
    message: "slow down",
  });
  assertEquals(res.status, 429);
  assert(res.headers.get("Retry-After"));
  const body = await res.json();
  assertEquals(body.error, "slow down");
  assertEquals(body.reason, "daily_limit");
  assertEquals(body.upgradeUrl, undefined);
});

Deno.test("aiBlockedResponse: free/trial limits are a 402 with upgrade link", async () => {
  for (const reason of ["trial_exhausted", "trial_cap"] as const) {
    const res = aiBlockedResponse({ allowed: false, reason, message: "pay" });
    assertEquals(res.status, 402);
    const body = await res.json();
    assertEquals(body.reason, reason);
    assertEquals(body.upgradeUrl, "/account");
  }
});
