"use client";

import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import usmap from "@/data/usmap.json";
import type { RunResult, Sweep } from "@/lib/types";
import { PAINT, evidenceUrl, fmtSeconds, isRescued, paintOf, reachedWithHelp, type Paint } from "@/lib/ui";
import { Badge, EASE_OUT } from "./kit";

type Shape = { name: string; d: string; cx: number; cy: number; w: number; h: number; area: number };
const SHAPES = usmap.states as Record<string, Shape>;

// States too small to label or click comfortably get a tab in the Atlantic.
const TABS = ["VT", "NH", "MA", "RI", "CT", "NJ", "DE", "MD"];
const TAB_X = 902;
const TAB_Y0 = 150;
const TAB_STEP = 29;

// Nudge labels that would sit outside odd shapes.
const LABEL_SHIFT: Record<string, [number, number]> = {
  FL: [14, 0],
  LA: [-8, 0],
  MI: [12, 20],
  ID: [0, 16],
  CA: [-6, 0],
  KY: [6, 2],
  WV: [-2, 4],
  HI: [18, 14],
  NY: [6, 2],
  OK: [12, 0],
};

interface Props {
  sweep: Sweep | null;
  abbrs: string[];
  /** States left out because their terms forbid automated use. Shown hatched before any sweep exists. */
  excluded: string[];
  selected: string | null;
  filter: Paint | null;
  onSelect: (abbr: string | null) => void;
}

