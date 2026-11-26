import { Card } from "./ui/index.ts";
import BillingActions from "../islands/BillingActions.tsx";

interface UpgradePromptProps {
  message: string;
  /** Funnel label for the feature that hit the paywall. */
  feature: string;
}

/**
 * In-place upgrade card for when an AI action is refused. Checkout starts
 * right here — no detour through /account.
 */
export default function UpgradePrompt({ message, feature }: UpgradePromptProps) {
  return (
    <Card>
      <div class="text-center">
        <span class="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold bg-primary-100 text-primary-800 mb-3">
          PRO
        </span>
        <h3 class="text-lg font-semibold text-gray-900 mb-1">
          Keep scanning with MacroScope Pro
        </h3>
        <p class="text-sm text-gray-600 max-w-md mx-auto mb-2">{message}</p>
        <p class="text-sm text-gray-600 max-w-md mx-auto mb-5">
          Pro adds unlimited label scans, snap-a-meal photo logging, the AI macro
          coach and full trend history.
        </p>
      </div>
      <BillingActions isPro={false} source={feature} />
      <p class="text-xs text-gray-500 text-center mt-4">
        Have a barcode?{" "}
        <a href="/upc" class="text-primary-600 hover:text-primary-700">
          Barcode lookup is always free.
        </a>
      </p>
    </Card>
  );
}
