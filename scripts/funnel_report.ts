/**
 * Signup → activation → paywall → paid funnel, straight from the database
 * (the source of truth — doesn't depend on Plausible). Read-only.
 *
 *   deno run --allow-net --allow-env --allow-read scripts/funnel_report.ts [days=56]
 *
 * Prints a weekly-cohort table and a by-source table. Note recent cohorts
 * haven't had 7 days to hit "active 3/7" yet.
 */

import { type FunnelUserRow, getFunnelUsers } from "../packages/web/utils/db.ts";
import { FREE_LABEL_SCAN_LIMIT } from "../packages/web/utils/plan_limits.ts";

const days = Number(Deno.args[0]) || 56;

const STEPS: [string, keyof FunnelUserRow][] = [
  ["logged<24h", "logged24h"],
  ["used AI", "usedAi"],
  ["active 3/7d", "active3of7"],
  ["scan limit", "hitScanLimit"],
  ["subscribed", "everSubscribed"],
  ["paying now", "paying"],
];

/** Monday of the ISO week, as YYYY-MM-DD (UTC). */
function weekOf(d: Date): string {
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().split("T")[0];
}

function cell(count: number, total: number): string {
  if (total === 0) return "-";
  return `${count} (${Math.round((count / total) * 100)}%)`;
}

function printTable(title: string, groups: Map<string, FunnelUserRow[]>): void {
  const header = ["", "signups", ...STEPS.map(([label]) => label)];
  const body = [...groups.entries()].map(([key, users]) => [
    key,
    String(users.length),
    ...STEPS.map(([, field]) =>
      cell(users.filter((u) => u[field]).length, users.length)
    ),
  ]);
  const widths = header.map((h, i) =>
    Math.max(h.length, ...body.map((r) => r[i].length))
  );
  const line = (cols: string[]) =>
    cols.map((c, i) => c.padEnd(widths[i])).join("  ");

  console.log(`\n${title}`);
  console.log(line(header));
  console.log(widths.map((w) => "-".repeat(w)).join("  "));
  body.forEach((r) => console.log(line(r)));
}

function groupBy(
  users: FunnelUserRow[],
  key: (u: FunnelUserRow) => string,
): Map<string, FunnelUserRow[]> {
  const groups = new Map<string, FunnelUserRow[]>();
  for (const u of users) {
    const k = key(u);
    groups.set(k, [...(groups.get(k) ?? []), u]);
  }
  return groups;
}

const users = await getFunnelUsers(days, FREE_LABEL_SCAN_LIMIT);
console.log(`Funnel for ${users.length} signup(s) in the last ${days} days.`);

if (users.length > 0) {
  printTable("By signup week", groupBy(users, (u) => weekOf(u.createdAt)));
  const bySource = groupBy(
    users,
    (u) => (u.campaign ? `${u.source} / ${u.campaign}` : u.source),
  );
  printTable(
    "By source",
    new Map([...bySource.entries()].sort((a, b) => b[1].length - a[1].length)),
  );
  printTable("All", new Map([["total", users]]));
}

// postgres.js keeps the process alive via its pool; exit explicitly.
Deno.exit(0);
