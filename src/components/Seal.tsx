import { memo, useMemo } from "react";

/**
 * A guilloché seal derived from a fingerprint seed, like the security print on a passport.
 * Same seed, same seal, so a profile's identity is recognisable at a glance and a new seed
 * visibly becomes a new identity.
 */

function rng(seed: number) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** Closed hypotrochoid path centred on (50, 50) with the given outer radius. */
function trochoid(p: number, q: number, d: number, radius: number, steps: number) {
  const r = p / q; // rolling circle radius, fixed circle radius 1
  const k = (1 - r) / r;
  const span = Math.PI * 2 * p;
  const scale = radius / (1 - r + d * r);
  let path = "";
  for (let i = 0; i <= steps; i++) {
    const t = (span * i) / steps;
    const x = 50 + scale * ((1 - r) * Math.cos(t) + d * r * Math.cos(k * t));
    const y = 50 + scale * ((1 - r) * Math.sin(t) - d * r * Math.sin(k * t));
    path += `${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  return path + "Z";
}

function pickRatio(rand: () => number, minQ: number, maxQ: number) {
  const q = minQ + Math.floor(rand() * (maxQ - minQ + 1));
  let p = 1 + Math.floor(rand() * (q - 1));
  while (gcd(p, q) !== 1) p = (p % (q - 1)) + 1;
  return [p, q] as const;
}

export function sealHue(seed: number) {
  return Math.floor(rng(seed)() * 360);
}

export const Seal = memo(function Seal({ seed, size, detail = "full", className = "" }: {
  seed: number; size: number; detail?: "full" | "mini"; className?: string;
}) {
  const art = useMemo(() => {
    const rand = rng(seed);
    const hue = Math.floor(rand() * 360);
    const hue2 = (hue + 35 + Math.floor(rand() * 50)) % 360;
    const [p1, q1] = pickRatio(rand, 7, 13);
    const [p2, q2] = pickRatio(rand, 5, 9);
    const d1 = 0.55 + rand() * 0.4;
    const d2 = 0.35 + rand() * 0.5;
    const steps = detail === "mini" ? 360 : 1400;
    // Rotated copies of each curve, offset by a fraction of one lobe, build the guilloché mesh.
    const copies = detail === "mini" ? 2 : 5;
    return {
      hue, hue2,
      outer: trochoid(p1, q1, d1, 46, steps),
      inner: trochoid(p2, q2, d2, 27, Math.round(steps * 0.6)),
      outerTurns: Array.from({ length: copies }, (_, i) => (360 / q1 / copies) * i),
      innerTurns: Array.from({ length: Math.max(1, copies - 2) }, (_, i) => (360 / q2 / Math.max(1, copies - 2)) * i),
    };
  }, [seed, detail]);

  const mini = detail === "mini";
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden="true" className={className}>
      <circle cx="50" cy="50" r="49" fill={`hsl(${art.hue} 38% 16%)`} />
      {art.outerTurns.map((a) => (
        <path key={`o${a}`} d={art.outer} transform={`rotate(${a} 50 50)`} fill="none" stroke={`hsl(${art.hue} 62% 70%)`}
          strokeWidth={mini ? 1.2 : 0.32} strokeOpacity={mini ? 0.8 : 0.75} />
      ))}
      {art.innerTurns.map((a) => (
        <path key={`i${a}`} d={art.inner} transform={`rotate(${a} 50 50)`} fill="none" stroke={`hsl(${art.hue2} 70% 78%)`}
          strokeWidth={mini ? 1.1 : 0.38} strokeOpacity={0.85} />
      ))}
      {!mini && <circle cx="50" cy="50" r="48.5" fill="none" stroke={`hsl(${art.hue} 50% 60%)`} strokeOpacity="0.35" strokeWidth="0.6" />}
    </svg>
  );
});
