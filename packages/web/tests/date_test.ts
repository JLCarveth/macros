/**
 * The user's "today" must follow their timezone, not UTC.
 *
 * Run: cd packages/web && deno test --allow-env
 */

import { assertEquals } from "$std/assert/mod.ts";
import {
  addDays,
  getRequestTimeZone,
  isoDateInTimeZone,
} from "../utils/date.ts";

const req = (cookie?: string) =>
  new Request("http://x/", { headers: cookie ? { cookie } : {} });

Deno.test("isoDateInTimeZone: Toronto evening is still today", () => {
  // 2026-11-24 20:30 EST == 2026-11-25 01:30 UTC
  const instant = new Date("2026-11-25T01:30:00Z");
  assertEquals(isoDateInTimeZone(instant, "America/Toronto"), "2026-11-24");
  assertEquals(isoDateInTimeZone(instant, "UTC"), "2026-11-25");
});

Deno.test("getRequestTimeZone: reads the tz cookie", () => {
  assertEquals(
    getRequestTimeZone(req("a=1; tz=America%2FVancouver; b=2")),
    "America/Vancouver",
  );
});

Deno.test("getRequestTimeZone: falls back to UTC", () => {
  assertEquals(getRequestTimeZone(req()), "UTC");
  assertEquals(getRequestTimeZone(req("tz=Not%2FAZone")), "UTC");
});

Deno.test("addDays: crosses month and year boundaries", () => {
  assertEquals(addDays("2026-11-30", 1), "2026-12-01");
  assertEquals(addDays("2027-01-01", -1), "2026-12-31");
  assertEquals(addDays("2026-03-08", 1), "2026-03-09"); // DST start
});
