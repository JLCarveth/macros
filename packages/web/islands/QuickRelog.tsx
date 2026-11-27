import { useEffect, useState } from "preact/hooks";
import type { MealType } from "@nutrition-llama/shared";
import { trackEvent } from "../utils/analytics.ts";
import { addDays } from "../utils/date.ts";

interface RecentFood {
  nutritionRecordId: string;
  name: string;
  calories: number;
  servings: number;
  mealType: MealType;
}

interface QuickRelogProps {
  /** The log day being viewed (YYYY-MM-DD). */
  date: string;
  /** Whether that day already has entries (hides "copy previous day"). */
  hasEntries: boolean;
  /**
   * Called after anything is logged so the parent can refresh. Omit when
   * rendered from a route (props must be serializable): the page reloads.
   */
  onLogged?: () => Promise<void> | void;
  /** Omit to show errors inline. */
  onError?: (message: string) => void;
}

/**
 * One-tap re-logging: recent foods (same servings and meal as last time) and
 * "copy previous day". Most people eat the same handful of things; making
 * those one tap is what keeps a daily log alive.
 */
export default function QuickRelog(
  { date, hasEntries, onLogged, onError }: QuickRelogProps,
) {
  const [inlineError, setInlineError] = useState("");
  const reportError = onError ?? setInlineError;
  const afterLog = onLogged ?? (() => globalThis.location.reload());
  const [recent, setRecent] = useState<RecentFood[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [justLogged, setJustLogged] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/log/recent")
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => setRecent(Array.isArray(data) ? data : []))
      .catch(() => setRecent([]));
  }, []);

  const relog = async (food: RecentFood) => {
    setBusy(food.nutritionRecordId);
    setInlineError("");
    try {
      const res = await fetch("/api/log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nutritionRecordId: food.nutritionRecordId,
          servings: food.servings,
          mealType: food.mealType,
          loggedDate: date,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to log food");
      }
      trackEvent("Log_Food", { meal_type: food.mealType, method: "recent" });
      setJustLogged(food.nutritionRecordId);
      setTimeout(() => setJustLogged(null), 1500);
      await afterLog();
    } catch (err) {
      reportError(err instanceof Error ? err.message : "Failed to log food");
    } finally {
      setBusy(null);
    }
  };

  const copyPreviousDay = async () => {
    setBusy("copy");
    try {
      const res = await fetch("/api/log/copy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fromDate: addDays(date, -1), toDate: date }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to copy entries");
      if (data.copied === 0) {
        reportError("Nothing was logged the previous day.");
        return;
      }
      trackEvent("Copy_Day", { entries: data.copied });
      await afterLog();
    } catch (err) {
      reportError(err instanceof Error ? err.message : "Failed to copy entries");
    } finally {
      setBusy(null);
    }
  };

  if (recent.length === 0) return null;

  return (
    <div class="bg-white border border-gray-200 rounded-lg p-4">
      <div class="flex items-center justify-between mb-3">
        <h3 class="text-sm font-semibold text-gray-900">Log again</h3>
        {!hasEntries && (
          <button
            type="button"
            onClick={copyPreviousDay}
            disabled={busy !== null}
            class="text-sm font-medium text-primary-600 hover:text-primary-700 disabled:opacity-50"
          >
            {busy === "copy" ? "Copying…" : "Copy previous day"}
          </button>
        )}
      </div>
      {inlineError && <p class="text-sm text-red-600 mb-2">{inlineError}</p>}
      <div class="flex flex-wrap gap-2">
        {recent.map((food) => (
          <button
            key={food.nutritionRecordId}
            type="button"
            onClick={() => relog(food)}
            disabled={busy !== null}
            title={`${food.servings} serving${food.servings === 1 ? "" : "s"} · ${food.mealType}`}
            class={`inline-flex items-center gap-1.5 max-w-full px-3 py-2 rounded-full border text-sm transition-colors disabled:opacity-50 ${
              justLogged === food.nutritionRecordId
                ? "bg-primary-600 border-primary-600 text-white"
                : "bg-gray-50 border-gray-200 text-gray-800 hover:border-primary-400 hover:bg-primary-50"
            }`}
          >
            <span aria-hidden="true">
              {justLogged === food.nutritionRecordId ? "✓" : "+"}
            </span>
            <span class="truncate max-w-[12rem]">{food.name}</span>
            <span class="text-xs opacity-70 whitespace-nowrap">
              {Math.round(food.calories * food.servings)} cal
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
