import { Handlers } from "$fresh/server.ts";
import { getAuthPayload } from "../../../utils/auth.ts";
import { copyFoodLogDay } from "../../../utils/db.ts";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export const handler: Handlers = {
  // POST /api/log/copy { fromDate, toDate } - Copy a day's entries to another day
  async POST(req) {
    const auth = await getAuthPayload(req);
    if (auth instanceof Response) return auth;

    const body = await req.json().catch(() => ({}));
    const { fromDate, toDate } = body;
    if (!DATE_RE.test(String(fromDate)) || !DATE_RE.test(String(toDate))) {
      return json({ error: "fromDate and toDate must be YYYY-MM-DD" }, 400);
    }
    if (fromDate === toDate) {
      return json({ error: "Choose a different day to copy from" }, 400);
    }

    try {
      const copied = await copyFoodLogDay(auth.userId, fromDate, toDate);
      return json({ copied });
    } catch (error) {
      console.error("Copy day error:", error);
      return json({ error: "Failed to copy entries" }, 500);
    }
  },
};
