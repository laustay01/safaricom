import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ExternalLink, Loader2, Puzzle, RefreshCw, X } from "lucide-react";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { Button } from "@/components/ui/button";

/**
 * Full bot builder (Blockly blocks, quick strategies, run panel), built from the
 * copy in /dbot into public/dbot and served by elitetrader itself.
 *
 * Because it is on elitetrader's own origin it shares elitetrader's Deriv session:
 * the builder's embedded mode reads the signed-in token from localStorage, so
 * bots run on the account that is active here, with no second login. It never
 * logs in or out by itself; when it needs a new login it posts
 * `DBOT_LOGIN_REQUIRED` to this page.
 */
const BUILDER_URL = "/dbot/index.html";

export function DerivBotPanel() {
  const { account } = useDeriv();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [loginNeeded, setLoginNeeded] = useState(false);

  // The builder asks for a login when Deriv rejects the session (e.g. it expired).
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.source !== iframeRef.current?.contentWindow) return;
      if ((event.data as { type?: string } | null)?.type === "DBOT_LOGIN_REQUIRED") setLoginNeeded(true);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const reload = useCallback(() => {
    setLoginNeeded(false);
    setIsLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  return (
    <div className="flex h-full min-h-[560px] w-full flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-card/80 px-3 py-1.5 backdrop-blur">
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
          <Puzzle className="h-3.5 w-3.5 shrink-0 text-info" /> Deriv Bot
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={reload}
            title="Reload the bot builder"
            className="h-7 gap-1 px-2 text-[11px] text-muted-foreground"
          >
            <RefreshCw className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Reload</span>
          </Button>
          <a
            href={BUILDER_URL}
            target="_blank"
            rel="noopener noreferrer"
            title="Open the bot builder in a new tab (same account)"
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <ExternalLink className="h-3.5 w-3.5" /> <span className="hidden sm:inline">New tab</span>
          </a>
        </div>
      </div>

      {loginNeeded && (
        <div className="flex items-start gap-2 border-b border-warning/40 bg-warning/10 px-3 py-2">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
          <p className="min-w-0 flex-1 text-[11px] leading-snug text-foreground">
            Deriv no longer accepts this session, so the bot builder can't trade. Sign out and sign in
            again in elitetrader, then press Reload.
          </p>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 w-6 shrink-0 p-0 text-muted-foreground"
            onClick={() => setLoginNeeded(false)}
            title="Hide"
            aria-label="Hide message"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {isLoading && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-card/95 backdrop-blur">
            <Loader2 className="h-8 w-8 animate-spin text-info" />
            <p className="text-sm font-medium text-muted-foreground">Loading bot builder…</p>
          </div>
        )}
        <iframe
          ref={iframeRef}
          key={reloadKey}
          title="Deriv Bot builder"
          src={BUILDER_URL}
          className="h-full w-full border-0"
          allow="clipboard-read; clipboard-write; fullscreen"
          onLoad={() => setIsLoading(false)}
        />
      </div>
    </div>
  );
}