export default function UsMap({ sweep, abbrs, excluded, selected, filter, onSelect }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ abbr: string; x: number; y: number; w: number; h: number } | null>(null);

  const paints = useMemo(() => {
    const out: Record<string, Paint> = {};
    for (const a of Object.keys(SHAPES)) out[a] = sweep ? paintOf(sweep.runs[a]) : excluded.includes(a) ? "excluded" : "queued";
    return out;
  }, [sweep, excluded]);

  // When a state goes from "searching" to a result, its shape pops once.
  const lastPaint = useRef<Record<string, Paint>>({});
  useEffect(() => {
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const [a, p] of Object.entries(paints)) {
      const before = lastPaint.current[a];
      lastPaint.current[a] = p;
      const wasLive = before === "running" || before === "waiting_human";
      if (calm || !wasLive || p === "running" || p === "queued" || p === "waiting_human") continue;
      wrap.current?.querySelectorAll(`[data-abbr="${a}"]`).forEach((el) =>
        el.animate(
          [
            { transform: "scale(1.12)", filter: "brightness(1.25)" },
            { transform: "scale(1)", filter: "brightness(1)" },
          ],
          { duration: 620, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
        ),
      );
    }
  }, [paints]);

  const known = new Set(abbrs);
  const run = (a: string): RunResult | undefined => sweep?.runs[a];
  const dim = (a: string) => (filter ? paints[a] !== filter : false);
  const inkOf = (p: Paint) => (p === "excluded" ? "#8f909d" : PAINT[p].ink);

  const shapeProps = (a: string) => {
    const p = paints[a];
    const inSweep = !sweep || !!sweep.runs[a];
    return {
      className: ["state-shape", p === "running" ? "is-running" : "", p === "waiting_human" ? "is-waiting" : "", dim(a) || !inSweep ? "is-dim" : ""].join(" "),
      fill: p === "excluded" ? "url(#hatch)" : PAINT[p].color,
      // West to east, so the country assembles in one sweep on load.
      style: { "--d": `${Math.round((SHAPES[a].cx / usmap.width) * 380)}ms` } as React.CSSProperties,
      "data-abbr": a,
      tabIndex: known.has(a) ? 0 : -1,
      role: "button" as const,
      "aria-label": `${SHAPES[a].name}: ${PAINT[p].label}`,
      "aria-pressed": selected === a,
      onClick: () => onSelect(selected === a ? null : a),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(selected === a ? null : a);
        }
      },
      onMouseMove: (e: React.MouseEvent) => {
        const box = wrap.current?.getBoundingClientRect();
        if (box) setHover({ abbr: a, x: e.clientX - box.left, y: e.clientY - box.top, w: box.width, h: box.height });
      },
      onMouseLeave: () => setHover((h) => (h?.abbr === a ? null : h)),
      onFocus: () => {
        const box = wrap.current?.getBoundingClientRect();
        const s = SHAPES[a];
        if (box) setHover({ abbr: a, x: (s.cx / usmap.width) * box.width, y: (s.cy / usmap.height) * box.height, w: box.width, h: box.height });
      },
      onBlur: () => setHover((h) => (h?.abbr === a ? null : h)),
    };
  };

  const order = Object.keys(SHAPES).sort((a, b) => (a === selected ? 1 : b === selected ? -1 : 0));
  const hovered = hover ? run(hover.abbr) : undefined;
  const hoveredPaint = hover ? paints[hover.abbr] : null;
  const thumb = hovered?.status === "done" ? evidenceUrl(hovered.finalShot) : null;
  // Keep the card inside the map: flip it above the pointer near the bottom edge.
  const cardLeft = hover ? Math.min(Math.max(hover.x + 16, 8), hover.w - 252) : 0;
  const flip = hover ? hover.y > hover.h - 230 : false;

  const marker = (a: string, cx: number, cy: number, r = 4) => {
    const state = sweep?.runs[a];
    if (!state) return null;
    const helped = reachedWithHelp(state);
    if (!helped && !isRescued(state)) return null;
    return <circle cx={cx} cy={cy} r={r} fill={helped ? "#e93d82" : "#fff"} stroke={helped ? "#fff" : "#1b1b20"} strokeWidth="1.5" pointerEvents="none" />;
  };

  return (
    <div ref={wrap} className="relative h-full w-full select-none">
      <svg viewBox={`0 0 ${usmap.width} ${usmap.height}`} className="map-intro h-full w-full" role="group" aria-label="Map of the United States, one shape per state">
        <defs>
          <pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" fill="#f4f4f7" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="#d3d4dc" strokeWidth="1.8" />
          </pattern>
        </defs>

        {order.map((a) => (
          <path key={a} d={SHAPES[a].d} {...shapeProps(a)} />
        ))}

        {selected && SHAPES[selected] && <path d={SHAPES[selected].d} className="state-outline" />}

        {Object.entries(SHAPES).map(([a, s]) => {
          if (TABS.includes(a)) return null;
          const [dx, dy] = LABEL_SHIFT[a] ?? [0, 0];
          return (
            <text
              key={a}
              x={s.cx + dx}
              y={s.cy + dy}
              className="state-label"
              fill={inkOf(paints[a])}
              opacity={dim(a) ? 0.25 : 1}
              style={{ "--d": `${Math.round((s.cx / usmap.width) * 380) + 60}ms` } as React.CSSProperties}
            >
              {a}
            </text>
          );
        })}

        {/* A ring marks a state the stealth retry reached. A pink dot marks one a person helped reach. */}
        {Object.entries(SHAPES).map(([a, s]) => {
          if (TABS.includes(a)) return null;
          const [dx, dy] = LABEL_SHIFT[a] ?? [0, 0];
          return <g key={a}>{marker(a, s.cx + dx + 14, s.cy + dy - 9)}</g>;
        })}

        {TABS.map((a, i) => {
          const y = TAB_Y0 + i * TAB_STEP;
          const m = marker(a, TAB_X + 38.5, y + 11.5, 3.4);
          return (
            <g key={a}>
              <rect x={TAB_X} y={y} width="46" height="23" rx="6" {...shapeProps(a)} />
              {selected === a && <rect x={TAB_X} y={y} width="46" height="23" rx="6" className="state-outline" />}
              <text x={TAB_X + (m ? 18 : 23)} y={y + 12} className="state-label" fill={inkOf(paints[a])} opacity={dim(a) ? 0.25 : 1} style={{ "--d": "440ms" } as React.CSSProperties}>
                {a}
              </text>
              {m}
            </g>
          );
        })}
      </svg>

      <AnimatePresence>
        {hover && hoveredPaint && (
          <motion.div
            key="card"
            initial={{ opacity: 0, transform: "scale(0.96)" }}
            animate={{ opacity: 1, transform: "scale(1)" }}
            exit={{ opacity: 0, transform: "scale(0.98)", transition: { duration: 0.09 } }}
            transition={{ duration: 0.14, ease: EASE_OUT }}
            className="pointer-events-none absolute z-20 w-[244px] rounded-xl bg-surface p-3 text-[13px]"
            style={{
              left: cardLeft,
              ...(flip ? { bottom: hover.h - hover.y + 14 } : { top: hover.y + 14 }),
              transformOrigin: flip ? "bottom left" : "top left",
              boxShadow: "var(--shadow-pop)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-semibold">{SHAPES[hover.abbr].name}</span>
              <Badge paint={hoveredPaint} live={hoveredPaint === "running"} />
            </div>
            {!sweep && hoveredPaint !== "excluded" && <p className="mt-1.5 text-fg-2">No search yet.</p>}
            {!sweep && hoveredPaint === "excluded" && <p className="mt-1.5 text-fg-2">Its terms of use forbid automated searches.</p>}
            {sweep && !hovered && <p className="mt-1.5 text-fg-2">Not part of this sweep.</p>}
            {hovered && hoveredPaint === "running" && <p className="mt-1.5 text-fg-2">{hovered.steps.at(-1)?.action ?? "Opening a browser"}</p>}
            {hovered && hoveredPaint === "waiting_human" && <p className="mt-1.5 text-fg-2">The agent is paused. The browser waits for you.</p>}
            {hovered && hovered.status === "done" && hovered.outcome !== "excluded" && (
              <p className="tnum mt-1.5 text-fg-2">
                {hovered.signals.vendors.length ? `${hovered.signals.vendors.slice(0, 2).join(", ")}. ` : ""}
                {hovered.steps.length} steps, {fmtSeconds(hovered.browserSeconds)}, {hovered.mode === "stealth" ? "stealth" : "default"} browser.
              </p>
            )}
            {hovered?.outcome === "excluded" && <p className="mt-1.5 text-fg-2">Its terms of use forbid automated searches.</p>}
            {thumb && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={thumb} alt="" className="mt-2.5 w-full rounded-md" style={{ boxShadow: "0 0 0 1px var(--line)" }} />
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
