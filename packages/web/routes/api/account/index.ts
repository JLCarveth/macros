import { Handlers } from "$fresh/server.ts";
import {
  getAuthPayload,
  verifyUserPassword,
  clearAuthCookies,
} from "../../../utils/auth.ts";
import {
  deleteUserAccount,
  getUserStripeCustomerId,
} from "../../../utils/db.ts";
import {
  cancelSubscription,
  isLiveSubscriptionStatus,
  listCustomerSubscriptions,
} from "../../../utils/stripe.ts";

export const handler: Handlers = {
  async DELETE(req) {
    const auth = await getAuthPayload(req);
    if (auth instanceof Response) return auth;

    try {
      const body = await req.json();
      const { password } = body;

      if (!password || typeof password !== "string") {
        return new Response(
          JSON.stringify({ error: "Password is required to delete your account" }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }

      const valid = await verifyUserPassword(auth.userId, password);
      if (!valid) {
        return new Response(
          JSON.stringify({ error: "Password is incorrect" }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }

      // Stop billing before the data goes: once the user row is deleted the
      // webhook can no longer map the subscription back to anyone, so a
      // surviving subscription would keep charging a deleted account. If
      // Stripe can't be reached, abort rather than delete-and-keep-billing.
      const customerId = await getUserStripeCustomerId(auth.userId);
      if (customerId) {
        try {
          const subs = await listCustomerSubscriptions(customerId);
          for (const sub of subs) {
            if (isLiveSubscriptionStatus(String(sub.status))) {
              await cancelSubscription(String(sub.id));
            }
          }
        } catch (error) {
          console.error("Account deletion: failed to cancel subscription:", error);
          return new Response(
            JSON.stringify({
              error:
                "We couldn't cancel your subscription, so your account was not deleted. Please try again or contact support.",
            }),
            { status: 502, headers: { "Content-Type": "application/json" } }
          );
        }
      }

      await deleteUserAccount(auth.userId);

      const headers = new Headers({ "Content-Type": "application/json" });
      clearAuthCookies(headers);

      return new Response(
        JSON.stringify({ message: "Account deleted" }),
        { status: 200, headers }
      );
    } catch (error) {
      console.error("Account deletion error:", error);
      return new Response(
        JSON.stringify({ error: "Something went wrong. Please try again." }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }
  },
};
