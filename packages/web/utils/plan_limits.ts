/**
 * Plan allowances. Dependency-free so islands can import them too
 * (utils/plan.ts pulls in the database).
 */

// ---- Free-tier allowances -------------------------------------------------

/** Lifetime free label scans — a trial of the AI before asking for money. */
export const FREE_LABEL_SCAN_LIMIT = 10;
/** Days of trends/history a free user can see. */
export const FREE_TRENDS_DAYS = 14;
/** Recipes a free user can save. */
export const FREE_RECIPE_LIMIT = 3;
/** Goal presets a free user can save. */
export const FREE_GOAL_LIMIT = 1;

// ---- Pro fair-use cap -----------------------------------------------------

/** Monthly AI-action cap for Pro users (cost backstop, not a hard error). */
export const PRO_MONTHLY_AI_LIMIT = 100;

// ---- No-card Pro trial ---------------------------------------------------

/** Every new signup gets full Pro for this many days, no card required. */
export const TRIAL_DAYS = 7;
/** AI actions allowed during the trial (abuse backstop for throwaway accounts). */
export const TRIAL_AI_LIMIT = 40;

/** Where paywalled responses point the user to upgrade. */
export const UPGRADE_URL = "/account";
