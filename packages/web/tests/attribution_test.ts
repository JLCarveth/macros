/**
 * Signup attribution: the cookie written in <head> must round-trip into a
 * clean source/campaign on the user.
 *
 * Run: cd packages/web && deno test --allow-env
 */

import { assertEquals } from "$std/assert/mod.ts";
import { ATTRIBUTION_SCRIPT, getSignupAttribution } from "../utils/attribution.ts";

const req = (cookie?: string) =>
  new Request("http://x/", { headers: cookie ? { cookie } : {} });

/** Run the inline script against a fake page; return the cookie it set. */
function runScript(url: string, referrer = "", cookie = ""): string {
  const document = { cookie, referrer };
  const location = new URL(url);
  new Function("document", "location", ATTRIBUTION_SCRIPT)(document, location);
  return document.cookie;
}

Deno.test("getSignupAttribution: parses source and campaign", () => {
  assertEquals(
    getSignupAttribution(req(`a=1; ms_src=${encodeURIComponent("Reddit|Launch-1")}`)),
    { source: "reddit", campaign: "launch-1" },
  );
});

Deno.test("getSignupAttribution: missing or junk cookie is null", () => {
  assertEquals(getSignupAttribution(req()), { source: null, campaign: null });
  assertEquals(getSignupAttribution(req("ms_src=%E0%A4%A")), {
    source: null,
    campaign: null,
  });
});

Deno.test("script: records utm_source and campaign", () => {
  const c = runScript("https://app.test/?utm_source=hn&utm_campaign=show");
  assertEquals(getSignupAttribution(req(c.split(";")[0])), {
    source: "hn",
    campaign: "show",
  });
});

Deno.test("script: falls back to external referrer host", () => {
  const c = runScript("https://app.test/", "https://www.reddit.com/r/x");
  assertEquals(getSignupAttribution(req(c.split(";")[0])).source, "reddit.com");
});

Deno.test("script: ignores direct and same-site visits, keeps first touch", () => {
  assertEquals(runScript("https://app.test/"), "");
  assertEquals(runScript("https://app.test/", "https://app.test/register"), "");
  assertEquals(
    runScript("https://app.test/?ref=gym", "", "ms_src=hn%7C"),
    "ms_src=hn%7C",
  );
});
