/**
 * Database utility functions using PostgreSQL
 */

import postgres, { type TransactionSql } from "npm:postgres";
import { TRIAL_DAYS } from "./plan_limits.ts";

// postgres.js defines TransactionSql via Omit<Sql, ...>, and TypeScript's Omit
// drops call signatures, leaving the tagged-template call untyped. Re-declare
// the query signature here; transactions are callable at runtime.
interface Tx extends TransactionSql {
  <T extends readonly (object | undefined)[] = postgres.Row[]>(
    template: TemplateStringsArray,
    ...parameters: readonly postgres.ParameterOrFragment<never>[]
  ): postgres.PendingQuery<T>;
}
import type {
  User,
  UserWithPassword,
  UserGoals,
  NutritionRecord,
  NutritionRecordWithSource,
  CreateNutritionRecordInput,
  FoodLogEntry,
  FoodLogEntryWithNutrition,
  CreateFoodLogInput,
  DailySummary,
  MealType,
  WeightLogEntry,
  CreateWeightLogInput,
  CalorieTrendPoint,
  CommunityFood,
  FoodSource,
  ServingSizeUnit,
  Recipe,
  RecipeWithIngredients,
  RecipeIngredientWithFood,
  CreateRecipeInput,
  UpdateRecipeInput,
  Subscription,
  SubscriptionStatus,
  UserPlan,
  AiAction,
} from "@nutrition-llama/shared";

// Create connection with built-in pooling
const sql = postgres({
  hostname: Deno.env.get("PGHOST") || "localhost",
  port: Number(Deno.env.get("PGPORT")) || 5432,
  user: Deno.env.get("PGUSER"),
  password: Deno.env.get("PGPASSWORD"),
  database: Deno.env.get("PGDATABASE"),
  max: 10,
});

// ============ USER FUNCTIONS ============

