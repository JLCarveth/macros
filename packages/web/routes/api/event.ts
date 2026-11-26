import { Handlers } from "$fresh/server.ts";

export const handler: Handlers = {
  async POST(req, ctx) {
    const plausibleUrl = Deno.env.get("PLAUSIBLE_URL");
    if (!plausibleUrl) {
      return new Response("Not Found", { status: 404 });
    }

    try {
      const body = await req.text();
      // Behind nginx remoteAddr is always 127.0.0.1, which makes Plausible
      // count every visitor as one. Use the client IP nginx forwards.
      const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]
        ?.trim();
      const clientIp = forwarded || req.headers.get("x-real-ip") ||
        (ctx.remoteAddr as Deno.NetAddr)?.hostname || "127.0.0.1";

      const resp = await fetch(`${plausibleUrl}/api/event`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": req.headers.get("User-Agent") || "",
          "X-Forwarded-For": clientIp,
        },
        body,
      });

      return new Response(resp.body, { status: resp.status });
    } catch {
      return new Response("Failed to forward event", { status: 502 });
    }
  },
};
