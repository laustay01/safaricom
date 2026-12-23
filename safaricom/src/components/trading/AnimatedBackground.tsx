/**
 * Lightweight, fully automated background for the landing page.
 * Replaces the static hero image with slow-moving ambient light, a subtle
 * grid, and drifting particles — all rendered with CSS, no canvas or heavy
 * libraries.
 */
/** Fixed particle layout (deterministic — identical on server and client). */
const PARTICLES = Array.from({ length: 18 }, (_, i) => {
  const f = (n: number) => {
    const x = Math.sin((i + 1) * n) * 10_000;
    return x - Math.floor(x);
  };
  return {
    left: Number((f(12.9898) * 100).toFixed(3)),
    top: Number((f(78.233) * 100).toFixed(3)),
    duration: Number((15 + f(45.164) * 20).toFixed(3)),
    delay: Number((f(94.673) * 20).toFixed(3)),
    opacity: Number((0.3 + f(27.181) * 0.4).toFixed(3)),
    scale: Number((0.6 + f(63.727) * 0.8).toFixed(3)),
  };
});

export function AnimatedBackground() {
  return (
    <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-background">
      {/* Broad instrument-light washes */}
      <div
        className="absolute -inset-x-[20%] -top-[35%] h-[75%] opacity-25 blur-[120px]"
        style={{
          background: "linear-gradient(115deg, transparent 12%, var(--primary) 48%, var(--info) 70%, transparent 88%)",
          animation: "float-1 25s ease-in-out infinite alternate",
        }}
      />
      <div
        className="absolute -inset-x-[25%] bottom-[-30%] h-[65%] opacity-20 blur-[130px]"
        style={{
          background: "linear-gradient(105deg, transparent 10%, var(--rise) 42%, var(--info) 65%, transparent 90%)",
          animation: "float-2 30s ease-in-out infinite alternate",
        }}
      />

      {/* Subtle grid overlay */}
      <div
        className="absolute inset-0 opacity-[0.04]"
        style={{
          backgroundImage:
            "linear-gradient(var(--foreground) 1px, transparent 1px), linear-gradient(90deg, var(--foreground) 1px, transparent 1px)",
          backgroundSize: "60px 60px",
        }}
      />

      {/* Drifting particles — deterministic values so the server-rendered
          markup matches the browser exactly (random values caused a hydration
          mismatch that threw away the whole rendered page). */}
      {PARTICLES.map((p, i) => (
        <span
          key={i}
          className="absolute h-1 w-1 rounded-full bg-primary/40"
          style={{
            left: `${p.left}%`,
            top: `${p.top}%`,
            animation: `drift ${p.duration}s linear infinite`,
            animationDelay: `-${p.delay}s`,
            opacity: p.opacity,
            transform: `scale(${p.scale})`,
          }}
        />
      ))}

      {/* Bottom vignette so content stays readable */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse at center, transparent 0%, color-mix(in oklab, var(--background) 40%, transparent) 70%, color-mix(in oklab, var(--background) 85%, transparent) 100%)",
        }}
      />

      <style>{`
        @keyframes float-1 {
          0% { transform: translate(0, 0) scale(1); }
          100% { transform: translate(8%, 12%) scale(1.1); }
        }
        @keyframes float-2 {
          0% { transform: translate(0, 0) scale(1); }
          100% { transform: translate(-10%, 8%) scale(1.05); }
        }
        @keyframes drift {
          0% { transform: translateY(0) translateX(0); opacity: 0; }
          10% { opacity: 1; }
          90% { opacity: 1; }
          100% { transform: translateY(-120vh) translateX(20px); opacity: 0; }
        }
      `}</style>
    </div>
  );
}
