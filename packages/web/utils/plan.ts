/**
 * Plan gating helpers — the single source of truth for "is this user Pro?"
 * and the free-tier allowances every gated surface checks.
 *
 * users.plan is kept truthful by the Stripe webhook (Phase 1), which flips it
 * to 'pro' for active/trialing subscriptions and back to 'free' on cancel /
 * payment failure. isPro() reads that denormalized flag so gating is a cheap,
 * synchronous check.
 */

import type { AiAction, User } from "@nutrition-llama/shared";
import {
  countAiUsageLifetime,
  countAiUsageSince,
  countAiUsageTotal,
} from "./db.ts";

import {
  FREE_LABEL_SCAN_LIMIT,
  PRO_DAILY_AI_LIMIT,
  TRIAL_AI_LIMIT,
  UPGRADE_URL,
} from "./plan_limits.ts";

export * from "./plan_limits.ts";

// deno-lint-ignore no-explicit-any
type PlanUser = Pick<User, "plan"> | { plan?: string | null } | any;

/**
 * Paying subscriber. The webhook writes 'pro' for active/trialing subs and
 * 'free' otherwise, so a plan-string comparison is authoritative. Use this
 * for billing UI (manage vs. buy); use isPro() for feature gating.
 */
export function isPaidPro(user: PlanUser | null | undefined): boolean {
  return user?.plan === "pro";
}

/** Whole days left in the no-card Pro trial (0 if none or expired). */
export function trialDaysLeft(
  user: PlanUser | null | undefined,
  now: Date = new Date(),
): number {
  const ends = user?.proTrialEndsAt ? new Date(user.proTrialEndsAt) : null;
  if (!ends || ends <= now) return 0;
  return Math.ceil((ends.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));
}

/** On the no-card trial (and not already paying). */
export function isOnTrial(
  user: PlanUser | null | undefined,
  now: Date = new Date(),
): boolean {
  return !isPaidPro(user) && trialDaysLeft(user, now) > 0;
}

/** Central feature gate: paying subscribers and active trials get Pro. */
export function isPro(
  user: PlanUser | null | undefined,
  now: Date = new Date(),
): boolean {
  return isPaidPro(user) || isOnTrial(user, now);
}

export interface AiGateResult {
  /** Whether the action is allowed to proceed. */
  allowed: boolean;
  /** Machine-readable reason when blocked. */
  reason?: "trial_exhausted" | "trial_cap" | "daily_limit";
  /** User-facing message when blocked. */
  message?: string;
}

/**
 * Decide whether a user may perform an AI action right now.
 *
 * - Trial users: allowed up to TRIAL_AI_LIMIT actions in total.
 * - Paid Pro: unlimited, apart from a rolling 24-hour runaway guard
 *   (PRO_DAILY_AI_LIMIT) that no normal user reaches.
 * - Free users: allowed only for `label_scan`, and only up to the lifetime
 *   trial allowance. Meal scan / coach are Pro-only.
 */
export async function checkAiAllowance(
  user: PlanUser,
  action: AiAction,
): Promise<AiGateResult> {
  if (isOnTrial(user)) {
    const used = await countAiUsageTotal(user.id);
    if (used >= TRIAL_AI_LIMIT) {
      return {
        allowed: false,
        reason: "trial_cap",
        message: `You've used all ${TRIAL_AI_LIMIT} AI actions included in ` +
          `your free trial. Subscribe to Macroscope Pro to keep going.`,
      };
    }
    return { allowed: true };
  }

  if (isPaidPro(user)) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const used = await countAiUsageSince(user.id, since);
    if (used >= PRO_DAILY_AI_LIMIT) {
      return {
        allowed: false,
        reason: "daily_limit",
        message:
          `That's ${PRO_DAILY_AI_LIMIT} AI requests in the last 24 hours, ` +
          `which is more than we expect from anyone. Please try again in a ` +
          `few hours.`,
      };
    }
    return { allowed: true };
  }

  // Free tier: only the label-scan trial is available.
  if (action === "label_scan") {
    const used = await countAiUsageLifetime(user.id, "label_scan");
    if (used >= FREE_LABEL_SCAN_LIMIT) {
      return {
        allowed: false,
        reason: "trial_exhausted",
        message: `You've used all ${FREE_LABEL_SCAN_LIMIT} free label scans. ` +
          `Upgrade to Macroscope Pro for more.`,
      };
    }
    return { allowed: true };
  }

  // meal_scan / coach are Pro-only for free users.
  return {
    allowed: false,
    reason: "trial_exhausted",
    message: "This is a Macroscope Pro feature. Upgrade to unlock it.",
  };
}

/** Standard 402 JSON body for a blocked premium API call. */
export function paywallResponse(
  message: string,
  status = 402,
  reason?: AiGateResult["reason"],
): Response {
  return new Response(
    JSON.stringify({ error: message, upgradeUrl: UPGRADE_URL, reason }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

/**
 * Response for a blocked AI action. Upgrade-able blocks (free or trial limits)
 * are 402 so the islands show the upgrade card. A paid Pro user who hits the
 * runaway guard gets 429: upgrading can't help them, so no upgrade card.
 */
export function aiBlockedResponse(result: AiGateResult): Response {
  if (result.reason === "daily_limit") {
    return new Response(
      JSON.stringify({ error: result.message, reason: result.reason }),
      {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Retry-After": String(60 * 60),
        },
      },
    );
  }
  return paywallResponse(
    result.message ?? "Upgrade to continue.",
    402,
    result.reason,
  );
}
