import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import {
  Bot,
  Loader2,
  Mic,
  MicOff,
  Play,
  Send,
  Sparkles,
  Square,
  Trash2,
  User,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { generateTradingStrategy } from "@/lib/ai/strategy.functions";
import type { AiStrategy, AiStrategyStep } from "@/lib/ai/strategy.functions";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { useBotLimits } from "@/lib/deriv/BotLimits";
import { NumberInput } from "@/components/trading/NumberInput";
import type { TradeDirection } from "@/lib/deriv/types";

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

const EXAMPLES = [
  "Trade Over 2 with a recovery of Over 4 and a martingale of 1",
  "Start on Over/Under, after a loss switch to Even/Odd, after another loss go Rise/Fall",
  "Differs 7 on R_100, 1 tick, stake 1, martingale 2, take profit 10, stop loss 5",
];

const stepLabel = (s: AiStrategyStep) =>
  s.label || `${s.contractType}${s.barrier !== null ? ` ${s.barrier}` : ""}`;

export function AskAiTrade() {
  const {
    status,
    currentSymbol,
    symbols,
    selectSymbol,
    setConfig,
    bulkTrade,
    lastSettlement,
    sessionPnL,
  } = useDeriv();
  const { halted, stopToken } = useBotLimits();
  const connected = status === "connected";
  const ask = useServerFn(generateTradingStrategy);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: "assistant",
      content:
        "**Describe the strategy you want me to trade.**\n\nTell me the entry, the recovery legs after a loss, the martingale, the stake and (optionally) the market — for example *\"trade Over 2, recover with Over 4, martingale of 1\"*. I will build the ladder and you can run it straight away.",
    },
  ]);
  const [input, setInput] = useState("");
  const [thinking, setThinking] = useState(false);
  const [strategy, setStrategy] = useState<AiStrategy | null>(null);
  const [listening, setListening] = useState(false);

  // Engine state
  const [running, setRunning] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [fired, setFired] = useState(0);
  const [log, setLog] = useState<string[]>([]);
  const runningRef = useRef(false);
  const stepRef = useRef(0);
  const awaitingRef = useRef(false);
  const startPnLRef = useRef(0);
  const settleTsRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  const strategyRef = useRef<AiStrategy | null>(null);
  strategyRef.current = strategy;

  const pushLog = useCallback((line: string) => {
    setLog((l) => [`${new Date().toLocaleTimeString()} · ${line}`, ...l].slice(0, 60));
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, thinking]);

  /* ---------------------------- chat ---------------------------- */

  const send = async (raw?: string) => {
    const text = (raw ?? input).trim();
    if (!text || thinking) return;
    const next: ChatMessage[] = [...messages, { role: "user", content: text }];
    setMessages(next);
    setInput("");
    setThinking(true);
    try {
      const res = await ask({
        data: { accessToken: (() => { try { return window.localStorage.getItem("deriv_api_token") || ""; } catch { return ""; } })(), messages: next.filter((m) => m.role !== "assistant" || m.content).slice(-20) },
      });
      setMessages((m) => [...m, { role: "assistant", content: res.reply }]);
      if (res.strategy) {
        setStrategy(res.strategy);
        setStepIndex(0);
        stepRef.current = 0;
        pushLog(`Strategy ready: ${res.strategy.name} (${res.strategy.steps.length} steps)`);
        toast.success("Strategy built — press Run to trade it");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "AI request failed";
      setMessages((m) => [
        ...m,
        { role: "assistant", content: `⚠️ ${msg}. Please try again.` },
      ]);
      toast.error(msg);
    } finally {
      setThinking(false);
    }
  };

  /* ------------------------ transcription ------------------------ */

  const toggleMic = () => {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: new () => any;
      webkitSpeechRecognition?: new () => any;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) {
      toast.error("Voice transcription is not supported in this browser");
      return;
    }
    const rec = new Ctor();
    rec.lang = "en-US";
    rec.continuous = true;
    rec.interimResults = true;
    let base = input ? `${input} ` : "";
    rec.onresult = (event: any) => {
      let finalText = "";
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const r = event.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      if (finalText) base += `${finalText} `;
      setInput((base + interim).replace(/\s+/g, " ").trimStart());
    };
    rec.onerror = () => {
      setListening(false);
      toast.error("Microphone error — check permissions");
    };
    rec.onend = () => setListening(false);
    rec.start();
    recognitionRef.current = rec;
    setListening(true);
  };

  useEffect(() => () => recognitionRef.current?.stop(), []);

  /* --------------------------- engine --------------------------- */

  const applyStep = useCallback(
    (s: AiStrategyStep, stake: number, durationTicks: number) => {
      const patch: Record<string, unknown> = {
        stake: Math.max(0.35, Number(stake.toFixed(2))),
        durationTicks,
        durationUnit: "t",
        useMartingale: false,
      };
      switch (s.contractType) {
        case "CALL":
        case "PUT":
          patch['marketMode'] = "risefall";
          break;
        case "DIGITEVEN":
        case "DIGITODD":
          patch['marketMode'] = "evenodd";
          break;
        case "DIGITOVER":
          patch['marketMode'] = "overunder";
          patch['overBarrier'] = s.barrier ?? 0;
          break;
        case "DIGITUNDER":
          patch['marketMode'] = "overunder";
          patch['underBarrier'] = s.barrier ?? 9;
          break;
        case "DIGITMATCH":
        case "DIGITDIFF":
          patch['marketMode'] = "matchesdiffers";
          patch['matchDigit'] = s.barrier ?? 0;
          break;
      }
      setConfig(patch as never);
    },
    [setConfig],
  );

  const fireStep = useCallback(
    (index: number) => {
      const strat = strategyRef.current;
      if (!strat) return;
      const step = strat.steps[Math.min(index, strat.steps.length - 1)];
      if (!step) return;
      const extra =
        index >= strat.steps.length
          ? Math.pow(strat.martingaleMultiplier, index - strat.steps.length + 1)
          : 1;
      const stake = strat.baseStake * step.stakeMultiplier * extra;
      applyStep(step, stake, strat.durationTicks);
      awaitingRef.current = true;
      setFired((f) => f + 1);
      pushLog(`Step ${index + 1}: ${stepLabel(step)} · stake ${stake.toFixed(2)}`);
      // Let the config patch land before the buy is composed.
      setTimeout(() => bulkTrade(step.contractType as TradeDirection, 1), 60);
    },
    [applyStep, bulkTrade, pushLog],
  );

  const stop = useCallback(
    (reason?: string) => {
      runningRef.current = false;
      awaitingRef.current = false;
      setRunning(false);
      if (reason) pushLog(reason);
    },
    [pushLog],
  );

  const start = () => {
    if (!strategy) return;
    if (!connected) {
      toast.error("Connect your account first");
      return;
    }
    if (halted) return;
    if (strategy.symbol && strategy.symbol !== currentSymbol) {
      if (symbols.some((s) => s.symbol === strategy.symbol)) {
        selectSymbol(strategy.symbol);
        pushLog(`Market switched to ${strategy.symbol}`);
      }
    }
    startPnLRef.current = sessionPnL;
    settleTsRef.current = lastSettlement?.ts ?? 0;
    stepRef.current = 0;
    setStepIndex(0);
    setFired(0);
    runningRef.current = true;
    setRunning(true);
    pushLog(`Running "${strategy.name}"`);
    fireStep(0);
  };

  // Ladder advance / reset on each settlement.
  useEffect(() => {
    if (!lastSettlement) return;
    if (lastSettlement.ts === settleTsRef.current) return;
    settleTsRef.current = lastSettlement.ts;
    if (!runningRef.current || !awaitingRef.current) return;
    awaitingRef.current = false;
    const strat = strategyRef.current;
    if (!strat) return;

    if (lastSettlement.won) {
      pushLog(`Win +${lastSettlement.profit.toFixed(2)}`);
      const next = strat.resetOnWin ? 0 : stepRef.current + 1;
      stepRef.current = next;
    } else {
      pushLog(`Loss ${lastSettlement.profit.toFixed(2)} — moving to recovery`);
      stepRef.current += 1;
    }
    setStepIndex(stepRef.current);
    setTimeout(() => {
      if (runningRef.current) fireStep(stepRef.current);
    }, 400);
  }, [lastSettlement, fireStep, pushLog]);

  // Local take-profit / stop-loss.
  useEffect(() => {
    if (!runningRef.current || !strategy) return;
    const delta = sessionPnL - startPnLRef.current;
    if (strategy.takeProfit > 0 && delta >= strategy.takeProfit) {
      stop(`Take profit hit (+${delta.toFixed(2)}) — stopped`);
    } else if (strategy.stopLoss > 0 && delta <= -strategy.stopLoss) {
      stop(`Stop loss hit (${delta.toFixed(2)}) — stopped`);
    }
  }, [sessionPnL, strategy, stop]);

  // Global governor.
  useEffect(() => {
    if (stopToken > 0) stop("Global limit reached — stopped");
  }, [stopToken, stop]);

  const currentStep = useMemo(() => {
    if (!strategy) return null;
    return strategy.steps[Math.min(stepIndex, strategy.steps.length - 1)] ?? null;
  }, [strategy, stepIndex]);

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
      {/* Chat */}
      <div
        className="flex min-h-[520px] flex-col rounded-xl border border-border p-3 sm:p-4"
        style={{ background: "var(--gradient-panel)" }}
      >
        <div className="mb-3 flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-info/15 text-info">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="flex-1">
            <h2 className="text-sm font-bold text-foreground">Ask AI to Trade</h2>
            <p className="text-[11px] text-muted-foreground">
              Describe your strategy — the bot builds it and trades it live
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 gap-1 text-xs"
            onClick={() => {
              setMessages(messages.slice(0, 1));
              setStrategy(null);
              stop();
              setLog([]);
            }}
          >
            <Trash2 className="h-3.5 w-3.5" /> Clear
          </Button>
        </div>

        <div
          ref={scrollRef}
          className="mb-3 flex-1 space-y-3 overflow-y-auto rounded-lg border border-border bg-secondary/25 p-3"
        >
          {messages.map((m, i) => (
            <div key={i} className="flex gap-2">
              <div
                className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                  m.role === "user" ? "bg-secondary text-foreground" : "bg-info/15 text-info"
                }`}
              >
                {m.role === "user" ? <User className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}
              </div>
              <div className="prose prose-sm max-w-none flex-1 break-words text-sm text-foreground prose-headings:text-foreground prose-strong:text-foreground prose-code:text-info prose-li:marker:text-muted-foreground dark:prose-invert">
                <ReactMarkdown>{m.content}</ReactMarkdown>
              </div>
            </div>
          ))}
          {thinking && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Building your strategy…
            </div>
          )}
        </div>

        <div className="mb-2 flex flex-wrap gap-1.5">
          {EXAMPLES.map((e) => (
            <button
              key={e}
              type="button"
              onClick={() => void send(e)}
              className="rounded-full border border-border px-2.5 py-1 text-[11px] text-muted-foreground transition hover:border-info hover:text-foreground"
            >
              {e}
            </button>
          ))}
        </div>

        <div className="flex items-end gap-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
            placeholder="e.g. Trade Over 2, recover with Over 4, martingale of 1, stake 1…"
            className="max-h-32 min-h-[44px] flex-1 resize-y rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground outline-none focus:border-info"
          />
          <Button
            type="button"
            variant={listening ? "destructive" : "secondary"}
            size="icon"
            className="h-11 w-11 shrink-0"
            onClick={toggleMic}
            title="Dictate your strategy"
          >
            {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
          </Button>
          <Button
            type="button"
            className="h-11 shrink-0 gap-1.5"
            disabled={thinking || !input.trim()}
            onClick={() => void send()}
          >
            <Send className="h-4 w-4" /> Send
          </Button>
        </div>
        {listening && (
          <p className="mt-1.5 text-[11px] text-info">Listening… speak your strategy, then press Send.</p>
        )}
      </div>

      {/* Strategy + engine */}
      <div
        className="rounded-xl border border-border p-3 sm:p-4"
        style={{ background: "var(--gradient-panel)" }}
      >
        <h3 className="mb-2 flex items-center gap-2 text-sm font-bold text-foreground">
          <Bot className="h-4 w-4 text-info" /> Strategy engine
        </h3>

        {!strategy ? (
          <p className="text-xs text-muted-foreground">
            No strategy loaded yet. Describe one in the chat and it appears here, ready to run.
          </p>
        ) : (
          <div className="space-y-3">
            <div className="rounded-lg border border-border bg-secondary/30 p-2.5">
              <p className="text-xs font-bold text-foreground">{strategy.name}</p>
              <p className="mt-1 text-[11px] text-muted-foreground">{strategy.explanation}</p>
            </div>

            <div className="space-y-1.5">
              {strategy.steps.map((s, i) => {
                const active = running && i === Math.min(stepIndex, strategy.steps.length - 1);
                return (
                  <div
                    key={i}
                    className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-[11px]"
                    style={{
                      borderColor: active ? "var(--info)" : "var(--border)",
                      background: active ? "color-mix(in oklab, var(--info) 12%, transparent)" : undefined,
                    }}
                  >
                    <span className="font-semibold text-foreground">
                      {i === 0 ? "Entry" : `Recovery ${i}`} · {stepLabel(s)}
                    </span>
                    <span className="font-mono text-muted-foreground">
                      ×{s.stakeMultiplier}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Base stake</Label>
                <NumberInput
                  min={0.35}
                  step={0.5}
                  value={strategy.baseStake}
                  onChange={(v) => setStrategy({ ...strategy, baseStake: v })}
                  className="h-9 font-mono"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Duration (ticks)</Label>
                <NumberInput
                  min={1}
                  max={10}
                  integer
                  value={strategy.durationTicks}
                  onChange={(v) => setStrategy({ ...strategy, durationTicks: v })}
                  className="h-9 font-mono"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Take profit</Label>
                <NumberInput
                  min={0}
                  value={strategy.takeProfit}
                  onChange={(v) => setStrategy({ ...strategy, takeProfit: v })}
                  className="h-9 font-mono"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Stop loss</Label>
                <NumberInput
                  min={0}
                  value={strategy.stopLoss}
                  onChange={(v) => setStrategy({ ...strategy, stopLoss: v })}
                  className="h-9 font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-secondary/30 p-2.5 text-[11px]">
              <span className="text-muted-foreground">Market</span>
              <span className="text-right font-mono text-foreground">
                {strategy.symbol ?? currentSymbol ?? "—"}
              </span>
              <span className="text-muted-foreground">Trades fired</span>
              <span className="text-right font-mono text-foreground">{fired}</span>
              <span className="text-muted-foreground">Current leg</span>
              <span className="text-right font-mono text-foreground">
                {currentStep ? stepLabel(currentStep) : "—"}
              </span>
            </div>

            <Button
              className="h-11 w-full gap-2 font-bold"
              disabled={!connected || halted}
              onClick={() => (running ? stop("Stopped by user") : start())}
              style={{
                background: running ? "var(--fall)" : "var(--rise)",
                color: "var(--background)",
              }}
            >
              {running ? <Square className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              {running ? "Stop strategy" : "Run strategy"}
            </Button>
          </div>
        )}

        {log.length > 0 && (
          <div className="mt-3 max-h-56 space-y-1 overflow-y-auto rounded-lg border border-border bg-secondary/25 p-2">
            {log.map((l, i) => (
              <p key={i} className="font-mono text-[10px] text-muted-foreground">
                {l}
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
