import { useEffect, useState } from "react";
import {
  ArrowRight,
  Bot,
  CandlestickChart,
  KeyRound,
  Layers3,
  Loader2,
  LogIn,
  Radar,
  ShieldCheck,
  Sparkles,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import heroImage from "@/assets/robot-trader-hero.jpg";
import scene02 from "@/assets/trading-scene-02.jpg";
import scene03 from "@/assets/trading-scene-03.jpg";
import scene04 from "@/assets/trading-scene-04.jpg";
import scene05 from "@/assets/trading-scene-05.jpg";
import scene06 from "@/assets/trading-scene-06.jpg";
import scene07 from "@/assets/trading-scene-07.jpg";
import scene08 from "@/assets/trading-scene-08.jpg";
import scene09 from "@/assets/trading-scene-09.jpg";
import scene10 from "@/assets/trading-scene-10.jpg";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { buildOAuthUrl } from "@/lib/deriv/oauth";
import { primeAudio } from "@/lib/deriv/sound";
import { useDeriv } from "@/lib/deriv/DerivProvider";

const CAPABILITIES = [
  {
    icon: Radar,
    step: "01",
    title: "Read the market",
    description: "Live tick pressure, digit behavior and volatility signals are analyzed in real time.",
  },
  {
    icon: Bot,
    step: "02",
    title: "Choose the edge",
    description: "Purpose-built bots select the strongest setup across digit and direction contracts.",
  },
  {
    icon: ShieldCheck,
    step: "03",
    title: "Control the run",
    description: "Stake, stop-loss and take-profit controls stay visible while automation executes.",
  },
];

const HERO_SCENES = [heroImage, scene02, scene03, scene04, scene05, scene06, scene07, scene08, scene09, scene10];

export function Landing() {
  const [redirecting, setRedirecting] = useState<false | "login" | "signup">(false);
  const [tokenOpen, setTokenOpen] = useState(false);
  const [token, setToken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [scene, setScene] = useState(0);
  const { loginWithToken, status } = useDeriv();

  useEffect(() => {
    if (status === "connected") setTokenOpen(false);
  }, [status]);

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reduced.matches) return;
    const id = window.setInterval(() => setScene((current) => (current + 1) % HERO_SCENES.length), 5_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const nextImage = new Image();
    nextImage.src = HERO_SCENES[(scene + 1) % HERO_SCENES.length];
  }, [scene]);

  const go = async (mode: "login" | "signup") => {
    try {
      primeAudio();
      setRedirecting(mode);
      const url = await buildOAuthUrl({ signup: mode === "signup" });
      window.location.href = url;
    } catch {
      setRedirecting(false);
      toast.error("Could not start Deriv login");
    }
  };

  const submitToken = async () => {
    const clean = token.trim();
    if (clean.length < 8) {
      toast.error("Paste a valid Deriv API token or pat_… token");
      return;
    }
    setSubmitting(true);
    try {
      primeAudio();
      await loginWithToken(clean);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen overflow-hidden bg-background text-foreground">
      <section className="relative min-h-[92svh] overflow-hidden border-b border-border">
        {HERO_SCENES.map((image, index) => (
          <img
            key={image}
            src={image}
            alt={index === scene ? "Futuristic automated trading system with dimensional candlestick charts" : ""}
            width={1536}
            height={1024}
            loading={index < 2 ? "eager" : "lazy"}
            aria-hidden={index !== scene}
            className={`landing-scene absolute inset-0 h-full w-full object-cover object-[67%_center] ${index === scene ? "landing-scene-active" : ""}`}
          />
        ))}
        <div className="landing-hero-shade absolute inset-0" />
        <div className="landing-market-grid absolute inset-0 opacity-25" />

        <header className="relative z-10 mx-auto flex w-full max-w-7xl items-center justify-between px-4 py-5 sm:px-8 lg:px-12">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-md border border-info/30 bg-background/55 text-info backdrop-blur-md">
              <Zap className="h-4 w-4" />
            </span>
            <div>
              <p className="text-sm font-bold uppercase tracking-[0.14em]">elitetrader Pro</p>
              <p className="font-mono text-[9px] uppercase tracking-[0.2em] text-muted-foreground">Automation terminal</p>
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void go("login")}
            disabled={!!redirecting}
            className="border-foreground/20 bg-background/35 backdrop-blur-md"
          >
            {redirecting === "login" ? <Loader2 className="animate-spin" /> : <LogIn />}
            <span className="hidden sm:inline">Sign in</span>
          </Button>
        </header>

        <main className="landing-hero-content relative z-10 mx-auto flex min-h-[calc(92svh-80px)] w-full max-w-7xl items-center px-4 pb-16 sm:px-8 lg:px-12">
          <div className="max-w-2xl py-16 sm:py-24">
            <div className="mb-6 flex items-center gap-3 font-mono text-[10px] uppercase tracking-[0.18em] text-info">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rise opacity-70" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-rise" />
              </span>
              Market intelligence online
            </div>
            <h1 className="max-w-xl text-balance text-5xl font-bold leading-[0.98] sm:text-7xl lg:text-8xl">
              Trade the signal. <span className="text-info">Not the noise.</span>
            </h1>
            <p className="mt-6 max-w-xl text-base leading-7 text-muted-foreground sm:text-lg">
              elitetrader Pro turns live Deriv market movement into clear signals,
              automated strategies and controlled execution from one focused workspace.
            </p>

            <div className="mt-9 flex max-w-xl flex-col gap-3 sm:flex-row sm:flex-wrap">
              <Button size="lg" onClick={() => void go("login")} disabled={!!redirecting} className="min-w-48">
                {redirecting === "login" ? (
                  <><Loader2 className="animate-spin" /> Connecting…</>
                ) : (
                  <>Login with Deriv <ArrowRight /></>
                )}
              </Button>
              <Button
                size="lg"
                variant="outline"
                onClick={() => window.open("https://partner-tracking.deriv.com/click?a=9667&o=1&c=3&link_id=1", "_blank", "noopener,noreferrer")}
                className="border-foreground/20 bg-background/40 backdrop-blur-md"
              >
                Create account
              </Button>
              <Button size="lg" variant="ghost" onClick={() => setTokenOpen(true)} className="text-muted-foreground hover:text-foreground">
                <KeyRound /> API token
              </Button>
            </div>

            <div className="mt-12 grid max-w-xl grid-cols-3 border-y border-foreground/10 bg-background/20 backdrop-blur-sm">
              {[
                ["16+", "Trading tools"],
                ["24/7", "Market scan"],
                ["10+", "Volatility markets"],
              ].map(([value, label]) => (
                <div key={label} className="border-r border-foreground/10 px-3 py-4 last:border-r-0 sm:px-5">
                  <p className="font-mono text-lg font-bold text-foreground sm:text-xl">{value}</p>
                  <p className="mt-1 text-[9px] uppercase tracking-[0.12em] text-muted-foreground sm:text-[10px]">{label}</p>
                </div>
              ))}
            </div>
          </div>
        </main>

        <div className="pointer-events-none absolute bottom-5 right-5 z-10 hidden items-center gap-2 font-mono text-[9px] uppercase tracking-[0.18em] text-muted-foreground md:flex">
          <CandlestickChart className="h-4 w-4 text-rise" /> Dimensional market engine
        </div>
        <div className="absolute bottom-5 left-4 z-10 flex gap-1.5 sm:left-8 lg:left-12" aria-label={`Market scene ${scene + 1} of ${HERO_SCENES.length}`}>
          {HERO_SCENES.map((_, index) => (
            <span key={index} className={`h-1 rounded-full transition-all duration-500 ${index === scene ? "w-6 bg-info" : "w-1.5 bg-foreground/25"}`} />
          ))}
        </div>
      </section>

      <section className="border-b border-border bg-card/45 px-4 py-16 sm:px-8 sm:py-24">
        <div className="mx-auto max-w-7xl">
          <div className="grid gap-8 lg:grid-cols-[0.75fr_1.25fr] lg:gap-16">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-rise">One continuous flow</p>
              <h2 className="mt-4 max-w-md text-3xl font-semibold leading-tight sm:text-5xl">From market movement to measured execution.</h2>
              <p className="mt-5 max-w-md text-sm leading-6 text-muted-foreground">
                Less clutter, faster decisions. Every tool is organized around the next action that matters.
              </p>
            </div>
            <div className="grid gap-px overflow-hidden rounded-md border border-border bg-border md:grid-cols-3">
              {CAPABILITIES.map(({ icon: Icon, step, title, description }) => (
                <article key={title} className="min-h-56 bg-card p-6">
                  <div className="flex items-center justify-between">
                    <Icon className="h-5 w-5 text-info" />
                    <span className="font-mono text-[10px] text-muted-foreground">{step}</span>
                  </div>
                  <h3 className="mt-12 text-lg font-semibold">{title}</h3>
                  <p className="mt-3 text-sm leading-6 text-muted-foreground">{description}</p>
                </article>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="px-4 py-14 sm:px-8">
        <div className="mx-auto flex max-w-7xl flex-col gap-6 border-b border-border pb-14 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="flex items-center gap-2 text-info"><Layers3 className="h-4 w-4" /><span className="font-mono text-[10px] uppercase tracking-[0.2em]">Your complete trading desk</span></div>
            <h2 className="mt-4 max-w-xl text-2xl font-semibold sm:text-4xl">Bots, bulk execution, AI scanning, copy trading and risk controls.</h2>
          </div>
          <Button size="lg" onClick={() => void go("login")} disabled={!!redirecting}>
            <Sparkles /> Open elitetrader Pro
          </Button>
        </div>
      </section>

      <Dialog open={tokenOpen} onOpenChange={setTokenOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><KeyRound className="h-4 w-4 text-primary" /> Login with API token</DialogTitle>
            <DialogDescription>Use a Deriv Personal Access Token (pat_…) with Trade scope.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="deriv-api-token">API token</Label>
            <Input
              id="deriv-api-token"
              autoComplete="off"
              spellCheck={false}
              placeholder="pat_…"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") void submitToken(); }}
              className="font-mono"
            />
            <p className="text-xs text-muted-foreground">Your token is stored only in this browser.</p>
          </div>
          <DialogFooter>
            <Button onClick={() => void submitToken()} disabled={submitting || status === "connecting"} className="w-full">
              {submitting || status === "connecting" ? <><Loader2 className="animate-spin" /> Logging in…</> : <><LogIn /> Log in</>}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <section className="border-t border-border bg-card px-4 py-8 sm:px-8">
        <div className="mx-auto max-w-4xl">
          <h3 className="mb-3 text-sm font-semibold uppercase tracking-[0.12em]">Terms &amp; Conditions</h3>
          <div className="space-y-3 text-xs leading-relaxed text-muted-foreground">
            <p>By logging into elitetrader Pro you agree to the following binding terms. Your login credentials are personal and non-transferable.</p>
            <p className="border-l-2 border-fall bg-fall/5 px-4 py-3 text-foreground">
              <span className="font-bold text-fall">Login sharing &amp; fraud policy:</span>{" "}
              Sharing your login with any third party — even after paying — or creating any scam-like feature, resale, or impersonation using elitetrader Pro will result in a <span className="font-bold">USD 20,000 fine</span> and <span className="font-bold">4 years of imprisonment</span>, enforceable through the Directorate of Criminal Investigations (DCI) and applicable cyber-crime and consumer-protection laws of the Republic of Kenya.
            </p>
            <p>All trading activity carries risk of financial loss. elitetrader Pro provides automation tools only and is not a licensed financial advisor. You are solely responsible for your trades and account activity.</p>
          </div>
        </div>
      </section>

      <footer className="border-t border-border bg-card px-4 py-5 text-center text-xs text-muted-foreground">
        © {new Date().getFullYear()} elitetrader Pro. Trading involves risk.
      </footer>
    </div>
  );
}