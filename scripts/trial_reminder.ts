/**
 * "Your Pro trial ends soon" email (conversion). Sends once per user, to free
 * users whose no-card trial ends within the next 48 hours.
 *
 * Run daily on the VPS (see deploy/macros-trial-reminder.timer):
 *   deno run --allow-net --allow-env --allow-read scripts/trial_reminder.ts
 *
 * In dev (no RESEND_API_KEY) the emails are logged to the console.
 */

import {
  getTrialsEndingSoon,
  markTrialReminderSent,
} from "../packages/web/utils/db.ts";
import { sendTrialEndingEmail } from "../packages/web/utils/email.ts";
import { trialDaysLeft } from "../packages/web/utils/plan.ts";

const WINDOW_HOURS = 48;

const users = await getTrialsEndingSoon(WINDOW_HOURS);
console.log(`Trial reminder: ${users.length} trial(s) ending within ${WINDOW_HOURS}h.`);

let sent = 0;
for (const user of users) {
  try {
    const ok = await sendTrialEndingEmail(user.email, {
      displayName: user.displayName || user.email.split("@")[0],
      daysLeft: Math.max(1, trialDaysLeft(user)),
    });
    if (ok) {
      await markTrialReminderSent(user.id);
      sent++;
    }
  } catch (error) {
    console.error(`Trial reminder failed for ${user.email}:`, error);
  }
}

console.log(`Trial reminder: ${sent} email(s) sent.`);
// postgres.js keeps the process alive via its pool; exit explicitly.
Deno.exit(0);
