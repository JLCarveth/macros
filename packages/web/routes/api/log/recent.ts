import { Handlers } from "$fresh/server.ts";
import { getAuthPayload } from "../../../utils/auth.ts";
import { getRecentLoggedFoods } from "../../../utils/db.ts";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export const handler: Handlers = {
  // GET /api/log/recent - Recently logged foods for one-tap re-logging
  async GET(req) {
    const auth = await getAuthPayload(req);
    if (auth instanceof Response) return auth;

    try {
      return json(await getRecentLoggedFoods(auth.userId, 8));
    } catch (error) {
      console.error("Recent foods error:", error);
      return json({ error: "Failed to load recent foods" }, 500);
    }
  },
};
