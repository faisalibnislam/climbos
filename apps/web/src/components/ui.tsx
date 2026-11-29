import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

/** The v1 mark with the wordmark set in text, so it follows light and dark mode. */
// The wordmark artwork is 16852 × 2893; `size` is its height in pixels.
const LOGO_RATIO = 16852 / 2893;

export function Logo({ href = "/", size = 20 }: { href?: string; size?: number }) {
  const width = Math.round(size * LOGO_RATIO);
  return (
    <Link href={href} aria-label="climbOS home" className="inline-flex items-center rounded-sm transition-opacity duration-150 hover:opacity-80">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/climbos-logo.svg" alt="climbOS" width={width} height={size} className="dark:hidden" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/climbos-logo-dark.svg" alt="climbOS" width={width} height={size} className="hidden dark:block" />
    </Link>
  );
}

type Variant = "primary" | "secondary" | "ghost" | "danger" | "dark";
type Size = "sm" | "md";

const base =
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium select-none active:translate-y-px disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none disabled:saturate-50 aria-disabled:pointer-events-none aria-disabled:opacity-45";
const sizes: Record<Size, string> = { sm: "h-7 px-2.5 text-[13px]", md: "h-8 px-3 text-[13px]" };
const variants: Record<Variant, string> = {
  primary: "bg-lime text-lime-ink hover:bg-lime-hover shadow-xs",
  dark: "bg-fg text-shell hover:opacity-90 shadow-xs",
  secondary: "border border-line-2 bg-surface text-fg shadow-xs hover:border-line-3 hover:bg-surface-2",
  ghost: "text-fg-2 hover:bg-hover hover:text-fg",
  danger: "border border-line-2 bg-surface text-red hover:bg-red-soft",
};

export function buttonClass(variant: Variant = "primary", size: Size = "md", extra = "") {
  return `${base} ${sizes[size]} ${variants[variant]} ${extra}`;
}

export function Button({ variant = "primary", size = "md", className = "", ...props }: ComponentProps<"button"> & { variant?: Variant; size?: Size }) {
  return <button className={buttonClass(variant, size, className)} {...props} />;
}

export function ButtonLink({ href, children, variant = "primary", size = "md", className = "" }: { href: string; children: ReactNode; variant?: Variant; size?: Size; className?: string }) {
  return (
    <Link href={href} className={buttonClass(variant, size, className)}>
      {children}
    </Link>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[13px] font-medium text-fg">{label}</span>
      {children}
      {hint ? <span className="text-xs text-fg-3">{hint}</span> : null}
    </label>
  );
}

export const inputClass =
  "h-9 w-full rounded-md border border-line-2 bg-surface px-3 text-[13px] text-fg placeholder:text-fg-3 hover:border-line-3 focus:border-leaf focus:outline-none focus:ring-2 focus:ring-leaf/25";

export const textareaClass = inputClass.replace("h-9", "min-h-20 py-2");

export function Card({ children, className = "", interactive = false }: { children: ReactNode; className?: string; interactive?: boolean }) {
  return (
    <section
      className={`rounded-lg border border-line bg-surface ${interactive ? "hover:-translate-y-px hover:border-line-3 hover:shadow-sm" : ""} ${className}`}
    >
      {children}
    </section>
  );
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="text-xs font-medium text-fg-3">{children}</p>;
}

type Tone = "neutral" | "good" | "warn" | "bad" | "info";
const tones: Record<Tone, string> = {
  neutral: "bg-hover text-fg-2",
  good: "bg-lime-soft text-sage",
  warn: "bg-amber-soft text-amber",
  bad: "bg-red-soft text-red",
  info: "bg-blue-soft text-blue",
};

export function Pill({ children, tone = "neutral" }: { children: ReactNode; tone?: Tone }) {
  return <span className={`inline-flex h-5 w-fit shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded-[5px] border border-line-2 bg-surface px-1 font-mono text-[10px] text-fg-3">{children}</kbd>;
}

export function ErrorText({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="rounded-md bg-red-soft px-3 py-2 text-[13px] text-red">
      {children}
    </p>
  );
}

export function EmptyState({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
      <div className="mb-1 grid size-10 place-items-center rounded-lg border border-line bg-surface-2 text-fg-3">{icon}</div>
      <h3 className="text-[15px]">{title}</h3>
      <p className="max-w-sm text-[13px] text-fg-2">{body}</p>
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

/** A small "?" that explains a term on hover or focus. */
export function InfoTip({ children, label = "What does this mean?", side = "top" }: { children: ReactNode; label?: string; side?: "top" | "bottom" }) {
  return (
    <span className="group relative inline-flex align-middle">
      <button
        type="button"
        aria-label={label}
        className="grid size-4 place-items-center rounded-full border border-line-2 text-[10px] font-semibold leading-none text-fg-3 hover:border-line-3 hover:text-fg"
      >
        ?
      </button>
      <span
        role="tooltip"
        className={`pointer-events-none absolute left-1/2 z-30 w-56 ${side === "top" ? "bottom-full mb-1.5" : "top-full mt-1.5"} -translate-x-1/2 rounded-md bg-fg px-2.5 py-1.5 text-xs font-normal leading-snug text-shell opacity-0 shadow-md transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100`}
      >
        {children}
      </span>
    </span>
  );
}

/** One plain card for anything that isn't available yet. */
export function ComingSoon({ title, body, items, className = "" }: { title: string; body?: ReactNode; items?: string[]; className?: string }) {
  return (
    <section className={`rounded-lg border border-dashed border-line-2 bg-surface-2 p-4 ${className}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-[14px]">{title}</h3>
        <Pill>Coming soon</Pill>
      </div>
      {body ? <p className="mt-1 text-[13px] text-fg-2">{body}</p> : null}
      {items?.length ? (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {items.map((i) => (
            <li key={i} className="rounded-full border border-line px-2 py-0.5 text-xs text-fg-2">
              {i}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
