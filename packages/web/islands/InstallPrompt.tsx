import { useEffect, useState } from "preact/hooks";
import { trackEvent } from "../utils/analytics.ts";

const DISMISS_KEY = "ms_install_dismissed";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/**
 * Nudge mobile users to put MacroScope on their home screen — a web app
 * without an icon gets forgotten within days. Android/Chrome gets a native
 * install button; iOS Safari gets the Share → Add to Home Screen hint.
 * Hidden when already installed or dismissed.
 */
export default function InstallPrompt() {
  const [mode, setMode] = useState<"android" | "ios" | null>(null);
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    const standalone = globalThis.matchMedia?.("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (standalone || localStorage.getItem(DISMISS_KEY)) return;

    const ua = navigator.userAgent;
    const isIos = /iphone|ipad|ipod/i.test(ua) && !/crios|fxios/i.test(ua);
    if (isIos) setMode("ios");

    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
      setMode("android");
    };
    globalThis.addEventListener("beforeinstallprompt", onPrompt);
    return () => globalThis.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  const dismiss = () => {
    localStorage.setItem(DISMISS_KEY, "1");
    setMode(null);
  };

  const install = async () => {
    if (!deferred) return;
    await deferred.prompt();
    const { outcome } = await deferred.userChoice;
    trackEvent("Install_App", { outcome });
    dismiss();
  };

  if (!mode) return null;

  return (
    <div class="flex items-center justify-between gap-3 bg-white border border-gray-200 rounded-lg px-4 py-3 mb-6">
      <p class="text-sm text-gray-700">
        {mode === "android"
          ? "Add MacroScope to your home screen for one-tap logging."
          : (
            <>
              Add MacroScope to your home screen: tap <strong>Share</strong>, then{" "}
              <strong>Add to Home Screen</strong>.
            </>
          )}
      </p>
      <div class="flex items-center gap-3 shrink-0">
        {mode === "android" && (
          <button
            type="button"
            onClick={install}
            class="text-sm font-medium text-white bg-primary-600 hover:bg-primary-700 rounded-md px-3 py-1.5"
          >
            Install
          </button>
        )}
        <button
          type="button"
          onClick={dismiss}
          class="text-sm text-gray-500 hover:text-gray-700"
          aria-label="Dismiss"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
