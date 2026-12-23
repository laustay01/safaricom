import { useEffect, useState } from "react";
import { Download, X, Share, Plus, Smartphone } from "lucide-react";

type BIPEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

const DISMISS_KEY = "dfp-install-dismissed-at";
const DISMISS_MS = 1000 * 60 * 60 * 24 * 3; // 3 days

function isStandalone() {
  if (typeof window === "undefined") return false;
  const mm = window.matchMedia?.("(display-mode: standalone)").matches;
  // iOS Safari
  const ios = (window.navigator as unknown as { standalone?: boolean }).standalone;
  return Boolean(mm || ios);
}

function detectPlatform(): "ios" | "android" | "desktop" {
  if (typeof navigator === "undefined") return "desktop";
  const ua = navigator.userAgent || "";
  if (/iphone|ipad|ipod/i.test(ua)) return "ios";
  if (/android/i.test(ua)) return "android";
  return "desktop";
}

export function InstallAppPrompt() {
  const [deferred, setDeferred] = useState<BIPEvent | null>(null);
  const [open, setOpen] = useState(false);
  const [platform, setPlatform] = useState<"ios" | "android" | "desktop">("desktop");

  useEffect(() => {
    if (typeof window === "undefined") return;
    setPlatform(detectPlatform());
    if (isStandalone()) return;

    const dismissedAt = Number(localStorage.getItem(DISMISS_KEY) || "0");
    const recentlyDismissed = dismissedAt && Date.now() - dismissedAt < DISMISS_MS;

    const onBIP = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BIPEvent);
      if (!recentlyDismissed) setOpen(true);
    };
    window.addEventListener("beforeinstallprompt", onBIP);

    const onInstalled = () => {
      setOpen(false);
      setDeferred(null);
    };
    window.addEventListener("appinstalled", onInstalled);

    // iOS never fires beforeinstallprompt — surface the instructions popup
    // ourselves after a short delay so users can add to home screen.
    let timer: number | undefined;
    if (!recentlyDismissed && detectPlatform() === "ios") {
      timer = window.setTimeout(() => setOpen(true), 2500);
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", onBIP);
      window.removeEventListener("appinstalled", onInstalled);
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  const dismiss = () => {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
    setOpen(false);
  };

  const install = async () => {
    if (!deferred) return;
    try {
      await deferred.prompt();
      const { outcome } = await deferred.userChoice;
      if (outcome === "accepted") setOpen(false);
      else dismiss();
      setDeferred(null);
    } catch {
      // user cancelled or browser blocked
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-x-0 bottom-0 z-[100] flex justify-center px-3 pb-3 sm:pb-6">
      <div className="run-popup w-full max-w-md rounded-2xl border border-border bg-card p-4 shadow-2xl">
        <div className="flex items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-info/15 text-info">
            <Smartphone className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-sm font-semibold text-foreground">Install elitetrader Pro</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Add the app to your device for a full-screen, faster experience.
                </p>
              </div>
              <button
                onClick={dismiss}
                aria-label="Dismiss"
                className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {platform === "ios" ? (
              <ol className="mt-3 space-y-1.5 text-xs text-muted-foreground">
                <li className="flex items-center gap-2">
                  <Share className="h-3.5 w-3.5 text-info" />
                  Tap the <span className="font-semibold text-foreground">Share</span> button in Safari.
                </li>
                <li className="flex items-center gap-2">
                  <Plus className="h-3.5 w-3.5 text-info" />
                  Choose <span className="font-semibold text-foreground">Add to Home Screen</span>.
                </li>
              </ol>
            ) : deferred ? (
              <div className="mt-3 flex gap-2">
                <button
                  onClick={install}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-info px-3 py-2 text-xs font-semibold text-info-foreground hover:opacity-90"
                >
                  <Download className="h-4 w-4" /> Install app
                </button>
                <button
                  onClick={dismiss}
                  className="rounded-lg border border-border px-3 py-2 text-xs font-semibold text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  Not now
                </button>
              </div>
            ) : (
              <p className="mt-3 text-xs text-muted-foreground">
                Open your browser menu and tap <span className="font-semibold text-foreground">Install app</span> or
                <span className="font-semibold text-foreground"> Add to Home screen</span>.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default InstallAppPrompt;