export async function createUser(
  email: string,
  passwordHash: string,
  displayName?: string,
  attribution?: { source: string | null; campaign: string | null },
): Promise<User> {
  const [row] = await sql`
    INSERT INTO users (
      email, password_hash, display_name, signup_source, signup_campaign,
      pro_trial_ends_at
    )
    VALUES (
      ${email}, ${passwordHash}, ${displayName || null},
      ${attribution?.source ?? null}, ${attribution?.campaign ?? null},
      NOW() + make_interval(days => ${TRIAL_DAYS})
    )
    RETURNING id, email, display_name, token_version, plan, stripe_customer_id, pro_trial_ends_at, created_at, updated_at
  `;

  if (!row) throw new Error("Failed to create user");

  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    tokenVersion: row.token_version,
    plan: row.plan,
    stripeCustomerId: row.stripe_customer_id,
    proTrialEndsAt: row.pro_trial_ends_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getUserByEmail(email: string): Promise<UserWithPassword | null> {
  const [row] = await sql`
    SELECT id, email, password_hash, display_name, token_version, plan, stripe_customer_id, pro_trial_ends_at, created_at, updated_at
    FROM users WHERE email = ${email}
  `;

  if (!row) return null;

  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    displayName: row.display_name,
    tokenVersion: row.token_version,
    plan: row.plan,
    stripeCustomerId: row.stripe_customer_id,
    proTrialEndsAt: row.pro_trial_ends_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getUserById(id: string): Promise<User | null> {
  const [row] = await sql`
    SELECT id, email, display_name, token_version, plan, stripe_customer_id, pro_trial_ends_at, created_at, updated_at
    FROM users WHERE id = ${id}
  `;

  if (!row) return null;

  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    tokenVersion: row.token_version,
    plan: row.plan,
    stripeCustomerId: row.stripe_customer_id,
    proTrialEndsAt: row.pro_trial_ends_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getUserWithPasswordById(
  id: string
): Promise<UserWithPassword | null> {
  const [row] = await sql`
    SELECT id, email, password_hash, display_name, token_version, plan, stripe_customer_id, pro_trial_ends_at, created_at, updated_at
    FROM users WHERE id = ${id}
  `;

  if (!row) return null;

  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    displayName: row.display_name,
    tokenVersion: row.token_version,
    plan: row.plan,
    stripeCustomerId: row.stripe_customer_id,
    proTrialEndsAt: row.pro_trial_ends_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getUserTokenVersion(id: string): Promise<number | null> {
  const [row] = await sql`
    SELECT token_version FROM users WHERE id = ${id}
  `;

  return row ? row.token_version : null;
}

export async function deleteUserAccount(userId: string): Promise<void> {
  await sql.begin(async (rawTx) => {
    const tx = rawTx as Tx;
    // recipes.nutrition_record_id has no ON DELETE rule, so recipes must go
    // before the users cascade deletes their backing nutrition_records
    await tx`DELETE FROM recipes WHERE user_id = ${userId}`;

    // The users cascade would drop this user's community_food_contributions
    // without touching the aggregates derived from them (median nutrition
    // values, verified_count). Delete the contributions explicitly and
    // recompute each affected community food before deleting the user.
    const affected = await tx`
      DELETE FROM community_food_contributions WHERE user_id = ${userId}
      RETURNING community_food_id
    `;
    for (const row of affected) {
      await recomputeCommunityFoodAggregates(tx, row.community_food_id as string);
    }

    await tx`DELETE FROM users WHERE id = ${userId}`;
  });
}

// ============ USER GOALS FUNCTIONS ============

export async function getUserGoals(userId: string): Promise<UserGoals | null> {
  const [row] = await sql`
    SELECT id, user_id, calories, protein_g, carbs_g, fat_g, goal_weight_kg, created_at, updated_at
    FROM user_goals WHERE user_id = ${userId}
  `;

  if (!row) return null;

  return {
    id: row.id,
    userId: row.user_id,
    calories: row.calories,
    proteinG: row.protein_g,
    carbsG: row.carbs_g,
    fatG: row.fat_g,
    goalWeightKg: row.goal_weight_kg != null ? Number(row.goal_weight_kg) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function upsertUserGoals(
  userId: string,
  goals: { calories: number; proteinG: number; carbsG: number; fatG: number; goalWeightKg?: number | null }
): Promise<UserGoals> {
  const [row] = await sql`
    INSERT INTO user_goals (user_id, calories, protein_g, carbs_g, fat_g, goal_weight_kg)
    VALUES (${userId}, ${goals.calories}, ${goals.proteinG}, ${goals.carbsG}, ${goals.fatG}, ${goals.goalWeightKg ?? null})
    ON CONFLICT (user_id)
    DO UPDATE SET
      calories = ${goals.calories},
      protein_g = ${goals.proteinG},
      carbs_g = ${goals.carbsG},
      fat_g = ${goals.fatG},
      goal_weight_kg = ${goals.goalWeightKg ?? null},
      updated_at = NOW()
    RETURNING id, user_id, calories, protein_g, carbs_g, fat_g, goal_weight_kg, created_at, updated_at
  `;

  if (!row) throw new Error("Failed to upsert user goals");

  return {
    id: row.id,
    userId: row.user_id,
    calories: row.calories,
    proteinG: row.protein_g,
    carbsG: row.carbs_g,
    fatG: row.fat_g,
    goalWeightKg: row.goal_weight_kg != null ? Number(row.goal_weight_kg) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ============ REFRESH TOKEN FUNCTIONS ============

export async function createRefreshToken(
  userId: string,
  tokenHash: string,
  expiresAt: Date
): Promise<string> {
  const [row] = await sql`
    INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
    VALUES (${userId}, ${tokenHash}, ${expiresAt})
    RETURNING id
  `;

  if (!row) throw new Error("Failed to create refresh token");
  return row.id;
}

export async function getRefreshToken(
  tokenHash: string
): Promise<{ userId: string; expiresAt: Date; revokedAt: Date | null } | null> {
  const [row] = await sql`
    SELECT user_id, expires_at, revoked_at
    FROM refresh_tokens WHERE token_hash = ${tokenHash}
  `;

  if (!row) return null;

  return {
    userId: row.user_id,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  };
}

export async function revokeRefreshToken(tokenHash: string): Promise<void> {
  await sql`
    UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = ${tokenHash}
  `;
}

export async function revokeAllUserTokens(userId: string): Promise<void> {
  await sql`
    UPDATE refresh_tokens SET revoked_at = NOW()
    WHERE user_id = ${userId} AND revoked_at IS NULL
  `;
}

// ============ PASSWORD RESET TOKEN FUNCTIONS ============

export async function createPasswordResetToken(
  userId: string,
  tokenHash: string,
  expiresAt: Date
): Promise<void> {
  // Invalidate any previous unused tokens so only the latest link works
  await sql`
    DELETE FROM password_reset_tokens WHERE user_id = ${userId} AND used_at IS NULL
  `;
  await sql`
    INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
    VALUES (${userId}, ${tokenHash}, ${expiresAt})
  `;
}

export async function getPasswordResetToken(
  tokenHash: string
): Promise<{ userId: string; expiresAt: Date; usedAt: Date | null } | null> {
  const [row] = await sql`
    SELECT user_id, expires_at, used_at
    FROM password_reset_tokens WHERE token_hash = ${tokenHash}
  `;

  if (!row) return null;

  return {
    userId: row.user_id,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
  };
}

export async function markPasswordResetTokenUsed(tokenHash: string): Promise<void> {
  await sql`
    UPDATE password_reset_tokens SET used_at = NOW() WHERE token_hash = ${tokenHash}
  `;
}

export async function updateUserPassword(
  userId: string,
  passwordHash: string
): Promise<void> {
  // Bumping token_version invalidates all outstanding access tokens, which
  // embed the version they were issued under
  await sql`
    UPDATE users SET password_hash = ${passwordHash}, token_version = token_version + 1
    WHERE id = ${userId}
  `;
}

// ============ NUTRITION RECORD FUNCTIONS ============

function mapNutritionRecord(row: Record<string, unknown>): NutritionRecord {
  return {
    id: row.id as string,
    userId: row.user_id as string,
    name: row.name as string,
    servingSizeValue: row.serving_size_value as number,
    servingSizeUnit: row.serving_size_unit as ServingSizeUnit,
    calories: row.calories as number,
    totalFat: row.total_fat as number | null,
    carbohydrates: row.carbohydrates as number | null,
    fiber: row.fiber as number | null,
    sugars: row.sugars as number | null,
    protein: row.protein as number | null,
    cholesterol: row.cholesterol as number | null,
    sodium: row.sodium as number | null,
    upcCode: row.upc_code as string | null,
    source: row.source as FoodSource,
    createdAt: row.created_at as Date,
    unitName: row.unit_name as string | null ?? null,
    unitWeightGrams: row.unit_weight_grams as number | null ?? null,
  };
}

export async function createNutritionRecord(
  userId: string,
  input: CreateNutritionRecordInput
): Promise<NutritionRecord> {
  const [row] = await sql`
    INSERT INTO nutrition_records (
      user_id, name, serving_size_value, serving_size_unit, calories,
      total_fat, carbohydrates, fiber, sugars, protein, cholesterol, sodium,
      upc_code, source
    )
    VALUES (
      ${userId}, ${input.name}, ${input.servingSizeValue}, ${input.servingSizeUnit},
      ${input.calories}, ${input.totalFat ?? null}, ${input.carbohydrates ?? null},
      ${input.fiber ?? null}, ${input.sugars ?? null}, ${input.protein ?? null},
      ${input.cholesterol ?? null}, ${input.sodium ?? null},
      ${input.upcCode ?? null}, ${input.source ?? "manual"}
    )
    RETURNING *
  `;

  if (!row) throw new Error("Failed to create nutrition record");
  return mapNutritionRecord(row);
}

export async function getUserFoods(userId: string): Promise<NutritionRecord[]> {
  const rows = await sql`
    SELECT * FROM nutrition_records WHERE user_id = ${userId} AND source != 'recipe' ORDER BY created_at DESC
  `;

  return rows.map(mapNutritionRecord);
}

export async function getFoodById(
  id: string,
  userId: string
): Promise<NutritionRecord | null> {
  const [row] = await sql`
    SELECT * FROM nutrition_records WHERE id = ${id} AND user_id = ${userId}
  `;

  if (!row) return null;
  return mapNutritionRecord(row);
}

export async function getFoodByUpc(
  upcCode: string,
  userId: string
): Promise<NutritionRecord | null> {
  const [row] = await sql`
    SELECT * FROM nutrition_records WHERE upc_code = ${upcCode} AND user_id = ${userId}
  `;

  if (!row) return null;
  return mapNutritionRecord(row);
}

export async function updateNutritionRecord(
  id: string,
  userId: string,
  input: Partial<CreateNutritionRecordInput>
): Promise<NutritionRecord | null> {
  // Build update object with only defined fields
  const updates: Record<string, unknown> = {};
  if (input.name !== undefined) updates.name = input.name;
  if (input.servingSizeValue !== undefined) updates.serving_size_value = input.servingSizeValue;
  if (input.servingSizeUnit !== undefined) updates.serving_size_unit = input.servingSizeUnit;
  if (input.calories !== undefined) updates.calories = input.calories;
  if (input.totalFat !== undefined) updates.total_fat = input.totalFat;
  if (input.carbohydrates !== undefined) updates.carbohydrates = input.carbohydrates;
  if (input.fiber !== undefined) updates.fiber = input.fiber;
  if (input.sugars !== undefined) updates.sugars = input.sugars;
  if (input.protein !== undefined) updates.protein = input.protein;
  if (input.cholesterol !== undefined) updates.cholesterol = input.cholesterol;
  if (input.sodium !== undefined) updates.sodium = input.sodium;
  if (input.upcCode !== undefined) updates.upc_code = input.upcCode;

  if (Object.keys(updates).length === 0) {
    return getFoodById(id, userId);
  }

  const [row] = await sql`
    UPDATE nutrition_records SET ${sql(updates)}
    WHERE id = ${id} AND user_id = ${userId}
    RETURNING *
  `;

  if (!row) return null;
  return mapNutritionRecord(row);
}

export async function deleteNutritionRecord(
  id: string,
  userId: string
): Promise<boolean> {
  await sql`
    DELETE FROM nutrition_records WHERE id = ${id} AND user_id = ${userId}
  `;
  return true;
}

// ============ SYSTEM / SEARCH FUNCTIONS ============

let cachedSystemUserId: string | null = null;

export async function getSystemUserId(): Promise<string | null> {
  if (cachedSystemUserId) return cachedSystemUserId;

  const [row] = await sql`
    SELECT id FROM users WHERE email = 'system@nutrition-llama.com'
  `;

  if (row) {
    cachedSystemUserId = row.id as string;
  }

  return cachedSystemUserId;
}

function mapNutritionRecordWithSource(
  row: Record<string, unknown>,
  systemUserId: string | null
): NutritionRecordWithSource {
  return {
    ...mapNutritionRecord(row),
    isSystem: row.user_id === systemUserId,
  };
}

// Splits query into whitespace-separated tokens and ANDs ILIKE conditions,
// so "chicken thigh" matches names containing both "chicken" AND "thigh".
// deno-lint-ignore no-explicit-any
function buildNameCondition(query: string): any {
  const tokens = query.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return sql`FALSE`;
  const conditions = tokens.map(
    (t) => sql`name ILIKE ${`%${t.replace(/[%_\\]/g, "\\$&")}%`}`
  );
  return conditions.reduce((acc, cond) => sql`${acc} AND ${cond}`);
}

// Relevance ranking for name search: exact matches first, then prefix matches,
// then trigram similarity (pg_trgm, indexed via migration 004), with shorter
// (more generic) names breaking ties.
// deno-lint-ignore no-explicit-any
function buildRelevanceOrder(query: string, col: any = sql`name`): any {
  const q = query.trim();
  const prefix = `${q.replace(/[%_\\]/g, "\\$&")}%`;
  return sql`
    (lower(${col}) = lower(${q})) DESC,
    (lower(${col}) LIKE lower(${prefix})) DESC,
    similarity(${col}, ${q}) DESC,
    length(${col}) ASC,
    ${col} ASC
  `;
}

export async function searchFoods(
  userId: string,
  query: string,
  source: "all" | "user" | "system" = "all",
  limit: number = 20
): Promise<NutritionRecordWithSource[]> {
  const systemUserId = await getSystemUserId();
  const nameCondition = buildNameCondition(query);
  const relevanceOrder = buildRelevanceOrder(query);

  let rows: Record<string, unknown>[];

  if (source === "user") {
    rows = await sql`
      SELECT * FROM nutrition_records
      WHERE user_id = ${userId} AND ${nameCondition}
      ORDER BY ${relevanceOrder}
      LIMIT ${limit}
    `;
  } else if (source === "system") {
    if (!systemUserId) return [];
    rows = await sql`
      SELECT * FROM nutrition_records
      WHERE user_id = ${systemUserId} AND ${nameCondition}
      ORDER BY ${relevanceOrder}
      LIMIT ${limit}
    `;
  } else {
    // "all" - user foods first, then system foods
    if (!systemUserId) {
      rows = await sql`
        SELECT * FROM nutrition_records
        WHERE user_id = ${userId} AND ${nameCondition}
        ORDER BY ${relevanceOrder}
        LIMIT ${limit}
      `;
    } else {
      // Wrapped in a subquery because Postgres only allows plain output
      // columns (not expressions like similarity()) in a UNION's ORDER BY.
      rows = await sql`
        SELECT * FROM (
          (
            SELECT *, 0 as sort_order FROM nutrition_records
            WHERE user_id = ${userId} AND ${nameCondition}
          )
          UNION ALL
          (
            SELECT *, 1 as sort_order FROM nutrition_records
            WHERE user_id = ${systemUserId} AND ${nameCondition}
          )
        ) combined
        ORDER BY sort_order ASC, ${relevanceOrder}
        LIMIT ${limit}
      `;
    }
  }

  return rows.map((row) => mapNutritionRecordWithSource(row, systemUserId));
}

export async function getFoodByIdAllowSystem(
  id: string,
  userId: string
): Promise<NutritionRecordWithSource | null> {
  const systemUserId = await getSystemUserId();

  let row: Record<string, unknown> | undefined;

  if (systemUserId) {
    [row] = await sql`
      SELECT * FROM nutrition_records
      WHERE id = ${id} AND (user_id = ${userId} OR user_id = ${systemUserId})
    `;
  } else {
    [row] = await sql`
      SELECT * FROM nutrition_records
      WHERE id = ${id} AND user_id = ${userId}
    `;
  }

  if (!row) return null;
  return mapNutritionRecordWithSource(row, systemUserId);
}

export async function countFoods(
  userId: string,
  source: "user" | "system"
): Promise<number> {
  if (source === "user") {
    const [row] = await sql`
      SELECT COUNT(*)::int as count FROM nutrition_records WHERE user_id = ${userId} AND source != 'recipe'
    `;
    return row?.count ?? 0;
  } else {
    const systemUserId = await getSystemUserId();
    if (!systemUserId) return 0;
    const [row] = await sql`
      SELECT COUNT(*)::int as count FROM nutrition_records WHERE user_id = ${systemUserId}
    `;
    return row?.count ?? 0;
  }
}

// ============ COMMUNITY FOOD FUNCTIONS ============

function mapCommunityFood(row: Record<string, unknown>): CommunityFood {
  return {
    id: row.id as string,
    name: row.name as string,
    servingSizeValue: row.serving_size_value as number,
    servingSizeUnit: row.serving_size_unit as "g" | "ml",
    calories: row.calories as number,
    totalFat: row.total_fat as number | null,
    carbohydrates: row.carbohydrates as number | null,
    fiber: row.fiber as number | null,
    sugars: row.sugars as number | null,
    protein: row.protein as number | null,
    cholesterol: row.cholesterol as number | null,
    sodium: row.sodium as number | null,
    upcCode: row.upc_code as string,
    contributedByUserId: row.contributed_by_user_id as string | null,
    contributedByDisplayName: (row.contributor_display_name ?? row.display_name ?? null) as string | null,
    offProductUrl: row.off_product_url as string | null,
    verifiedCount: row.verified_count as number,
    createdAt: row.created_at as Date,
    updatedAt: row.updated_at as Date,
  };
}

export async function getCommunityFoodByUpc(upcCode: string): Promise<CommunityFood | null> {
  const [row] = await sql`
    SELECT cf.*, u.display_name as contributor_display_name
    FROM community_foods cf
    LEFT JOIN users u ON cf.contributed_by_user_id = u.id
    WHERE cf.upc_code = ${upcCode}
  `;

  if (!row) return null;
  return mapCommunityFood(row);
}

export async function contributeCommunityFood(
  userId: string,
  input: CreateNutritionRecordInput & { offProductUrl?: string }
): Promise<{ created: boolean; food: CommunityFood }> {
  if (!input.upcCode) {
    throw new Error("UPC code is required for community foods");
  }

  const upcCode = input.upcCode;

  return await sql.begin(async (rawTx) => {
    const tx = rawTx as Tx;
    // Check if a community food already exists for this UPC
    const [existing] = await tx`
      SELECT id FROM community_foods WHERE upc_code = ${upcCode}
    `;

    if (!existing) {
      // Path A: New UPC — insert into community_foods then add contribution.
      // Use ON CONFLICT DO NOTHING to handle concurrent first-inserts gracefully.
      const [foodRow] = await tx`
        INSERT INTO community_foods (
          name, serving_size_value, serving_size_unit, calories,
          total_fat, carbohydrates, fiber, sugars, protein, cholesterol, sodium,
          upc_code, contributed_by_user_id, off_product_url
        )
        VALUES (
          ${input.name}, ${input.servingSizeValue}, ${input.servingSizeUnit},
          ${input.calories}, ${input.totalFat ?? null}, ${input.carbohydrates ?? null},
          ${input.fiber ?? null}, ${input.sugars ?? null}, ${input.protein ?? null},
          ${input.cholesterol ?? null}, ${input.sodium ?? null},
          ${upcCode}, ${userId}, ${input.offProductUrl ?? null}
        )
        ON CONFLICT (upc_code) DO NOTHING
        RETURNING *, (
          SELECT u.display_name FROM users u WHERE u.id = community_foods.contributed_by_user_id
        ) AS contributor_display_name
      `;

      if (!foodRow) {
        // Race condition: another transaction inserted this UPC concurrently.
        // Fall through to Path B.
        return handleExistingUpc(tx, upcCode, userId, input);
      }

      // Record the contribution
      await tx`
        INSERT INTO community_food_contributions (
          community_food_id, user_id, name,
          serving_size_value, serving_size_unit, calories,
          total_fat, carbohydrates, fiber, sugars, protein, cholesterol, sodium,
          off_product_url
        )
        VALUES (
          ${foodRow.id}, ${userId}, ${input.name},
          ${input.servingSizeValue}, ${input.servingSizeUnit},
          ${input.calories}, ${input.totalFat ?? null}, ${input.carbohydrates ?? null},
          ${input.fiber ?? null}, ${input.sugars ?? null}, ${input.protein ?? null},
          ${input.cholesterol ?? null}, ${input.sodium ?? null},
          ${input.offProductUrl ?? null}
        )
      `;

      return { created: true, food: mapCommunityFood(foodRow) };
    }

    // Path B: Existing UPC
    return handleExistingUpc(tx, upcCode, userId, input);
  });
}

async function handleExistingUpc(
  tx: Tx,
  upcCode: string,
  userId: string,
  input: CreateNutritionRecordInput & { offProductUrl?: string }
): Promise<{ created: boolean; food: CommunityFood }> {
  const [cfRow] = await tx`
    SELECT id FROM community_foods WHERE upc_code = ${upcCode}
  `;
  const communityFoodId = cfRow.id as string;

  // Insert contribution; ON CONFLICT DO NOTHING if this user already contributed
  const [contributed] = await tx`
    INSERT INTO community_food_contributions (
      community_food_id, user_id, name,
      serving_size_value, serving_size_unit, calories,
      total_fat, carbohydrates, fiber, sugars, protein, cholesterol, sodium,
      off_product_url
    )
    VALUES (
      ${communityFoodId}, ${userId}, ${input.name},
      ${input.servingSizeValue}, ${input.servingSizeUnit},
      ${input.calories}, ${input.totalFat ?? null}, ${input.carbohydrates ?? null},
      ${input.fiber ?? null}, ${input.sugars ?? null}, ${input.protein ?? null},
      ${input.cholesterol ?? null}, ${input.sodium ?? null},
      ${input.offProductUrl ?? null}
    )
    ON CONFLICT (community_food_id, user_id) DO NOTHING
    RETURNING id
  `;

  if (!contributed) {
    // User already contributed to this UPC — return existing food unchanged
    const [row] = await tx`
      SELECT cf.*, u.display_name as contributor_display_name
      FROM community_foods cf
      LEFT JOIN users u ON cf.contributed_by_user_id = u.id
      WHERE cf.id = ${communityFoodId}
    `;
    return { created: false, food: mapCommunityFood(row) };
  }

  const updatedRow = await recomputeCommunityFoodAggregates(tx, communityFoodId);
  return { created: false, food: mapCommunityFood(updatedRow) };
}

// Recompute a community food's canonical nutrition values (median across all
// contributions) and verified_count. When no contributions remain, canonical
// values are preserved and only verified_count is zeroed, matching the
// backfill convention from migration 008.
async function recomputeCommunityFoodAggregates(
  tx: Tx,
  communityFoodId: string
): Promise<Record<string, unknown>> {
  const [medians] = await tx`
    SELECT
      PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY serving_size_value) AS median_serving_size_value,
      PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY calories) AS median_calories,
      PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY total_fat) AS median_total_fat,
      PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY carbohydrates) AS median_carbohydrates,
      PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY fiber) AS median_fiber,
      PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY sugars) AS median_sugars,
      PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY protein) AS median_protein,
      PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY cholesterol) AS median_cholesterol,
      PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY sodium) AS median_sodium,
      COUNT(*)::int AS contribution_count
    FROM community_food_contributions
    WHERE community_food_id = ${communityFoodId}
  `;

  if (!medians || medians.contribution_count === 0) {
    const [row] = await tx`
      UPDATE community_foods SET verified_count = 0
      WHERE id = ${communityFoodId}
      RETURNING *, (
        SELECT u.display_name FROM users u WHERE u.id = community_foods.contributed_by_user_id
      ) AS contributor_display_name
    `;
    return row;
  }

  const [row] = await tx`
    UPDATE community_foods SET
      serving_size_value = ${medians.median_serving_size_value},
      calories = ${medians.median_calories},
      total_fat = ${medians.median_total_fat},
      carbohydrates = ${medians.median_carbohydrates},
      fiber = ${medians.median_fiber},
      sugars = ${medians.median_sugars},
      protein = ${medians.median_protein},
      cholesterol = ${medians.median_cholesterol},
      sodium = ${medians.median_sodium},
      verified_count = ${medians.contribution_count}
    WHERE id = ${communityFoodId}
    RETURNING *, (
      SELECT u.display_name FROM users u WHERE u.id = community_foods.contributed_by_user_id
    ) AS contributor_display_name
  `;
  return row;
}

export async function searchCommunityFoods(
  query: string,
  limit: number = 20
): Promise<CommunityFood[]> {
  // deno-lint-ignore no-explicit-any
  const tokens = query.trim().split(/\s+/).filter(Boolean);
  // deno-lint-ignore no-explicit-any
  const cfCondition: any = tokens.length === 0
    ? sql`FALSE`
    : tokens
        .map((t) => sql`cf.name ILIKE ${`%${t.replace(/[%_\\]/g, "\\$&")}%`}`)
        .reduce((acc: any, cond: any) => sql`${acc} AND ${cond}`);

  // Same ranking as buildRelevanceOrder, but with verified_count as a
  // popularity signal ahead of trigram similarity.
  const q = query.trim();
  const prefix = `${q.replace(/[%_\\]/g, "\\$&")}%`;
  const rows = await sql`
    SELECT cf.*, u.display_name as contributor_display_name
    FROM community_foods cf
    LEFT JOIN users u ON cf.contributed_by_user_id = u.id
    WHERE ${cfCondition}
    ORDER BY
      (lower(cf.name) = lower(${q})) DESC,
      (lower(cf.name) LIKE lower(${prefix})) DESC,
      cf.verified_count DESC,
      similarity(cf.name, ${q}) DESC,
      length(cf.name) ASC,
      cf.name ASC
    LIMIT ${limit}
  `;

  return rows.map(mapCommunityFood);
}

export async function countCommunityFoods(): Promise<number> {
  const [row] = await sql`
    SELECT COUNT(*)::int as count FROM community_foods
  `;
  return row?.count ?? 0;
}

// ============ FOOD LOG FUNCTIONS ============

export async function createFoodLogEntry(
  userId: string,
  input: CreateFoodLogInput
): Promise<FoodLogEntry> {
  const [row] = await sql`
    INSERT INTO food_log (user_id, nutrition_record_id, servings, logged_date, meal_type)
    VALUES (
      ${userId}, ${input.nutritionRecordId}, ${input.servings ?? 1.0},
      ${input.loggedDate ?? new Date().toISOString().split("T")[0]},
      ${input.mealType ?? "snack"}
    )
    RETURNING *
  `;

  if (!row) throw new Error("Failed to create food log entry");

  return {
    id: row.id,
    userId: row.user_id,
    nutritionRecordId: row.nutrition_record_id,
    servings: row.servings,
    loggedDate: row.logged_date instanceof Date ? row.logged_date.toISOString().split("T")[0] : String(row.logged_date),
    mealType: row.meal_type as MealType,
    createdAt: row.created_at,
  };
}

export async function getFoodLogEntry(
  id: string,
  userId: string
): Promise<FoodLogEntry | null> {
  const [row] = await sql`
    SELECT * FROM food_log WHERE id = ${id} AND user_id = ${userId}
  `;

  if (!row) return null;

  return {
    id: row.id,
    userId: row.user_id,
    nutritionRecordId: row.nutrition_record_id,
    servings: row.servings,
    loggedDate: row.logged_date instanceof Date ? row.logged_date.toISOString().split("T")[0] : String(row.logged_date),
    mealType: row.meal_type as MealType,
    createdAt: row.created_at,
  };
}

export async function updateFoodLogEntry(
  id: string,
  userId: string,
  servings?: number,
  mealType?: MealType
): Promise<FoodLogEntry | null> {
  const updates: Record<string, unknown> = {};
  if (servings !== undefined) updates.servings = servings;
  if (mealType !== undefined) updates.meal_type = mealType;

  if (Object.keys(updates).length === 0) {
    return getFoodLogEntry(id, userId);
  }

  const [row] = await sql`
    UPDATE food_log SET ${sql(updates)}
    WHERE id = ${id} AND user_id = ${userId}
    RETURNING *
  `;

  if (!row) return null;

  return {
    id: row.id,
    userId: row.user_id,
    nutritionRecordId: row.nutrition_record_id,
    servings: row.servings,
    loggedDate: row.logged_date instanceof Date ? row.logged_date.toISOString().split("T")[0] : String(row.logged_date),
    mealType: row.meal_type as MealType,
    createdAt: row.created_at,
  };
}

export async function deleteFoodLogEntry(
  id: string,
  userId: string
): Promise<boolean> {
  await sql`
    DELETE FROM food_log WHERE id = ${id} AND user_id = ${userId}
  `;
  return true;
}

export async function getDailySummary(
  userId: string,
  date: string
): Promise<DailySummary | null> {
  const rows = await sql`
    SELECT
      fl.*,
      nr.id as food_id,
      nr.user_id as food_user_id,
      nr.name as food_name,
      nr.serving_size_value,
      nr.serving_size_unit,
      nr.calories,
      nr.total_fat,
      nr.carbohydrates,
      nr.fiber,
      nr.sugars,
      nr.protein,
      nr.cholesterol,
      nr.sodium,
      nr.upc_code,
      nr.source,
      nr.unit_name,
      nr.unit_weight_grams,
      nr.created_at as food_created_at
    FROM food_log fl
    JOIN nutrition_records nr ON fl.nutrition_record_id = nr.id
    WHERE fl.user_id = ${userId} AND fl.logged_date = ${date}
    ORDER BY fl.created_at
  `;

  const entries: FoodLogEntryWithNutrition[] = rows.map((row) => ({
    id: row.id as string,
    userId: row.user_id as string,
    nutritionRecordId: row.nutrition_record_id as string,
    servings: row.servings as number,
    loggedDate: row.logged_date instanceof Date ? row.logged_date.toISOString().split("T")[0] : String(row.logged_date),
    mealType: row.meal_type as MealType,
    createdAt: row.created_at as Date,
    nutritionRecord: {
      id: row.food_id as string,
      userId: row.food_user_id as string,
      name: row.food_name as string,
      servingSizeValue: row.serving_size_value as number,
      servingSizeUnit: row.serving_size_unit as ServingSizeUnit,
      calories: row.calories as number,
      totalFat: row.total_fat as number | null,
      carbohydrates: row.carbohydrates as number | null,
      fiber: row.fiber as number | null,
      sugars: row.sugars as number | null,
      protein: row.protein as number | null,
      cholesterol: row.cholesterol as number | null,
      sodium: row.sodium as number | null,
      upcCode: row.upc_code as string | null,
      source: row.source as FoodSource,
      createdAt: row.food_created_at as Date,
      unitName: row.unit_name as string | null ?? null,
      unitWeightGrams: row.unit_weight_grams as number | null ?? null,
    },
  }));

  // Calculate totals
  let totalCalories = 0;
  let totalFat = 0;
  let totalCarbohydrates = 0;
  let totalProtein = 0;
  let totalFiber = 0;
  let totalSugars = 0;
  let totalSodium = 0;
  let totalCholesterol = 0;

  for (const entry of entries) {
    const servings = entry.servings;
    const nr = entry.nutritionRecord;
    totalCalories += nr.calories * servings;
    totalFat += (nr.totalFat || 0) * servings;
    totalCarbohydrates += (nr.carbohydrates || 0) * servings;
    totalProtein += (nr.protein || 0) * servings;
    totalFiber += (nr.fiber || 0) * servings;
    totalSugars += (nr.sugars || 0) * servings;
    totalSodium += (nr.sodium || 0) * servings;
    totalCholesterol += (nr.cholesterol || 0) * servings;
  }

  return {
    date,
    totalCalories,
    totalFat,
    totalCarbohydrates,
    totalProtein,
    totalFiber,
    totalSugars,
    totalSodium,
    totalCholesterol,
    entries,
  };
}

// ============ WEIGHT LOG FUNCTIONS ============

export async function createWeightLogEntry(
  userId: string,
  input: CreateWeightLogInput
): Promise<WeightLogEntry> {
  const loggedDate = input.loggedDate ?? new Date().toISOString().split("T")[0];

  const [row] = await sql`
    INSERT INTO weight_log (user_id, logged_date, weight_kg, body_fat_pct)
    VALUES (${userId}, ${loggedDate}, ${input.weightKg}, ${input.bodyFatPct ?? null})
    ON CONFLICT (user_id, logged_date)
    DO UPDATE SET
      weight_kg = ${input.weightKg},
      body_fat_pct = ${input.bodyFatPct ?? null}
    RETURNING *
  `;

  if (!row) throw new Error("Failed to create weight log entry");

  return {
    id: row.id,
    userId: row.user_id,
    loggedDate: row.logged_date instanceof Date
      ? row.logged_date.toISOString().split("T")[0]
      : String(row.logged_date),
    weightKg: Number(row.weight_kg),
    bodyFatPct: row.body_fat_pct != null ? Number(row.body_fat_pct) : null,
    createdAt: row.created_at,
  };
}

export async function getWeightLog(
  userId: string,
  startDate: string,
  endDate: string
): Promise<WeightLogEntry[]> {
  const rows = await sql`
    SELECT * FROM weight_log
    WHERE user_id = ${userId}
      AND logged_date >= ${startDate}
      AND logged_date <= ${endDate}
    ORDER BY logged_date ASC
  `;

  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    loggedDate: row.logged_date instanceof Date
      ? row.logged_date.toISOString().split("T")[0]
      : String(row.logged_date),
    weightKg: Number(row.weight_kg),
    bodyFatPct: row.body_fat_pct != null ? Number(row.body_fat_pct) : null,
    createdAt: row.created_at,
  }));
}

export async function deleteWeightLogEntry(
  id: string,
  userId: string
): Promise<boolean> {
  await sql`
    DELETE FROM weight_log WHERE id = ${id} AND user_id = ${userId}
  `;
  return true;
}

// ============ TREND FUNCTIONS ============

export async function getCalorieTrend(
  userId: string,
  startDate: string,
  endDate: string
): Promise<CalorieTrendPoint[]> {
  const rows = await sql`
    SELECT
      fl.logged_date as date,
      SUM(nr.calories * fl.servings)::int as total_calories
    FROM food_log fl
    JOIN nutrition_records nr ON fl.nutrition_record_id = nr.id
    WHERE fl.user_id = ${userId}
      AND fl.logged_date >= ${startDate}
      AND fl.logged_date <= ${endDate}
    GROUP BY fl.logged_date
    ORDER BY fl.logged_date ASC
  `;

  return rows.map((row) => ({
    date: row.date instanceof Date ? row.date.toISOString().split("T")[0] : String(row.date),
    totalCalories: Number(row.total_calories),
  }));
}

// ============ RECIPE FUNCTIONS ============

interface RecipeNutritionInput {
  calories: number;
  totalFat: number | null;
  carbohydrates: number | null;
  fiber: number | null;
  sugars: number | null;
  protein: number | null;
  cholesterol: number | null;
  sodium: number | null;
  amountServings: number;
}

export function computeRecipeNutrition(
  ingredients: RecipeNutritionInput[],
  recipeServings: number
): {
  calories: number;
  totalFat: number;
  carbohydrates: number;
  fiber: number;
  sugars: number;
  protein: number;
  cholesterol: number;
  sodium: number;
} {
  let calories = 0;
  let totalFat = 0;
  let carbohydrates = 0;
  let fiber = 0;
  let sugars = 0;
  let protein = 0;
  let cholesterol = 0;
  let sodium = 0;

  for (const ing of ingredients) {
    const a = ing.amountServings;
    calories += ing.calories * a;
    totalFat += (ing.totalFat ?? 0) * a;
    carbohydrates += (ing.carbohydrates ?? 0) * a;
    fiber += (ing.fiber ?? 0) * a;
    sugars += (ing.sugars ?? 0) * a;
    protein += (ing.protein ?? 0) * a;
    cholesterol += (ing.cholesterol ?? 0) * a;
    sodium += (ing.sodium ?? 0) * a;
  }

  const s = recipeServings > 0 ? recipeServings : 1;
  return {
    calories: Math.round((calories / s) * 10) / 10,
    totalFat: Math.round((totalFat / s) * 10) / 10,
    carbohydrates: Math.round((carbohydrates / s) * 10) / 10,
    fiber: Math.round((fiber / s) * 10) / 10,
    sugars: Math.round((sugars / s) * 10) / 10,
    protein: Math.round((protein / s) * 10) / 10,
    cholesterol: Math.round((cholesterol / s) * 10) / 10,
    sodium: Math.round((sodium / s) * 10) / 10,
  };
}

function mapRecipeWithIngredients(
  recipeRow: Record<string, unknown>,
  ingredientRows: Record<string, unknown>[],
  nutritionRow: Record<string, unknown>
): RecipeWithIngredients {
  const ingredients: RecipeIngredientWithFood[] = ingredientRows.map((row) => ({
    id: row.id as string,
    recipeId: row.recipe_id as string,
    nutritionRecordId: row.nutrition_record_id as string,
    amountServings: Number(row.amount_servings),
    createdAt: row.created_at as Date,
    nutritionRecord: mapNutritionRecord(row),
  }));

  return {
    id: recipeRow.id as string,
    userId: recipeRow.user_id as string,
    name: recipeRow.name as string,
    description: recipeRow.description as string | null,
    servings: Number(recipeRow.servings),
    nutritionRecordId: recipeRow.nutrition_record_id as string,
    createdAt: recipeRow.created_at as Date,
    updatedAt: recipeRow.updated_at as Date,
    ingredients,
    nutrition: mapNutritionRecord(nutritionRow),
  };
}

export async function createRecipe(
  userId: string,
  input: CreateRecipeInput
): Promise<RecipeWithIngredients> {
  return await sql.begin(async (_tx) => {
    // deno-lint-ignore no-explicit-any
    const tx = _tx as any;
    // Fetch all ingredient nutrition records
    const ingredientRecords: (NutritionRecord & { amountServings: number })[] = [];
    for (const ing of input.ingredients) {
      const systemUserId = await getSystemUserId();
      let row: Record<string, unknown> | undefined;
      if (systemUserId) {
        [row] = await tx`
          SELECT * FROM nutrition_records
          WHERE id = ${ing.nutritionRecordId} AND (user_id = ${userId} OR user_id = ${systemUserId})
        `;
      } else {
        [row] = await tx`
          SELECT * FROM nutrition_records WHERE id = ${ing.nutritionRecordId} AND user_id = ${userId}
        `;
      }
      if (!row) throw new Error(`Ingredient not found: ${ing.nutritionRecordId}`);
      ingredientRecords.push({ ...mapNutritionRecord(row), amountServings: ing.amountServings });
    }

    // Compute per-serving nutrition
    const nutrition = computeRecipeNutrition(ingredientRecords, input.servings);

    // Insert backing nutrition_record
    const [nrRow] = await tx`
      INSERT INTO nutrition_records (
        user_id, name, serving_size_value, serving_size_unit, calories,
        total_fat, carbohydrates, fiber, sugars, protein, cholesterol, sodium,
        upc_code, source
      )
      VALUES (
        ${userId}, ${input.name}, ${1}, ${'serving'},
        ${nutrition.calories}, ${nutrition.totalFat}, ${nutrition.carbohydrates},
        ${nutrition.fiber}, ${nutrition.sugars}, ${nutrition.protein},
        ${nutrition.cholesterol}, ${nutrition.sodium},
        ${null}, ${'recipe'}
      )
      RETURNING *
    `;

    // Insert recipe row
    const [recipeRow] = await tx`
      INSERT INTO recipes (user_id, name, description, servings, nutrition_record_id)
      VALUES (${userId}, ${input.name}, ${input.description ?? null}, ${input.servings}, ${nrRow.id})
      RETURNING *
    `;

    // Insert recipe_ingredients
    const ingredientRows: Record<string, unknown>[] = [];
    for (const ing of ingredientRecords) {
      const [ingRow] = await tx`
        INSERT INTO recipe_ingredients (recipe_id, nutrition_record_id, amount_servings)
        VALUES (${recipeRow.id}, ${ing.id}, ${ing.amountServings})
        RETURNING id, recipe_id, nutrition_record_id, amount_servings, created_at
      `;
      // Build a row that mapRecipeWithIngredients can use (needs nr fields too)
      const [nrForIng] = await tx`SELECT * FROM nutrition_records WHERE id = ${ing.id}`;
      ingredientRows.push({ ...ingRow, ...nrForIng });
    }

    return mapRecipeWithIngredients(recipeRow, ingredientRows, nrRow);
  });
}

export async function getUserRecipes(userId: string): Promise<RecipeWithIngredients[]> {
  const recipeRows = await sql`
    SELECT * FROM recipes WHERE user_id = ${userId} ORDER BY created_at DESC
  `;

  const results: RecipeWithIngredients[] = [];
  for (const recipeRow of recipeRows) {
    const [nrRow] = await sql`
      SELECT * FROM nutrition_records WHERE id = ${recipeRow.nutrition_record_id}
    `;
    const ingredientRows = await sql`
      SELECT ri.id, ri.recipe_id, ri.nutrition_record_id, ri.amount_servings, ri.created_at,
             nr.id as nr_id, nr.user_id, nr.name, nr.serving_size_value, nr.serving_size_unit,
             nr.calories, nr.total_fat, nr.carbohydrates, nr.fiber, nr.sugars,
             nr.protein, nr.cholesterol, nr.sodium, nr.upc_code, nr.source, nr.created_at as nr_created_at
      FROM recipe_ingredients ri
      JOIN nutrition_records nr ON ri.nutrition_record_id = nr.id
      WHERE ri.recipe_id = ${recipeRow.id}
    `;

    // Remap ingredient rows so mapNutritionRecord works (it reads created_at from row)
    const remappedIngredients = ingredientRows.map((row) => ({
      id: row.id,
      recipe_id: row.recipe_id,
      nutrition_record_id: row.nutrition_record_id,
      amount_servings: row.amount_servings,
      created_at: row.created_at,
      // NR fields:
      user_id: row.user_id,
      name: row.name,
      serving_size_value: row.serving_size_value,
      serving_size_unit: row.serving_size_unit,
      calories: row.calories,
      total_fat: row.total_fat,
      carbohydrates: row.carbohydrates,
      fiber: row.fiber,
      sugars: row.sugars,
      protein: row.protein,
      cholesterol: row.cholesterol,
      sodium: row.sodium,
      upc_code: row.upc_code,
      source: row.source,
    }));

    results.push(mapRecipeWithIngredients(recipeRow, remappedIngredients, nrRow));
  }

  return results;
}

export async function countUserRecipes(userId: string): Promise<number> {
  const [row] = await sql`
    SELECT COUNT(*)::int as count FROM recipes WHERE user_id = ${userId}
  `;
  return row?.count ?? 0;
}

export async function getRecipeById(
  id: string,
  userId: string
): Promise<RecipeWithIngredients | null> {
  const [recipeRow] = await sql`
    SELECT * FROM recipes WHERE id = ${id} AND user_id = ${userId}
  `;
  if (!recipeRow) return null;

  const [nrRow] = await sql`
    SELECT * FROM nutrition_records WHERE id = ${recipeRow.nutrition_record_id}
  `;

  const ingredientRows = await sql`
    SELECT ri.id, ri.recipe_id, ri.nutrition_record_id, ri.amount_servings, ri.created_at,
           nr.user_id, nr.name, nr.serving_size_value, nr.serving_size_unit,
           nr.calories, nr.total_fat, nr.carbohydrates, nr.fiber, nr.sugars,
           nr.protein, nr.cholesterol, nr.sodium, nr.upc_code, nr.source
    FROM recipe_ingredients ri
    JOIN nutrition_records nr ON ri.nutrition_record_id = nr.id
    WHERE ri.recipe_id = ${id}
  `;

  const remappedIngredients = ingredientRows.map((row) => ({
    id: row.id,
    recipe_id: row.recipe_id,
    nutrition_record_id: row.nutrition_record_id,
    amount_servings: row.amount_servings,
    created_at: row.created_at,
    user_id: row.user_id,
    name: row.name,
    serving_size_value: row.serving_size_value,
    serving_size_unit: row.serving_size_unit,
    calories: row.calories,
    total_fat: row.total_fat,
    carbohydrates: row.carbohydrates,
    fiber: row.fiber,
    sugars: row.sugars,
    protein: row.protein,
    cholesterol: row.cholesterol,
    sodium: row.sodium,
    upc_code: row.upc_code,
    source: row.source,
  }));

  return mapRecipeWithIngredients(recipeRow, remappedIngredients, nrRow);
}

export async function updateRecipe(
  id: string,
  userId: string,
  input: UpdateRecipeInput
): Promise<RecipeWithIngredients | null> {
  return await sql.begin(async (_tx) => {
    // deno-lint-ignore no-explicit-any
    const tx = _tx as any;
    const [existing] = await tx`
      SELECT * FROM recipes WHERE id = ${id} AND user_id = ${userId}
    `;
    if (!existing) return null;

    // Update recipes table
    const updates: Record<string, unknown> = {};
    if (input.name !== undefined) updates.name = input.name;
    if (input.description !== undefined) updates.description = input.description;
    if (input.servings !== undefined) updates.servings = input.servings;

    let recipeRow = existing;
    if (Object.keys(updates).length > 0) {
      const [updated] = await tx`
        UPDATE recipes SET ${sql(updates)} WHERE id = ${id} RETURNING *
      `;
      recipeRow = updated;
    }

    // Determine effective ingredients and servings for nutrition recompute
    const effectiveServings = input.servings ?? Number(existing.servings);
    let effectiveIngredients = input.ingredients;

    if (effectiveIngredients !== undefined) {
      // Replace ingredients
      await tx`DELETE FROM recipe_ingredients WHERE recipe_id = ${id}`;
      for (const ing of effectiveIngredients) {
        await tx`
          INSERT INTO recipe_ingredients (recipe_id, nutrition_record_id, amount_servings)
          VALUES (${id}, ${ing.nutritionRecordId}, ${ing.amountServings})
        `;
      }
    }

    // Fetch current ingredient records for nutrition recompute
    const ingredientRows = await tx`
      SELECT ri.id, ri.recipe_id, ri.nutrition_record_id, ri.amount_servings, ri.created_at,
             nr.user_id, nr.name, nr.serving_size_value, nr.serving_size_unit,
             nr.calories, nr.total_fat, nr.carbohydrates, nr.fiber, nr.sugars,
             nr.protein, nr.cholesterol, nr.sodium, nr.upc_code, nr.source
      FROM recipe_ingredients ri
      JOIN nutrition_records nr ON ri.nutrition_record_id = nr.id
      WHERE ri.recipe_id = ${id}
    `;

    const ingredientsForCalc = ingredientRows.map((row: Record<string, unknown>) => ({
      calories: row.calories as number,
      totalFat: row.total_fat as number | null,
      carbohydrates: row.carbohydrates as number | null,
      fiber: row.fiber as number | null,
      sugars: row.sugars as number | null,
      protein: row.protein as number | null,
      cholesterol: row.cholesterol as number | null,
      sodium: row.sodium as number | null,
      amountServings: Number(row.amount_servings),
    }));

    const nutrition = computeRecipeNutrition(ingredientsForCalc, effectiveServings);
    const effectiveName = input.name ?? (existing.name as string);

    const [nrRow] = await tx`
      UPDATE nutrition_records SET
        name = ${effectiveName},
        calories = ${nutrition.calories},
        total_fat = ${nutrition.totalFat},
        carbohydrates = ${nutrition.carbohydrates},
        fiber = ${nutrition.fiber},
        sugars = ${nutrition.sugars},
        protein = ${nutrition.protein},
        cholesterol = ${nutrition.cholesterol},
        sodium = ${nutrition.sodium}
      WHERE id = ${existing.nutrition_record_id}
      RETURNING *
    `;

    const remappedIngredients = ingredientRows.map((row: Record<string, unknown>) => ({
      id: row.id,
      recipe_id: row.recipe_id,
      nutrition_record_id: row.nutrition_record_id,
      amount_servings: row.amount_servings,
      created_at: row.created_at,
      user_id: row.user_id,
      name: row.name,
      serving_size_value: row.serving_size_value,
      serving_size_unit: row.serving_size_unit,
      calories: row.calories,
      total_fat: row.total_fat,
      carbohydrates: row.carbohydrates,
      fiber: row.fiber,
      sugars: row.sugars,
      protein: row.protein,
      cholesterol: row.cholesterol,
      sodium: row.sodium,
      upc_code: row.upc_code,
      source: row.source,
    }));

    return mapRecipeWithIngredients(recipeRow, remappedIngredients, nrRow);
  });
}

export async function deleteRecipe(id: string, userId: string): Promise<boolean> {
  return await sql.begin(async (_tx) => {
    // deno-lint-ignore no-explicit-any
    const tx = _tx as any;
    const [recipe] = await tx`
      SELECT nutrition_record_id FROM recipes WHERE id = ${id} AND user_id = ${userId}
    `;
    if (!recipe) return false;

    const nrId = recipe.nutrition_record_id as string;

    await tx`DELETE FROM recipe_ingredients WHERE recipe_id = ${id}`;
    await tx`DELETE FROM recipes WHERE id = ${id} AND user_id = ${userId}`;
    await tx`DELETE FROM nutrition_records WHERE id = ${nrId} AND user_id = ${userId}`;

    return true;
  });
}

// ============ EXPORT / REPORTING FUNCTIONS ============

export interface FoodLogExportRow {
  loggedDate: string;
  mealType: string;
  name: string;
  servings: number;
  calories: number;
  protein: number;
  carbohydrates: number;
  totalFat: number;
  fiber: number;
  sugars: number;
  sodium: number;
}

// Flat food-log rows (servings-applied) for CSV export.
export async function getFoodLogExport(userId: string): Promise<FoodLogExportRow[]> {
  const rows = await sql`
    SELECT
      fl.logged_date, fl.meal_type, fl.servings,
      nr.name, nr.calories, nr.protein, nr.carbohydrates, nr.total_fat,
      nr.fiber, nr.sugars, nr.sodium
    FROM food_log fl
    JOIN nutrition_records nr ON fl.nutrition_record_id = nr.id
    WHERE fl.user_id = ${userId}
    ORDER BY fl.logged_date ASC, fl.created_at ASC
  `;

  return rows.map((row) => {
    const servings = Number(row.servings);
    return {
      loggedDate: row.logged_date instanceof Date
        ? row.logged_date.toISOString().split("T")[0]
        : String(row.logged_date),
      mealType: row.meal_type as string,
      name: row.name as string,
      servings,
      calories: Number(row.calories ?? 0) * servings,
      protein: Number(row.protein ?? 0) * servings,
      carbohydrates: Number(row.carbohydrates ?? 0) * servings,
      totalFat: Number(row.total_fat ?? 0) * servings,
      fiber: Number(row.fiber ?? 0) * servings,
      sugars: Number(row.sugars ?? 0) * servings,
      sodium: Number(row.sodium ?? 0) * servings,
    };
  });
}

export async function getWeightLogAll(userId: string): Promise<WeightLogEntry[]> {
  const rows = await sql`
    SELECT * FROM weight_log WHERE user_id = ${userId} ORDER BY logged_date ASC
  `;
  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    loggedDate: row.logged_date instanceof Date
      ? row.logged_date.toISOString().split("T")[0]
      : String(row.logged_date),
    weightKg: Number(row.weight_kg),
    bodyFatPct: row.body_fat_pct != null ? Number(row.body_fat_pct) : null,
    createdAt: row.created_at,
  }));
}

// Pro users who haven't opted out, for the weekly email report.
export async function getProUsers(): Promise<User[]> {
  const rows = await sql`
    SELECT id, email, display_name, token_version, plan, stripe_customer_id, created_at, updated_at
    FROM users WHERE plan = 'pro' AND email_weekly_report = TRUE
  `;
  return rows.map((row) => ({
    id: row.id as string,
    email: row.email as string,
    displayName: row.display_name as string | null,
    tokenVersion: row.token_version as number,
    plan: row.plan as UserPlan,
    stripeCustomerId: (row.stripe_customer_id as string | null) ?? null,
    createdAt: row.created_at as Date,
    updatedAt: row.updated_at as Date,
  }));
}

// ============ SUBSCRIPTION / BILLING FUNCTIONS ============

function mapSubscription(row: Record<string, unknown>): Subscription {
  return {
    id: row.id as string,
    userId: row.user_id as string,
    stripeCustomerId: row.stripe_customer_id as string,
    stripeSubscriptionId: row.stripe_subscription_id as string,
    status: row.status as SubscriptionStatus,
    priceId: (row.price_id as string | null) ?? null,
    currentPeriodEnd: (row.current_period_end as Date | null) ?? null,
    cancelAtPeriodEnd: Boolean(row.cancel_at_period_end),
    createdAt: row.created_at as Date,
    updatedAt: row.updated_at as Date,
  };
}

export async function getSubscription(userId: string): Promise<Subscription | null> {
  // Most recent subscription for the user (a user may have historical rows).
  const [row] = await sql`
    SELECT * FROM subscriptions
    WHERE user_id = ${userId}
    ORDER BY created_at DESC
    LIMIT 1
  `;
  if (!row) return null;
  return mapSubscription(row);
}

export async function setUserPlan(userId: string, plan: UserPlan): Promise<void> {
  await sql`UPDATE users SET plan = ${plan} WHERE id = ${userId}`;
}

export async function getUserEmailPref(userId: string): Promise<boolean> {
  const [row] = await sql`SELECT email_weekly_report FROM users WHERE id = ${userId}`;
  return row ? Boolean(row.email_weekly_report) : true;
}

export async function setUserEmailPref(userId: string, optIn: boolean): Promise<void> {
  await sql`UPDATE users SET email_weekly_report = ${optIn} WHERE id = ${userId}`;
}

export async function getUserStripeCustomerId(userId: string): Promise<string | null> {
  const [row] = await sql`SELECT stripe_customer_id FROM users WHERE id = ${userId}`;
  return (row?.stripe_customer_id as string | null) ?? null;
}

export async function setUserStripeCustomerId(
  userId: string,
  stripeCustomerId: string
): Promise<void> {
  await sql`
    UPDATE users SET stripe_customer_id = ${stripeCustomerId} WHERE id = ${userId}
  `;
}

export async function getUserIdByStripeCustomerId(
  stripeCustomerId: string
): Promise<string | null> {
  const [row] = await sql`
    SELECT id FROM users WHERE stripe_customer_id = ${stripeCustomerId}
  `;
  return (row?.id as string | null) ?? null;
}

export interface UpsertSubscriptionInput {
  userId: string;
  stripeCustomerId: string;
  stripeSubscriptionId: string;
  status: SubscriptionStatus;
  priceId: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
}

export async function upsertSubscription(
  input: UpsertSubscriptionInput
): Promise<Subscription> {
  const [row] = await sql`
    INSERT INTO subscriptions (
      user_id, stripe_customer_id, stripe_subscription_id,
      status, price_id, current_period_end, cancel_at_period_end
    )
    VALUES (
      ${input.userId}, ${input.stripeCustomerId}, ${input.stripeSubscriptionId},
      ${input.status}, ${input.priceId}, ${input.currentPeriodEnd},
      ${input.cancelAtPeriodEnd}
    )
    ON CONFLICT (stripe_subscription_id)
    DO UPDATE SET
      status = ${input.status},
      price_id = ${input.priceId},
      current_period_end = ${input.currentPeriodEnd},
      cancel_at_period_end = ${input.cancelAtPeriodEnd},
      updated_at = NOW()
    RETURNING *
  `;
  if (!row) throw new Error("Failed to upsert subscription");
  return mapSubscription(row);
}

// Idempotency: returns true if this event was newly recorded (should be
// processed), false if it was already seen (replay -> skip).
export async function hasStripeEvent(eventId: string): Promise<boolean> {
  const [row] = await sql`SELECT 1 FROM stripe_events WHERE id = ${eventId}`;
  return Boolean(row);
}

/**
 * Recompute users.plan from ALL of the user's subscription rows, so an event
 * for one (e.g. an old subscription being deleted) can't downgrade a user who
 * holds another subscription that still grants Pro.
 */
export async function syncUserPlanFromSubscriptions(
  userId: string,
  proStatuses: readonly string[],
): Promise<UserPlan> {
  const [row] = await sql`
    SELECT EXISTS (
      SELECT 1 FROM subscriptions
      WHERE user_id = ${userId} AND status IN ${sql(proStatuses)}
    ) AS pro
  `;
  const plan: UserPlan = row?.pro ? "pro" : "free";
  await setUserPlan(userId, plan);
  return plan;
}

export async function recordStripeEvent(
  eventId: string,
  type: string
): Promise<boolean> {
  const [row] = await sql`
    INSERT INTO stripe_events (id, type)
    VALUES (${eventId}, ${type})
    ON CONFLICT (id) DO NOTHING
    RETURNING id
  `;
  return Boolean(row);
}

// ============ AI USAGE FUNCTIONS ============

export async function recordAiUsage(userId: string, action: AiAction): Promise<void> {
  await sql`
    INSERT INTO ai_usage (user_id, action) VALUES (${userId}, ${action})
  `;
}

/** AI actions since `since` (the Pro runaway guard uses a rolling 24h). */
export async function countAiUsageSince(
  userId: string,
  since: Date,
): Promise<number> {
  const [row] = await sql`
    SELECT COUNT(*)::int as count FROM ai_usage
    WHERE user_id = ${userId} AND created_at >= ${since}
  `;
  return row?.count ?? 0;
}

// Lifetime count of a given AI action, used for the free trial allowance
// (e.g. 10 lifetime label scans).
/** All AI actions a user has ever taken (caps trial usage). */
export async function countAiUsageTotal(userId: string): Promise<number> {
  const [row] = await sql`
    SELECT COUNT(*)::int as count FROM ai_usage WHERE user_id = ${userId}
  `;
  return row?.count ?? 0;
}

export async function countAiUsageLifetime(
  userId: string,
  action: AiAction
): Promise<number> {
  const [row] = await sql`
    SELECT COUNT(*)::int as count FROM ai_usage
    WHERE user_id = ${userId} AND action = ${action}
  `;
  return row?.count ?? 0;
}

export async function getLoggingStreak(
  userId: string,
  /** The user's local "today" (YYYY-MM-DD); defaults to the UTC date. */
  todayIso: string = new Date().toISOString().split("T")[0],
): Promise<{ currentStreak: number; longestStreak: number }> {
  const rows = await sql`
    SELECT DISTINCT logged_date
    FROM food_log
    WHERE user_id = ${userId}
    ORDER BY logged_date DESC
  `;

  if (rows.length === 0) {
    return { currentStreak: 0, longestStreak: 0 };
  }

  // Compare calendar dates as UTC midnights so the server's TZ can't skew them.
  const today = new Date(`${todayIso}T00:00:00Z`);

  const dates = rows.map((row) => {
    const iso = row.logged_date instanceof Date
      ? row.logged_date.toISOString().split("T")[0]
      : String(row.logged_date);
    return new Date(`${iso}T00:00:00Z`).getTime();
  });

  const oneDay = 24 * 60 * 60 * 1000;

  // Current streak: count consecutive days from today (or yesterday)
  let currentStreak = 0;
  const diffFromToday = (today.getTime() - dates[0]) / oneDay;
  if (diffFromToday <= 1) {
    // Started today or yesterday
    currentStreak = 1;
    for (let i = 1; i < dates.length; i++) {
      const diff = (dates[i - 1] - dates[i]) / oneDay;
      if (diff === 1) {
        currentStreak++;
      } else {
        break;
      }
    }
  }

  // Longest streak
  let longestStreak = 1;
  let streak = 1;
  for (let i = 1; i < dates.length; i++) {
    const diff = (dates[i - 1] - dates[i]) / oneDay;
    if (diff === 1) {
      streak++;
      if (streak > longestStreak) longestStreak = streak;
    } else {
      streak = 1;
    }
  }

  if (dates.length === 0) longestStreak = 0;

  return { currentStreak, longestStreak };
}

// ============ DATA EXPORT ============

export interface UserDataExport {
  exportedAt: string;
  profile: {
    email: string;
    displayName: string | null;
    createdAt: Date;
  };
  goals: UserGoals | null;
  foods: NutritionRecord[];
  recipes: RecipeWithIngredients[];
  foodLog: Array<{
    id: string;
    foodName: string;
    nutritionRecordId: string;
    servings: number;
    loggedDate: string;
    mealType: MealType;
    createdAt: Date;
  }>;
  weightLog: WeightLogEntry[];
  communityContributions: Array<{
    upcCode: string;
    name: string;
    servingSizeValue: number;
    servingSizeUnit: string;
    calories: number;
    createdAt: Date;
  }>;
}

export async function exportUserData(userId: string): Promise<UserDataExport | null> {
  const user = await getUserById(userId);
  if (!user) return null;

  const goals = await getUserGoals(userId);
  const recipes = await getUserRecipes(userId);

  const foodRows = await sql`
    SELECT * FROM nutrition_records
    WHERE user_id = ${userId} AND source != 'recipe'
    ORDER BY created_at ASC
  `;

  const logRows = await sql`
    SELECT fl.*, nr.name as food_name
    FROM food_log fl
    JOIN nutrition_records nr ON fl.nutrition_record_id = nr.id
    WHERE fl.user_id = ${userId}
    ORDER BY fl.logged_date ASC, fl.created_at ASC
  `;

  const weightRows = await sql`
    SELECT * FROM weight_log WHERE user_id = ${userId} ORDER BY logged_date ASC
  `;

  const contributionRows = await sql`
    SELECT cfc.*, cf.upc_code
    FROM community_food_contributions cfc
    JOIN community_foods cf ON cfc.community_food_id = cf.id
    WHERE cfc.user_id = ${userId}
    ORDER BY cfc.created_at ASC
  `;

  return {
    exportedAt: new Date().toISOString(),
    profile: {
      email: user.email,
      displayName: user.displayName,
      createdAt: user.createdAt,
    },
    goals,
    foods: foodRows.map(mapNutritionRecord),
    recipes,
    foodLog: logRows.map((row) => ({
      id: row.id as string,
      foodName: row.food_name as string,
      nutritionRecordId: row.nutrition_record_id as string,
      servings: Number(row.servings),
      loggedDate: row.logged_date instanceof Date
        ? row.logged_date.toISOString().split("T")[0]
        : String(row.logged_date),
      mealType: row.meal_type as MealType,
      createdAt: row.created_at as Date,
    })),
    weightLog: weightRows.map((row) => ({
      id: row.id as string,
      userId: row.user_id as string,
      loggedDate: row.logged_date instanceof Date
        ? row.logged_date.toISOString().split("T")[0]
        : String(row.logged_date),
      weightKg: Number(row.weight_kg),
      bodyFatPct: row.body_fat_pct != null ? Number(row.body_fat_pct) : null,
      createdAt: row.created_at as Date,
    })),
    communityContributions: contributionRows.map((row) => ({
      upcCode: row.upc_code as string,
      name: row.name as string,
      servingSizeValue: Number(row.serving_size_value),
      servingSizeUnit: row.serving_size_unit as string,
      calories: Number(row.calories),
      createdAt: row.created_at as Date,
    })),
  };
}

// ============ FUNNEL REPORT ============

export interface FunnelUserRow {
  createdAt: Date;
  source: string;
  campaign: string | null;
  /** Logged any food within 24h of signup. */
  logged24h: boolean;
  /** Used any AI action (label scan, meal scan, coach). */
  usedAi: boolean;
  /** Logged on 3+ distinct days within the first 7 days. */
  active3of7: boolean;
  /** Used up the free label-scan allowance. */
  hitScanLimit: boolean;
  /** Ever started a Stripe subscription. */
  everSubscribed: boolean;
  /** Subscription currently grants Pro. */
  paying: boolean;
}

/**
 * One row per real user who signed up in the last `days` days, with each
 * funnel step as a boolean. Aggregated by scripts/funnel_report.ts.
 */
export async function getFunnelUsers(
  days: number,
  scanLimit: number,
): Promise<FunnelUserRow[]> {
  const rows = await sql`
    SELECT
      u.created_at,
      COALESCE(u.signup_source, '(direct)') AS source,
      u.signup_campaign AS campaign,
      EXISTS (
        SELECT 1 FROM food_log f
        WHERE f.user_id = u.id AND f.created_at < u.created_at + INTERVAL '24 hours'
      ) AS logged_24h,
      EXISTS (SELECT 1 FROM ai_usage a WHERE a.user_id = u.id) AS used_ai,
      (
        SELECT COUNT(DISTINCT f.logged_date) FROM food_log f
        WHERE f.user_id = u.id AND f.created_at < u.created_at + INTERVAL '7 days'
      ) >= 3 AS active_3of7,
      (
        SELECT COUNT(*) FROM ai_usage a
        WHERE a.user_id = u.id AND a.action = 'label_scan'
      ) >= ${scanLimit} AS hit_scan_limit,
      EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id) AS ever_subscribed,
      EXISTS (
        SELECT 1 FROM subscriptions s
        WHERE s.user_id = u.id AND s.status IN ('active', 'trialing', 'past_due')
      ) AS paying
    FROM users u
    WHERE u.email <> 'system@nutrition-llama.com'
      AND u.created_at >= NOW() - (${days} * INTERVAL '1 day')
    ORDER BY u.created_at
  `;

  return rows.map((row) => ({
    createdAt: new Date(row.created_at),
    source: row.source,
    campaign: row.campaign,
    logged24h: row.logged_24h,
    usedAi: row.used_ai,
    active3of7: row.active_3of7,
    hitScanLimit: row.hit_scan_limit,
    everSubscribed: row.ever_subscribed,
    paying: row.paying,
  }));
}

// ============ PRO TRIAL ============

export interface TrialReminderUser {
  id: string;
  email: string;
  displayName: string | null;
  proTrialEndsAt: Date;
}

/**
 * Free users whose trial ends within `withinHours` and who haven't been
 * reminded yet.
 */
export async function getTrialsEndingSoon(
  withinHours: number,
): Promise<TrialReminderUser[]> {
  const rows = await sql`
    SELECT id, email, display_name, pro_trial_ends_at
    FROM users
    WHERE plan = 'free'
      AND trial_reminder_sent_at IS NULL
      AND pro_trial_ends_at > NOW()
      AND pro_trial_ends_at <= NOW() + make_interval(hours => ${withinHours})
  `;
  return rows.map((row) => ({
    id: row.id as string,
    email: row.email as string,
    displayName: row.display_name as string | null,
    proTrialEndsAt: new Date(row.pro_trial_ends_at),
  }));
}

export async function markTrialReminderSent(userId: string): Promise<void> {
  await sql`UPDATE users SET trial_reminder_sent_at = NOW() WHERE id = ${userId}`;
}

// ============ QUICK RE-LOG ============

export interface RecentLoggedFood {
  nutritionRecordId: string;
  name: string;
  /** Calories per serving. */
  calories: number;
  /** Servings and meal used the last time this food was logged. */
  servings: number;
  mealType: MealType;
}

/** The user's most recently logged distinct foods, newest first. */
export async function getRecentLoggedFoods(
  userId: string,
  limit = 8,
): Promise<RecentLoggedFood[]> {
  const rows = await sql`
    SELECT * FROM (
      SELECT DISTINCT ON (fl.nutrition_record_id)
        fl.nutrition_record_id, nr.name, nr.calories, fl.servings,
        fl.meal_type, fl.created_at
      FROM food_log fl
      JOIN nutrition_records nr ON nr.id = fl.nutrition_record_id
      WHERE fl.user_id = ${userId}
      ORDER BY fl.nutrition_record_id, fl.created_at DESC
    ) latest
    ORDER BY created_at DESC
    LIMIT ${limit}
  `;
  return rows.map((row) => ({
    nutritionRecordId: row.nutrition_record_id as string,
    name: row.name as string,
    calories: Number(row.calories),
    servings: Number(row.servings),
    mealType: row.meal_type as MealType,
  }));
}

/** Copy every entry from one day of the user's log to another. */
export async function copyFoodLogDay(
  userId: string,
  fromDate: string,
  toDate: string,
): Promise<number> {
  const rows = await sql`
    INSERT INTO food_log (user_id, nutrition_record_id, servings, logged_date, meal_type)
    SELECT user_id, nutrition_record_id, servings, ${toDate}, meal_type
    FROM food_log
    WHERE user_id = ${userId} AND logged_date = ${fromDate}
    ORDER BY created_at
    RETURNING id
  `;
  return rows.length;
}
