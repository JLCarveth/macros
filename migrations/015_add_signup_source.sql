-- Migration: 015_add_signup_source
-- Description: First-touch acquisition channel on each user (utm_source / ref
--              param or external referrer host, plus utm_campaign) so a paying
--              subscriber can be traced back to the post or creator that
--              brought them in.

ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_source VARCHAR(100);
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_campaign VARCHAR(100);
