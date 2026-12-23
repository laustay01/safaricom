import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Activity, Maximize2, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ChartType, Tick } from "@/lib/deriv/types";
import { cn } from "@/lib/utils";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { useTradeSignals } from "@/lib/trading/tradeSignals";

type Timeframe =
  | { kind: "tick"; value: 1 | 2 | 3 | 5; label: string }
  | { kind: "minute"; value: 1 | 2 | 5 | 15; label: string };

interface Candle {
  epoch: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

interface Signal {
  index: number;
  side: "buy" | "sell" | "glean";
}

interface ViewState {
  visible: number;
  rightOffset: number;
}

const TIMEFRAMES: Timeframe[] = [
  { kind: "tick", value: 1, label: "1t" },
  { kind: "tick", value: 2, label: "2t" },
  { kind: "tick", value: 3, label: "3t" },
  { kind: "tick", value: 5, label: "5t" },
  { kind: "minute", value: 1, label: "1m" },
  { kind: "minute", value: 2, label: "2m" },
  { kind: "minute", value: 5, label: "5m" },
  { kind: "minute", value: 15, label: "15m" },
];

const MIN_VISIBLE = 12;
const DEFAULT_VISIBLE = 58;
const PRICE_GUTTER = 78;
const TIME_GUTTER = 30;
const PLOT_TOP = 18;

function timeframeKey(value: Timeframe) {
  return `${value.value}${value.kind === "tick" ? "t" : "m"}`;
}

function buildCandles(ticks: Tick[], timeframe: Timeframe): Candle[] {
  if (timeframe.kind === "tick") {
    const result: Candle[] = [];
    for (let index = 0; index < ticks.length; index += timeframe.value) {
      const group = ticks.slice(index, index + timeframe.value);
      if (!group.length) continue;
      const prices = group.map((tick) => tick.quote);
      result.push({
        epoch: group[0].epoch,
        open: prices[0],
        high: Math.max(...prices),
        low: Math.min(...prices),
        close: prices[prices.length - 1],
      });
    }
    return result;
  }

  const interval = timeframe.value * 60;
  const result: Candle[] = [];
  for (const tick of ticks) {
    const epoch = Math.floor(tick.epoch / interval) * interval;
    const current = result[result.length - 1];
    if (!current || current.epoch !== epoch) {
      result.push({ epoch, open: tick.quote, high: tick.quote, low: tick.quote, close: tick.quote });
    } else {
      current.high = Math.max(current.high, tick.quote);
      current.low = Math.min(current.low, tick.quote);
      current.close = tick.quote;
    }
  }
  return result;
}

function movingAverage(candles: Candle[], period: number) {
  return candles.map((_, index) => {
    if (index < period - 1) return null;
    const window = candles.slice(index - period + 1, index + 1);
    return window.reduce((sum, candle) => sum + candle.close, 0) / period;
  });
}

function buildSignals(candles: Candle[], fast: Array<number | null>, slow: Array<number | null>): Signal[] {
  const signals: Signal[] = [];
  let lastSignal = -5;
  for (let index = 1; index < candles.length; index += 1) {
    const fastNow = fast[index];
    const slowNow = slow[index];
    const fastBefore = fast[index - 1];
    const slowBefore = slow[index - 1];
    if (fastNow === null || slowNow === null || fastBefore === null || slowBefore === null) continue;
    const crossedUp = fastBefore <= slowBefore && fastNow > slowNow;
    const crossedDown = fastBefore >= slowBefore && fastNow < slowNow;
    const localLow = index > 1 && candles[index].low <= candles[index - 1].low && candles[index].close > candles[index].open;
    const localHigh = index > 1 && candles[index].high >= candles[index - 1].high && candles[index].close < candles[index].open;
    if (index - lastSignal < 3) continue;
    if (crossedUp) signals.push({ index, side: "buy" });
    else if (crossedDown) signals.push({ index, side: "sell" });
    else if ((fastNow > slowNow && localLow) || (fastNow < slowNow && localHigh)) signals.push({ index, side: "glean" });
    else continue;
    lastSignal = index;
  }
  return signals;
}

function pricePrecision(value: number) {
  const decimal = value.toFixed(6).replace(/0+$/, "").split(".")[1]?.length ?? 0;
  return Math.max(2, Math.min(5, decimal));
}

function formatTime(epoch: number, includeSeconds: boolean) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    ...(includeSeconds ? { second: "2-digit" } : {}),
    hour12: false,
  }).format(new Date(epoch * 1000));
}

