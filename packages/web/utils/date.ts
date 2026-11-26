/**
 * Calendar-date helpers. Food and weight logs are keyed by the user's *local*
 * date (YYYY-MM-DD), so "today" must never come from `toISOString()` (UTC):
 * for a user in Toronto that flips to tomorrow at 7–8pm.
 *
 * The browser stores its IANA timezone in a `tz` cookie (see _app.tsx); the
 * server reads it here. Without the cookie we fall back to UTC.
 */

export const TZ_COOKIE = "tz";

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The user's IANA timezone from the `tz` cookie, or "UTC". */
export function getRequestTimeZone(req: Request): string {
  const cookie = req.headers.get("cookie") ?? "";
  const match = cookie.match(/(?:^|;\s*)tz=([^;]+)/);
  if (match) {
    const tz = decodeURIComponent(match[1]);
    if (isValidTimeZone(tz)) return tz;
  }
  return "UTC";
}

/** YYYY-MM-DD for `date` as seen in `timeZone`. */
export function isoDateInTimeZone(date: Date, timeZone: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** Today's date (YYYY-MM-DD) in the requesting user's timezone. */
export function todayForRequest(req: Request): string {
  return isoDateInTimeZone(new Date(), getRequestTimeZone(req));
}

/** Shift a YYYY-MM-DD date by whole days (timezone-independent). */
export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().split("T")[0];
}

/** Today's date (YYYY-MM-DD) in the browser's local timezone (islands only). */
export function localToday(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}
