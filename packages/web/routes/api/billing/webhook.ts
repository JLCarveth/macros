import { Handlers } from "$fresh/server.ts";
import {
  constructWebhookEvent,
  retrieveSubscription,
  type StripeEvent,
  subscriptionPeriodEnd,
  subscriptionWillCancel,
} from "../../../utils/stripe.ts";
import {
  getUserIdByStripeCustomerId,
  hasStripeEvent,
  recordStripeEvent,
  setUserStripeCustomerId,
  syncUserPlanFromSubscriptions,
  upsertSubscription,
} from "../../../utils/db.ts";
import type { SubscriptionStatus } from "@nutrition-llama/shared";

// Statuses that grant Pro access. past_due is included as a grace period:
// Stripe's Smart Retries often recover the payment within days, and a paying
// customer shouldn't lose access on the first declined renewal. If retries are
// exhausted Stripe moves the subscription to unpaid/canceled (per the
// dashboard's dunning settings) and the user drops to free.
const PRO_STATUSES = ["active", "trialing", "past_due"] as const;

// deno-lint-ignore no-explicit-any
async function resolveUserId(sub: any): Promise<string | null> {
  const metaUserId = sub?.metadata?.user_id;
  if (metaUserId) return metaUserId;
  if (sub?.customer) {
    return await getUserIdByStripeCustomerId(String(sub.customer));
  }
  return null;
}

/**
 * Sync one subscription from Stripe into our DB and recompute the user's plan.
 *
 * Stripe does not guarantee event ordering, so the event payload may be stale
 * (e.g. a late `created` with status=incomplete arriving after `updated`
 * active). We always re-fetch the subscription and store its current state,
 * which also makes this handler safe to run any number of times.
 */
async function syncSubscription(subscriptionId: string): Promise<void> {
  const sub = await retrieveSubscription(subscriptionId);

  const userId = await resolveUserId(sub);
  if (!userId) {
    // e.g. the account was deleted; nothing to sync.
    console.error("Webhook: could not resolve user for subscription", sub?.id);
    return;
  }

  const customerId = String(sub.customer);
  // Backfill the customer id in case checkout created it out of band.
  await setUserStripeCustomerId(userId, customerId);

  await upsertSubscription({
    userId,
    stripeCustomerId: customerId,
    stripeSubscriptionId: String(sub.id),
    status: sub.status as SubscriptionStatus,
    priceId: sub?.items?.data?.[0]?.price?.id ?? null,
    currentPeriodEnd: subscriptionPeriodEnd(sub),
    cancelAtPeriodEnd: subscriptionWillCancel(sub),
  });

  await syncUserPlanFromSubscriptions(userId, PRO_STATUSES);
}

async function handleEvent(event: StripeEvent): Promise<void> {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      const userId = session.client_reference_id;
      if (userId && session.customer) {
        await setUserStripeCustomerId(userId, String(session.customer));
      }
      // Sync now rather than waiting for subscription.* events, so the user
      // lands back on /account already showing Pro.
      if (session.subscription) {
        await syncSubscription(String(session.subscription));
      }
      break;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "customer.subscription.paused":
    case "customer.subscription.resumed": {
      await syncSubscription(String(event.data.object.id));
      break;
    }
    case "invoice.paid":
    case "invoice.payment_failed": {
      // Payment outcome changes the subscription status (active / past_due);
      // re-sync it rather than flipping the plan directly.
      const invoice = event.data.object;
      const subscriptionId = invoice.subscription ??
        invoice.parent?.subscription_details?.subscription;
      if (subscriptionId) await syncSubscription(String(subscriptionId));
      break;
    }
    default:
      // Unhandled event types are acknowledged (200) and ignored.
      break;
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export const handler: Handlers = {
  async POST(req) {
    // Signature verification needs the RAW body — read it before any parsing.
    const rawBody = await req.text();
    const signature = req.headers.get("stripe-signature");

    let event: StripeEvent;
    try {
      event = await constructWebhookEvent(rawBody, signature);
    } catch (error) {
      console.error("Webhook signature verification failed:", error);
      return json({ error: "Invalid signature" }, 400);
    }

    try {
      // Idempotency: skip events we've already processed (Stripe retries).
      if (await hasStripeEvent(event.id)) {
        return json({ received: true, duplicate: true });
      }

      await handleEvent(event);

      // Record only after successful processing — if handling throws, the
      // event stays unrecorded so Stripe's retry gets processed. Handlers are
      // idempotent (they re-fetch from Stripe), so a concurrent double
      // delivery is harmless.
      await recordStripeEvent(event.id, event.type);

      return json({ received: true });
    } catch (error) {
      console.error("Webhook processing error:", error);
      // 500 tells Stripe to retry.
      return json({ error: "Processing failed" }, 500);
    }
  },
};
