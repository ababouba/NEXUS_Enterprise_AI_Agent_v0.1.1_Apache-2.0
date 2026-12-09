// SPDX-License-Identifier: Apache-2.0
"use client";

import type { ReactNode } from "react";

export type Tone = "flare" | "amber" | "rose" | "violet" | "mist" | "chalk";

const TONES: Record<Tone, { text: string; bg: string; border: string; dot: string }> = {
  flare: { text: "text-[#7ff0e4]", bg: "bg-[#4fd1c5]/10", border: "border-[#4fd1c5]/30", dot: "bg-[#4fd1c5]" },
  amber: { text: "text-[#ffd977]", bg: "bg-[#f0b429]/10", border: "border-[#f0b429]/30", dot: "bg-[#f0b429]" },
  rose: { text: "text-[#ffa8ab]", bg: "bg-[#f2555a]/10", border: "border-[#f2555a]/35", dot: "bg-[#f2555a]" },
  violet: { text: "text-[#c9b6ff]", bg: "bg-[#9d7bff]/10", border: "border-[#9d7bff]/30", dot: "bg-[#9d7bff]" },
  mist: { text: "text-[#a9b8ca]", bg: "bg-[#8b9bb0]/10", border: "border-[#8b9bb0]/25", dot: "bg-[#8b9bb0]" },
  chalk: { text: "text-white", bg: "bg-white/5", border: "border-white/15", dot: "bg-white" },
};

export function toneOf(level?: string | null): Tone {
  switch (level) {
    case "success":
      return "flare";
    case "warn":
      return "amber";
    case "error":
      return "rose";
    default:
      return "mist";
  }
}

export function riskTone(risk?: string | null): Tone {
  if (risk === "high") return "rose";
  if (risk === "medium") return "amber";
  return "flare";
}

export function Badge({ tone = "mist", children, className = "" }: { tone?: Tone; children: ReactNode; className?: string }) {
  const t = TONES[tone];
  return (
    <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] font-medium leading-4 ${t.bg} ${t.text} ${t.border} ${className}`}>
      {children}
    </span>
  );
}

export function StatusDot({ tone = "flare", pulse = false }: { tone?: Tone; pulse?: boolean }) {
  return <span className={`inline-block h-1.5 w-1.5 rounded-full ${TONES[tone].dot} ${pulse ? "pulse-dot" : ""} ${TONES[tone].text}`} />;
}

export function Panel({
  title,
  subtitle,
  actions,
  children,
  className = "",
  bodyClass = "",
  ticks = false,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClass?: string;
  ticks?: boolean;
}) {
  return (
    <section className={`panel flex min-h-0 flex-col ${ticks ? "tick-corners" : ""} ${className}`}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-3 border-b border-[#1e2836] px-3 py-2">
          <div className="min-w-0">
            <h2 className="truncate text-[12.5px] font-semibold tracking-tight text-[#dce7f2]">{title}</h2>
            {subtitle && <p className="mt-0.5 truncate text-[11px] text-[#7d8ea3]">{subtitle}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
        </header>
      )}
      <div className={`min-h-0 flex-1 ${bodyClass}`}>{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint, tone = "chalk" }: { label: string; value: ReactNode; hint?: ReactNode; tone?: Tone }) {
  return (
    <div className="rounded border border-[#1e2836] bg-[#0f151d]/70 px-2.5 py-2">
      <p className="text-[10px] uppercase tracking-[0.12em] text-[#6f8098]">{label}</p>
      <p className={`mono mt-1 text-[17px] font-semibold leading-none ${TONES[tone].text}`}>{value}</p>
      {hint && <p className="mt-1 text-[10.5px] text-[#6f8098]">{hint}</p>}
    </div>
  );
}

export function Meter({ value, max, tone = "flare", label }: { value: number; max: number; tone?: Tone; label?: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="w-full">
      {label && (
        <div className="mb-1 flex items-center justify-between text-[10.5px] text-[#8296ab]">
          <span>{label}</span>
          <span className="mono">{Math.round(pct)}%</span>
        </div>
      )}
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1b2431]">
        <div className={`h-full rounded-full ${TONES[tone].dot} transition-all duration-500`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function Button({
  children,
  onClick,
  tone = "mist",
  variant = "ghost",
  size = "sm",
  disabled,
  type = "button",
  title,
  className = "",
}: {
  children: ReactNode;
  onClick?: () => void;
  tone?: Tone;
  variant?: "solid" | "ghost";
  size?: "xs" | "sm" | "md";
  disabled?: boolean;
  type?: "button" | "submit";
  title?: string;
  className?: string;
}) {
  const t = TONES[tone];
  const base =
    variant === "solid"
      ? `${t.bg} ${t.text} border ${t.border} hover:brightness-125`
      : `text-[#a9b8ca] border border-[#222d3b] hover:border-[#33445a] hover:text-white bg-[#0f151d]/60`;
  const sizes = { xs: "px-1.5 py-0.5 text-[10.5px]", sm: "px-2.5 py-1 text-[11.5px]", md: "px-3.5 py-1.5 text-[12.5px]" };
  return (
    <button
      type={type}
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex items-center justify-center gap-1.5 rounded font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${base} ${sizes[size]} ${className}`}
    >
      {children}
    </button>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[10.5px] uppercase tracking-[0.1em] text-[#6f8098]">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[10.5px] text-[#5f7086]">{hint}</span>}
    </label>
  );
}

export const inputClass =
  "w-full rounded border border-[#222d3b] bg-[#0b1017] px-2.5 py-1.5 text-[12.5px] text-[#dce7f2] outline-none transition placeholder:text-[#4e5d70] focus:border-[#4fd1c5]/50 focus:ring-1 focus:ring-[#4fd1c5]/25";

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-3 rounded border border-[#1e2836] bg-[#0f151d]/60 px-2.5 py-1.5 text-start hover:border-[#33445a]"
    >
      <span className="text-[12px] text-[#c3d0de]">{label}</span>
      <span className={`relative h-4 w-8 shrink-0 rounded-full transition ${checked ? "bg-[#4fd1c5]/70" : "bg-[#2b3644]"}`}>
        <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${checked ? "right-0.5" : "right-4.5"}`} />
      </span>
    </button>
  );
}

