-- Migration: 016_add_pro_trial
-- Description: 7-day no-card Pro trial ("reverse trial"). New signups get
--              pro_trial_ends_at = signup + 7 days and full Pro features until
--              then, then drop to the free tier unless they subscribe.
--              trial_reminder_sent_at makes the "trial ends soon" email
--              send at most once.

ALTER TABLE users ADD COLUMN IF NOT EXISTS pro_trial_ends_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_reminder_sent_at TIMESTAMP WITH TIME ZONE;

-- Optional: give existing free users a trial too (a re-activation nudge).
-- Not run by default — uncomment if you want it.
-- UPDATE users SET pro_trial_ends_at = NOW() + INTERVAL '7 days'
--   WHERE plan = 'free' AND pro_trial_ends_at IS NULL
--     AND email <> 'system@nutrition-llama.com';
