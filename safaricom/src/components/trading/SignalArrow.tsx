/** The exact arrow glyph used on the AI Signals chart, reusable elsewhere. */
export function SignalArrow({ up, size = 16 }: { up: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="-8 -1 16 18" aria-hidden>
      <path
        d={up ? "M 0 0 l -7 8 h 4 v 8 h 6 v -8 h 4 z" : "M 0 16 l -7 -8 h 4 v -8 h 6 v 8 h 4 z"}
        fill={up ? "var(--chart-signal-buy)" : "var(--chart-signal-sell)"}
      />
    </svg>
  );
}
