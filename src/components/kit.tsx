"use client";

import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { PAINT, type Paint } from "@/lib/ui";

/** Shared easing. Strong ease-out, so entrances start fast and settle. */
export const EASE_OUT = [0.23, 1, 0.32, 1] as const;

type IconName = "search" | "x" | "chevron" | "play" | "pause" | "pointer" | "arrow-left" | "external" | "retry" | "shield" | "check" | "stop" | "bot";

const PATHS: Record<IconName, ReactNode> = {
  search: (
    <>
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 3 3" />
    </>
  ),
  x: <path d="m4 4 8 8M12 4l-8 8" />,
  chevron: <path d="m6 3.5 4.5 4.5L6 12.5" />,
  play: <path d="M5 3.5v9l7.5-4.5z" fill="currentColor" stroke="none" />,
  pause: <path d="M5 3.5v9M11 3.5v9" strokeWidth="2.2" />,
  pointer: <path d="M4 2.5 12.5 8 8.6 9.1 6.9 13z" strokeLinejoin="round" />,
  "arrow-left": <path d="M9.5 3.5 5 8l4.5 4.5M5.5 8H13" />,
  external: <path d="M6.5 3.5h-3v9h9v-3M9 3.5h3.5V7M12.5 3.5 7.5 8.5" />,
  retry: <path d="M12.5 8a4.5 4.5 0 1 1-1.4-3.2M12.5 3v2.6H9.9" />,
  shield: <path d="M8 2.2 3.5 4v3.6c0 2.8 1.9 5 4.5 6.2 2.6-1.2 4.5-3.4 4.5-6.2V4z" strokeLinejoin="round" />,
  check: <path d="m3.5 8.5 3 3 6-7" />,
  stop: <rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none" />,
  bot: (
    <>
      <rect x="3" y="5.5" width="10" height="7" rx="2" />
      <path d="M8 3v2.5M6 8.8v.6M10 8.8v.6" />
    </>
  ),
};

export function Icon({ name, size = 14, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden className={className}>
      {PATHS[name]}
    </svg>
  );
}

/** A number that rolls to its new value. Digits that do not change stay still. */
export function Ticker({ value, className }: { value: number | string; className?: string }) {
  const chars = String(value).split("");
  return (
    <span className={`tnum inline-flex overflow-hidden ${className ?? ""}`} aria-label={String(value)}>
      {chars.map((c, i) => (
        <span key={chars.length - i} className="relative inline-block" aria-hidden>
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={c}
              className="inline-block"
              initial={{ transform: "translateY(60%)", opacity: 0, filter: "blur(2px)" }}
              animate={{ transform: "translateY(0%)", opacity: 1, filter: "blur(0px)" }}
              exit={{ transform: "translateY(-60%)", opacity: 0, filter: "blur(2px)" }}
              transition={{ duration: 0.28, ease: EASE_OUT }}
            >
              {c}
            </motion.span>
          </AnimatePresence>
        </span>
      ))}
    </span>
  );
}

/** Outcome label on its soft tint. */
export function Badge({ paint, live, className }: { paint: Paint; live?: boolean; className?: string }) {
  const p = PAINT[paint];
  const dark = paint === "excluded" || paint === "queued" || paint === "not_run";
  return (
    <span
      className={`inline-flex h-[22px] items-center gap-1.5 rounded-full px-2 text-[12px] font-medium whitespace-nowrap ${className ?? ""}`}
      style={{ background: p.soft, color: dark ? "var(--fg-2)" : shade(paint) }}
    >
      {live ? <span className="spinner" style={{ width: 10, height: 10 }} /> : <span className="h-1.5 w-1.5 rounded-full" style={{ background: p.color }} />}
      {p.label}
    </span>
  );
}

/** Text color that stays readable on the soft tint of each outcome. */
function shade(paint: Paint): string {
  const map: Partial<Record<Paint, string>> = {
    found: "#18794e",
    no_match: "#1d6f4c",
    captcha: "#96600a",
    blocked: "#c62a2f",
    login_required: "#793aaf",
    site_error: "#5d5e6c",
    agent_error: "#2f4eb2",
    error: "#33343d",
    waiting_human: "#cb1d63",
    running: "#4747b8",
  };
  return map[paint] ?? "var(--fg-2)";
}

export function Dot({ paint, size = 8 }: { paint: Paint; size?: number }) {
  const hatched = paint === "excluded";
  return (
    <span
      className="inline-block shrink-0 rounded-full"
      style={{
        width: size,
        height: size,
        background: hatched ? "repeating-linear-gradient(45deg,#c4c5cf 0 1.5px,#f0f0f4 1.5px 3px)" : PAINT[paint].color,
      }}
    />
  );
}

/** Two or three options with a thumb that slides to the chosen one. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  id,
  size = "md",
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; title?: string }[];
  id: string;
  size?: "sm" | "md";
}) {
  return (
    <div className={`inline-flex rounded-lg bg-hover p-[3px] ${size === "sm" ? "h-[30px]" : "h-[38px]"}`} role="group">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`relative rounded-md px-3 font-medium transition-colors duration-150 ${size === "sm" ? "text-[12px]" : "text-[13px]"} ${value === o.value ? "text-fg" : "text-fg-2 hover:text-fg"}`}
        >
          {value === o.value && (
            <motion.span
              layoutId={`seg-${id}`}
              className="absolute inset-0 rounded-md bg-surface"
              style={{ boxShadow: "var(--shadow-sm)" }}
              transition={{ type: "spring", duration: 0.32, bounce: 0.14 }}
            />
          )}
          <span className="relative">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

export function SectionLabel({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex items-center justify-between">
      <h3 className="text-[12px] font-medium text-fg-3">{children}</h3>
      {right}
    </div>
  );
}