function formatCountdown(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes.toString().padStart(2, "0")}:${(seconds % 60).toString().padStart(2, "0")}`;
}

function linePath(values: Array<number | null>, start: number, end: number, slot: number, yFor: (price: number) => number) {
  let path = "";
  for (let index = start; index < end; index += 1) {
    const value = values[index];
    if (value === null || value === undefined) continue;
    const point = `${slot * (index - start + 0.5)} ${yFor(value)}`;
    path += `${path ? " L" : "M"}${point}`;
  }
  return path;
}

interface Props {
  ticks: Tick[];
  chartType: ChartType;
  onChartTypeChange: (type: ChartType) => void;
}

export function ReefCandlestickChart({ ticks, chartType, onChartTypeChange }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const wheelHandlerRef = useRef<(event: WheelEvent) => void>(() => undefined);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const dragRef = useRef<{ x: number; offset: number } | null>(null);
  const pinchRef = useRef<{ distance: number; visible: number } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [timeframe, setTimeframe] = useState<Timeframe>(TIMEFRAMES[4]);
  const [view, setView] = useState<ViewState>({ visible: DEFAULT_VISIBLE, rightOffset: 0 });
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  const candles = useMemo(() => buildCandles(ticks, timeframe), [ticks, timeframe]);
  const fast = useMemo(() => movingAverage(candles, 9), [candles]);
  const slow = useMemo(() => movingAverage(candles, 21), [candles]);
  const { currentSymbol } = useDeriv();
  const tradeSignals = useTradeSignals();
  const baseSignals = useMemo(() => buildSignals(candles, fast, slow), [candles, fast, slow]);
  const tradeMarks = useMemo(() => {
    if (!candles.length) return [] as Array<Signal & { label: string; up: boolean }>;
    const out: Array<Signal & { label: string; up: boolean }> = [];
    for (const t of tradeSignals) {
      if (t.symbol !== currentSymbol) continue;
      let idx = -1;
      for (let i = candles.length - 1; i >= 0; i -= 1) if (candles[i].epoch <= t.epoch) { idx = i; break; }
      if (idx < 0) continue;
      out.push({ index: idx, side: t.side, label: t.label, up: t.side === "buy" });
    }
    return out;
  }, [tradeSignals, currentSymbol, candles]);
  const signals = baseSignals;
  const maxVisible = Math.max(MIN_VISIBLE, candles.length);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const update = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const clampView = useCallback((next: ViewState): ViewState => {
    const visible = Math.min(maxVisible, Math.max(MIN_VISIBLE, next.visible));
    return { visible, rightOffset: Math.min(Math.max(0, candles.length - visible), Math.max(0, next.rightOffset)) };
  }, [candles.length, maxVisible]);

  useEffect(() => setView((current) => clampView(current)), [clampView]);

  const setZoom = useCallback((factor: number, anchorRatio = 0.5) => {
    setView((current) => {
      const visible = Math.min(maxVisible, Math.max(MIN_VISIBLE, Math.round(current.visible * factor)));
      return clampView({ visible, rightOffset: current.rightOffset + (current.visible - visible) * (1 - anchorRatio) });
    });
  }, [clampView, maxVisible]);

  wheelHandlerRef.current = (event) => {
    event.preventDefault();
    const element = containerRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const anchor = Math.min(1, Math.max(0, (event.clientX - rect.left) / Math.max(1, rect.width - PRICE_GUTTER)));
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1);
    setZoom(Math.exp(delta * 0.0015), anchor);
  };

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const handler = (event: WheelEvent) => wheelHandlerRef.current(event);
    element.addEventListener("wheel", handler, { passive: false });
    return () => element.removeEventListener("wheel", handler);
  }, []);

  const resetView = useCallback(() => setView({ visible: Math.min(DEFAULT_VISIBLE, maxVisible), rightOffset: 0 }), [maxVisible]);

  const changeTimeframe = (value: Timeframe) => {
    setTimeframe(value);
    setView({ visible: DEFAULT_VISIBLE, rightOffset: 0 });
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointersRef.current.size === 1) dragRef.current = { x: event.clientX, offset: view.rightOffset };
    else if (pointersRef.current.size === 2) {
      const points = Array.from(pointersRef.current.values());
      pinchRef.current = { distance: Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y), visible: view.visible };
      dragRef.current = null;
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setCursor({ x: event.clientX - rect.left, y: event.clientY - rect.top });
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointersRef.current.size === 2 && pinchRef.current) {
      const points = Array.from(pointersRef.current.values());
      const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      if (distance > 0) setView((current) => clampView({ visible: Math.round((pinchRef.current?.visible ?? current.visible) * ((pinchRef.current?.distance ?? distance) / distance)), rightOffset: current.rightOffset }));
    } else if (dragRef.current && size.width > PRICE_GUTTER) {
      const moved = Math.round((event.clientX - dragRef.current.x) / ((size.width - PRICE_GUTTER) / Math.max(1, view.visible)));
      setView((current) => clampView({ ...current, rightOffset: (dragRef.current?.offset ?? current.rightOffset) - moved }));
    }
  };

  const endPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (pointersRef.current.size === 0) dragRef.current = null;
  };

  const { width, height } = size;
  const plotWidth = Math.max(0, width - PRICE_GUTTER);
  const plotHeight = Math.max(0, height - TIME_GUTTER);
  const end = Math.max(0, candles.length - Math.round(view.rightOffset));
  const start = Math.max(0, end - Math.round(view.visible));
  const visibleCandles = candles.slice(start, end);
  const prices = visibleCandles.flatMap((candle) => [candle.high, candle.low]);
  const maPrices = chartType === "signals" ? [...fast.slice(start, end), ...slow.slice(start, end)].filter((value): value is number => value !== null) : [];
  const rawMin = prices.length ? Math.min(...prices, ...maPrices) : 0;
  const rawMax = prices.length ? Math.max(...prices, ...maPrices) : 1;
  const padding = (rawMax - rawMin) * (chartType === "signals" ? 0.2 : 0.12) || Math.abs(rawMax) * 0.001 || 1;
  const minPrice = rawMin - padding;
  const maxPrice = rawMax + padding;
  const priceRange = maxPrice - minPrice || 1;
  const slot = plotWidth / Math.max(1, visibleCandles.length);
  const bodyWidth = Math.max(2, Math.min(12, slot * 0.58));
  const yFor = (price: number) => PLOT_TOP + ((maxPrice - price) / priceRange) * Math.max(1, plotHeight - PLOT_TOP * 2);
  const last = candles[candles.length - 1];
  const precision = pricePrecision(last?.close ?? 0);
  const priceTicks = Array.from({ length: 7 }, (_, index) => maxPrice - (priceRange * index) / 6);
  const timeTicks = Array.from({ length: 7 }, (_, index) => {
    const visibleIndex = Math.round((Math.max(1, visibleCandles.length) - 1) * (index / 6));
    return { x: slot * (visibleIndex + 0.5), candle: visibleCandles[visibleIndex] };
  });
  const latestVisible = view.rightOffset < 0.5 && last;
  const latestY = latestVisible ? yFor(last.close) : 0;
  const hoverIndex = cursor && cursor.x <= plotWidth ? Math.min(visibleCandles.length - 1, Math.max(0, Math.floor(cursor.x / Math.max(1, slot)))) : -1;
  const hovered = hoverIndex >= 0 ? visibleCandles[hoverIndex] : undefined;
  const durationSeconds = timeframe.kind === "minute" ? timeframe.value * 60 : 0;
  const remaining = durationSeconds && last ? Math.max(0, last.epoch + durationSeconds - now) : 0;
  const latestFast = fast[fast.length - 1];
  const latestSlow = slow[slow.length - 1];
  const signalDirection = latestFast !== null && latestFast !== undefined && latestSlow !== null && latestSlow !== undefined && latestFast >= latestSlow ? "BUY" : "SELL";
  const visibleSignals = signals.filter((signal) => signal.index >= start && signal.index < end);
  const visibleTrades = tradeMarks.filter((mark) => mark.index >= start && mark.index < end);

  return (
    <div className="flex h-full min-h-[300px] flex-col overflow-hidden bg-chart-surface text-chart-ink">
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-chart-grid bg-chart-surface px-3 py-2">
        <div className="flex items-center gap-2" role="group" aria-label="Candle duration">
          <select aria-label="Minute timeframe" value={timeframe.kind === "minute" ? timeframeKey(timeframe) : "1m"} onChange={(event) => { const option = TIMEFRAMES.find((item) => timeframeKey(item) === event.target.value); if (option) changeTimeframe(option); }} className="h-8 w-24 rounded-md border border-chart-grid-strong bg-chart-control px-3 text-[11px] font-semibold outline-none">
            {TIMEFRAMES.filter((option) => option.kind === "minute").map((option) => <option key={timeframeKey(option)} value={timeframeKey(option)}>{option.label.toUpperCase()}</option>)}
          </select>
          {TIMEFRAMES.filter((option) => option.kind === "tick").map((option) => (
            <Button key={timeframeKey(option)} type="button" size="sm" variant={timeframeKey(timeframe) === timeframeKey(option) ? "default" : "ghost"} className={cn("h-7 min-w-9 px-2 text-[11px]", timeframeKey(timeframe) !== timeframeKey(option) && "text-chart-muted hover:bg-chart-grid/50 hover:text-chart-ink")} onClick={() => changeTimeframe(option)}>
              {option.label}
            </Button>
          ))}
          <Button type="button" size="sm" variant="ghost" className="h-7 rounded-full bg-chart-control px-3 text-[10px] text-chart-muted">Custom</Button>
        </div>
        <div className="flex items-center gap-1">
          {durationSeconds > 0 && <span className="mr-1 rounded-sm border border-chart-grid-strong px-2 py-1 font-mono text-[10px] tabular-nums text-chart-muted" aria-label="Candle closes in">{formatCountdown(remaining)}</span>}
          <Button type="button" size="icon" variant="ghost" className="h-7 w-7 text-chart-muted hover:bg-chart-grid/50 hover:text-chart-ink" onClick={() => setZoom(0.8)} title="Zoom in" aria-label="Zoom in"><Plus /></Button>
          <Button type="button" size="icon" variant="ghost" className="h-7 w-7 text-chart-muted hover:bg-chart-grid/50 hover:text-chart-ink" onClick={() => setZoom(1.25)} title="Zoom out" aria-label="Zoom out"><Minus /></Button>
          <Button type="button" size="icon" variant="ghost" className="h-7 w-7 text-chart-muted hover:bg-chart-grid/50 hover:text-chart-ink" onClick={resetView} title="Fit chart" aria-label="Fit chart"><Maximize2 /></Button>
        </div>
      </div>
      <div className="flex min-h-10 items-center gap-2 border-b border-chart-grid px-3 text-[10px] text-chart-muted">
        <Activity className="h-3.5 w-3.5" /><span>Indicators:</span>
        <Button type="button" size="sm" variant="ghost" onClick={() => onChartTypeChange("candles")} className={cn("h-6 rounded-[3px] px-3 text-[10px]", chartType === "candles" ? "bg-chart-accent text-primary-foreground" : "bg-chart-control text-chart-muted")}>Direction</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => onChartTypeChange("signals")} className={cn("h-6 rounded-[3px] px-3 text-[10px]", chartType === "signals" ? "bg-chart-accent text-primary-foreground" : "bg-chart-control text-chart-muted")}>Glean</Button>
      </div>
      {chartType === "signals" && (
        <div className="flex min-h-10 items-center justify-between gap-3 px-3 text-[10px] text-chart-muted">
          <div className="flex items-center gap-3"><span className="flex items-center gap-1"><i className="h-0.5 w-4 bg-warning" />MA9</span><span className="flex items-center gap-1"><i className="h-0.5 w-4 bg-chart-4" />MA21</span><span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-rise" />Glean AI</span></div>
          <span className={cn("rounded-sm px-2 py-1 font-bold", signalDirection === "BUY" ? "bg-rise/15 text-rise" : "bg-fall/15 text-fall")}>MA Signal: {signalDirection}</span>
        </div>
      )}
      <div ref={containerRef} className="relative min-h-0 flex-1 cursor-grab touch-none select-none active:cursor-grabbing" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endPointer} onPointerCancel={endPointer} onPointerLeave={(event) => { setCursor(null); if (!event.currentTarget.hasPointerCapture(event.pointerId)) endPointer(event); }}>
        {width > 0 && height > 0 && (
          <svg width={width} height={height} role="img" aria-label={chartType === "signals" ? "Live AI signal candlestick chart" : "Live timed candlestick price chart"}>
            <rect width={width} height={height} fill="var(--chart-surface)" />
            {priceTicks.map((price) => { const y = yFor(price); return <g key={price}><line x1={0} x2={plotWidth} y1={y} y2={y} stroke="var(--chart-grid)" /><text x={plotWidth + 8} y={y + 4} fill="var(--chart-muted)" fontSize={11} fontFamily="ui-monospace, monospace">{price.toFixed(precision)}</text></g>; })}
            {timeTicks.map(({ x, candle }, index) => candle && <g key={`${candle.epoch}-${index}`}><line x1={x} x2={x} y1={0} y2={plotHeight} stroke="var(--chart-grid)" /><text x={x} y={height - 9} textAnchor="middle" fill="var(--chart-muted)" fontSize={10} fontFamily="ui-monospace, monospace">{formatTime(candle.epoch, timeframe.kind === "tick")}</text></g>)}
            <line x1={plotWidth} x2={plotWidth} y1={0} y2={height} stroke="var(--chart-grid-strong)" />
            <line x1={0} x2={width} y1={plotHeight} y2={plotHeight} stroke="var(--chart-grid-strong)" />
            {visibleCandles.map((candle, index) => {
              const x = slot * (index + 0.5);
              const rising = candle.close >= candle.open;
              const color = rising ? "var(--chart-rise)" : "var(--chart-fall)";
              const openY = yFor(candle.open);
              const closeY = yFor(candle.close);
              return <g key={`${candle.epoch}-${index}`}><line x1={x} x2={x} y1={yFor(candle.high)} y2={yFor(candle.low)} stroke={color} strokeWidth={1.5} /><rect x={x - bodyWidth / 2} y={Math.min(openY, closeY)} width={bodyWidth} height={Math.max(2, Math.abs(closeY - openY))} fill={color} /></g>;
            })}
            {chartType === "signals" && <><path d={linePath(fast, start, end, slot, yFor)} fill="none" stroke="var(--chart-ma-fast)" strokeWidth={2} /><path d={linePath(slow, start, end, slot, yFor)} fill="none" stroke="var(--chart-ma-slow)" strokeWidth={2} />{visibleSignals.map((signal) => {
              const candle = candles[signal.index];
              const x = slot * (signal.index - start + 0.5);
              const upward = signal.side === "buy" || (signal.side === "glean" && (fast[signal.index] ?? 0) > (slow[signal.index] ?? 0));
              const y = upward ? yFor(candle.low) + 20 : yFor(candle.high) - 20;
              const color = upward ? "var(--chart-signal-buy)" : "var(--chart-signal-sell)";
              const label = signal.side === "glean" ? "Glean" : signal.side.toUpperCase();
              return <g key={`${signal.index}-${signal.side}`}><text x={x} y={upward ? y + 14 : y - 8} textAnchor="middle" fill={color} fontSize={10} fontWeight={700}>{label}</text><path d={upward ? `M ${x} ${y} l -7 8 h 4 v 8 h 6 v -8 h 4 z` : `M ${x} ${y} l -7 -8 h 4 v -8 h 6 v 8 h 4 z`} fill={color} /></g>;
            })}{visibleTrades.map((mark, i) => {
              const candle = candles[mark.index];
              const x = slot * (mark.index - start + 0.5);
              const y = mark.up ? yFor(candle.low) + 42 : yFor(candle.high) - 42;
              const color = mark.up ? "var(--chart-signal-buy)" : "var(--chart-signal-sell)";
              return <g key={`trade-${mark.index}-${i}`}><path d={mark.up ? `M ${x} ${y} l -7 8 h 4 v 8 h 6 v -8 h 4 z` : `M ${x} ${y} l -7 -8 h 4 v -8 h 6 v 8 h 4 z`} fill={color} stroke="var(--chart-ink)" strokeWidth={1} /><text x={x} y={mark.up ? y + 28 : y - 20} textAnchor="middle" fill={color} fontSize={9} fontWeight={800}>{mark.label}</text></g>;
            })}</>}
            {latestVisible && <g><line x1={Math.max(0, plotWidth - slot / 2)} x2={plotWidth} y1={latestY} y2={latestY} stroke="var(--chart-ink)" strokeWidth={1.5} strokeDasharray="5 5" /><circle cx={Math.max(0, plotWidth - slot / 2)} cy={latestY} r={5} fill="var(--chart-ink)" /><rect x={plotWidth + 2} y={latestY - 11} width={PRICE_GUTTER - 4} height={22} rx={3} fill="var(--chart-ink)" /><text x={plotWidth + PRICE_GUTTER / 2} y={latestY + 4} textAnchor="middle" fill="var(--chart-surface)" fontSize={11} fontWeight={700} fontFamily="ui-monospace, monospace">{last.close.toFixed(precision)}</text></g>}
            {cursor && cursor.x < plotWidth && cursor.y < plotHeight && <g pointerEvents="none"><line x1={cursor.x} x2={cursor.x} y1={0} y2={plotHeight} stroke="var(--chart-crosshair)" strokeDasharray="3 4" /><line x1={0} x2={plotWidth} y1={cursor.y} y2={cursor.y} stroke="var(--chart-crosshair)" strokeDasharray="3 4" /></g>}
          </svg>
        )}
        {hovered && cursor && <div className="pointer-events-none absolute left-2 top-2 rounded-sm border border-chart-grid-strong bg-chart-surface/95 px-2 py-1 font-mono text-[10px] text-chart-muted shadow-sm"><span className="text-chart-ink">{formatTime(hovered.epoch, true)}</span> O {hovered.open.toFixed(precision)} H {hovered.high.toFixed(precision)} L {hovered.low.toFixed(precision)} C {hovered.close.toFixed(precision)}</div>}
        {!candles.length && <div className="absolute inset-0 flex items-center justify-center text-sm text-chart-muted">Waiting for live prices…</div>}
      </div>
    </div>
  );
}