export function Spinner({ className = "" }: { className?: string }) {
  return (
    <svg className={`h-3.5 w-3.5 animate-spin ${className}`} viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

const PATHS: Record<string, ReactNode> = {
  bolt: <path d="M13 2 4.5 13.5H11l-1 8.5 8.5-11.5H12l1-8.5Z" />,
  shield: <path d="M12 3 5 6v6c0 4.2 2.9 7.9 7 9 4.1-1.1 7-4.8 7-9V6l-7-3Zm-2.5 9 2 2 4-4" />,
  brain: <path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-1 5.8V15a3 3 0 0 0 3 3 2.5 2.5 0 0 0 3 2.4V4.6A2.5 2.5 0 0 0 9 4Zm6 0a3 3 0 0 1 3 3 3 3 0 0 1 1 5.8V15a3 3 0 0 1-3 3 2.5 2.5 0 0 1-3 2.4V4.6A2.5 2.5 0 0 1 15 4Z" />,
  layers: <path d="m12 3 9 5-9 5-9-5 9-5Zm9 9-9 5-9-5m18 4-9 5-9-5" />,
  tools: <path d="M14.5 6.5a3.5 3.5 0 1 0 4.6 4.6L21 13l-8 8-3-3 8-8-1.9-1.9-1.6 1.4ZM7 3 3 7l4 4 4-4-4-4Z" />,
  memory: <path d="M4 7h16v10H4zM8 7v10M16 7v10M4 12h16M2 9v6M22 9v6" />,
  audit: <path d="M6 3h9l4 4v14H6zM9 12h7M9 16h7M9 8h4" />,
  chart: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  key: <path d="m15 7 5-5M14.5 9.5a4 4 0 1 0-3 3L9 15H6v3H3v-3l6.5-6.5a4 4 0 0 1 5-1Z" />,
  play: <path d="M7 4.5v15l12-7.5-12-7.5Z" />,
  stop: <path d="M6 6h12v12H6z" />,
  check: <path d="m4 12.5 5 5L20 6.5" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  warn: <path d="M12 3 2 20h20L12 3Zm0 6v5m0 3v.5" />,
  branch: <path d="M7 4v10a4 4 0 0 0 4 4h3M7 4a2 2 0 1 0 0-.01M17 18a2 2 0 1 0 0-.01M17 8V6a2 2 0 0 0-2-2h-2" />,
  clock: <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-14v5l3.5 2" />,
  search: <path d="M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm10 2-4.5-4.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  refresh: <path d="M20 11a8 8 0 1 0-1.5 6M20 5v6h-6" />,
  download: <path d="M12 3v12m0 0 4-4m-4 4-4-4M4 21h16" />,
  cube: <path d="m12 2 9 5v10l-9 5-9-5V7l9-5Zm0 10 9-5m-9 5v10m0-10L3 7" />,
  lock: <path d="M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3" />,
  spark: <path d="M12 3v4m0 10v4M3 12h4m10 0h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18" />,
  node: <path d="M6 6h4v4H6zM14 14h4v4h-4zM8 10v6h6M16 8h2" />,
  stream: <path d="M4 6h16M4 12h10M4 18h13" />,
  ghost: <path d="M5 21V9a7 7 0 0 1 14 0v12l-2.5-2-2.5 2-2-2-2 2-2.5-2L5 21ZM9.5 10h.01M14.5 10h.01" />,
};

export function Icon({ name, className = "h-3.5 w-3.5" }: { name: keyof typeof PATHS | string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      {PATHS[name] ?? PATHS.node}
    </svg>
  );
}

export function SectionLabel({ children }: { children: ReactNode }) {
  return <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[#5f7086]">{children}</p>;
}

export function EmptyState({ icon = "node", title, hint }: { icon?: string; title: string; hint?: string }) {
  return (
    <div className="flex h-full min-h-32 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      <span className="text-[#33445a]">
        <Icon name={icon} className="h-7 w-7" />
      </span>
      <p className="text-[12.5px] text-[#8296ab]">{title}</p>
      {hint && <p className="max-w-xs text-[11px] leading-relaxed text-[#5f7086]">{hint}</p>}
    </div>
  );
}
