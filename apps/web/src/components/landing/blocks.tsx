// The blocks a landing page is built from. Plain Tailwind, light only, mobile
// first. Colours come from two CSS variables set by the page root:
// --accent (the page's theme colour) and --accent-ink (readable text on it).
import type { ReactNode } from "react";
import { LIVOFORM_ID, safeHref, safeImageSrc } from "@/lib/landing";

export type Tone = "light" | "muted" | "accent" | "dark";

const toneClass: Record<Tone, string> = {
  light: "bg-white text-neutral-900",
  muted: "bg-neutral-50 text-neutral-900",
  accent: "bg-[var(--accent)] text-[var(--accent-ink)]",
  dark: "bg-neutral-950 text-white",
};

const anchorId = (a: unknown) => (typeof a === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(a) ? a : undefined);

export function Section({ tone = "light", anchor, children, className = "" }: { tone?: Tone; anchor?: string; children: ReactNode; className?: string }) {
  return (
    <section id={anchorId(anchor)} className={`${toneClass[tone] ?? toneClass.light} scroll-mt-4 ${className}`}>
      <div className="mx-auto w-full max-w-5xl px-5 py-14 sm:px-8 sm:py-20">{children}</div>
    </section>
  );
}

function CtaButton({ label, href, tone, variant = "primary" }: { label?: string; href?: string; tone: Tone; variant?: "primary" | "secondary" }) {
  if (!label?.trim()) return null;
  const primary =
    tone === "accent"
      ? "bg-[var(--accent-ink)] text-[var(--accent)] hover:opacity-90"
      : "bg-[var(--accent)] text-[var(--accent-ink)] hover:opacity-90";
  const secondary =
    tone === "dark" || tone === "accent"
      ? "border border-current/30 hover:bg-white/10"
      : "border border-neutral-300 text-neutral-900 hover:bg-neutral-100";
  return (
    <a
      href={safeHref(href)}
      className={`inline-flex min-h-11 items-center justify-center rounded-lg px-5 text-[15px] font-semibold transition ${variant === "primary" ? primary : secondary}`}
    >
      {label}
    </a>
  );
}

function Paragraphs({ text, className = "" }: { text?: string; className?: string }) {
  if (!text?.trim()) return null;
  return (
    <>
      {text
        .trim()
        .split(/\n\s*\n/)
        .map((p, i) => (
          <p key={i} className={className}>
            {p.split("\n").map((line, j) => (
              <span key={j}>
                {j > 0 ? <br /> : null}
                {line}
              </span>
            ))}
          </p>
        ))}
    </>
  );
}

export type HeroProps = {
  eyebrow: string;
  headline: string;
  subheadline: string;
  primaryLabel: string;
  primaryHref: string;
  secondaryLabel: string;
  secondaryHref: string;
  imageUrl: string;
  imageAlt: string;
  align: "left" | "center";
  tone: Tone;
};

export function Hero(p: HeroProps) {
  const img = safeImageSrc(p.imageUrl);
  const center = p.align === "center" && !img;
  return (
    <Section tone={p.tone}>
      <div className={`grid items-center gap-10 ${img ? "md:grid-cols-2" : ""}`}>
        <div className={`flex flex-col gap-5 ${center ? "mx-auto max-w-3xl items-center text-center" : "max-w-2xl"}`}>
          {p.eyebrow ? <p className="text-sm font-semibold uppercase tracking-wide opacity-75">{p.eyebrow}</p> : null}
          <h1 className="text-4xl font-bold leading-tight tracking-tight text-balance sm:text-5xl">{p.headline}</h1>
          {p.subheadline ? <p className="text-lg leading-relaxed opacity-80">{p.subheadline}</p> : null}
          <div className={`flex flex-wrap gap-3 pt-2 ${center ? "justify-center" : ""}`}>
            <CtaButton label={p.primaryLabel} href={p.primaryHref} tone={p.tone} />
            <CtaButton label={p.secondaryLabel} href={p.secondaryHref} tone={p.tone} variant="secondary" />
          </div>
        </div>
        {img ? (
          // Usually the largest thing on screen: fetched first, with its box reserved (4:3).
          // eslint-disable-next-line @next/next/no-img-element
          <img src={img} alt={p.imageAlt ?? ""} width={1200} height={900} fetchPriority="high" decoding="async" className="aspect-[4/3] w-full rounded-2xl object-cover" />
        ) : null}
      </div>
    </Section>
  );
}

export type FeaturesProps = { anchor?: string; heading: string; intro: string; columns: "2" | "3" | "4"; tone: Tone; items: { title: string; body: string }[] };

export function Features(p: FeaturesProps) {
  const cols = { "2": "sm:grid-cols-2", "3": "sm:grid-cols-2 lg:grid-cols-3", "4": "sm:grid-cols-2 lg:grid-cols-4" }[p.columns] ?? "sm:grid-cols-3";
  return (
    <Section tone={p.tone} anchor={p.anchor}>
      {p.heading || p.intro ? (
        <div className="mb-10 flex max-w-2xl flex-col gap-3">
          {p.heading ? <h2 className="text-3xl font-bold tracking-tight">{p.heading}</h2> : null}
          {p.intro ? <p className="text-lg opacity-80">{p.intro}</p> : null}
        </div>
      ) : null}
      <ul className={`grid gap-6 ${cols}`}>
        {(p.items ?? []).map((item, i) => (
          <li key={i} className="flex flex-col gap-2">
            <span aria-hidden="true" className="mb-1 h-1 w-8 rounded-full bg-[var(--accent)]" />
            <h3 className="text-lg font-semibold">{item.title}</h3>
            <p className="leading-relaxed opacity-80">{item.body}</p>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export type TestimonialProps = { quote: string; name: string; role: string; avatarUrl: string; tone: Tone };

export function Testimonial(p: TestimonialProps) {
  const avatar = safeImageSrc(p.avatarUrl);
  return (
    <Section tone={p.tone}>
      <figure className="mx-auto flex max-w-3xl flex-col items-center gap-6 text-center">
        <span aria-hidden="true" className="-mb-4 font-serif text-6xl leading-none text-[var(--accent)]">&ldquo;</span>
        <blockquote className="text-2xl font-medium leading-snug tracking-tight text-balance sm:text-3xl">
          <p>{p.quote}</p>
        </blockquote>
        <figcaption className="flex items-center gap-3">
          {avatar ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={avatar} alt="" width={44} height={44} loading="lazy" decoding="async" className="size-11 rounded-full object-cover" />
          ) : null}
          <span className="text-left">
            <span className="block font-semibold">{p.name}</span>
            {p.role ? <span className="block text-sm opacity-70">{p.role}</span> : null}
          </span>
        </figcaption>
      </figure>
    </Section>
  );
}

export type PricingPlan = { name: string; price: string; period: string; description: string; features: string; ctaLabel: string; ctaHref: string; highlighted: boolean };
export type PricingProps = { anchor?: string; heading: string; intro: string; tone: Tone; plans: PricingPlan[] };

export function Pricing(p: PricingProps) {
  return (
    <Section tone={p.tone} anchor={p.anchor}>
      <div className="mb-10 flex flex-col items-center gap-3 text-center">
        {p.heading ? <h2 className="text-3xl font-bold tracking-tight">{p.heading}</h2> : null}
        {p.intro ? <p className="max-w-2xl text-lg opacity-80">{p.intro}</p> : null}
      </div>
      <ul className="mx-auto grid max-w-4xl gap-5 md:grid-cols-[repeat(auto-fit,minmax(240px,1fr))]">
        {(p.plans ?? []).map((plan, i) => (
          <li
            key={i}
            className={`flex flex-col gap-4 rounded-2xl border bg-white p-6 text-neutral-900 ${plan.highlighted ? "border-[var(--accent)] ring-2 ring-[var(--accent)]" : "border-neutral-200"}`}
          >
            <div className="flex flex-col gap-1">
              <h3 className="text-lg font-semibold">{plan.name}</h3>
              {plan.description ? <p className="text-sm text-neutral-600">{plan.description}</p> : null}
            </div>
            <p className="flex items-baseline gap-1">
              <span className="text-4xl font-bold tracking-tight">{plan.price}</span>
              {plan.period ? <span className="text-neutral-600">{plan.period}</span> : null}
            </p>
            <ul className="flex flex-1 flex-col gap-2 text-sm">
              {(plan.features ?? "")
                .split("\n")
                .map((f) => f.trim())
                .filter(Boolean)
                .map((f, j) => (
                  <li key={j} className="flex gap-2">
                    <svg aria-hidden="true" viewBox="0 0 16 16" className="mt-0.5 size-4 shrink-0 text-[var(--accent)]" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="m3.5 8.5 3 3 6-7" />
                    </svg>
                    {f}
                  </li>
                ))}
            </ul>
            <CtaButton label={plan.ctaLabel} href={plan.ctaHref} tone="light" variant={plan.highlighted ? "primary" : "secondary"} />
          </li>
        ))}
      </ul>
    </Section>
  );
}

export type FaqProps = { anchor?: string; heading: string; tone: Tone; items: { question: string; answer: string }[] };

export function Faq(p: FaqProps) {
  return (
    <Section tone={p.tone} anchor={p.anchor}>
      <div className="mx-auto max-w-3xl">
        {p.heading ? <h2 className="mb-8 text-3xl font-bold tracking-tight">{p.heading}</h2> : null}
        <div className="divide-y divide-current/15 border-y border-current/15">
          {(p.items ?? []).map((item, i) => (
            <details key={i} className="group py-4">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-lg font-medium [&::-webkit-details-marker]:hidden">
                {item.question}
                <span aria-hidden="true" className="text-xl transition group-open:rotate-45">+</span>
              </summary>
              <div className="flex flex-col gap-3 pt-3 leading-relaxed opacity-80">
                <Paragraphs text={item.answer} />
              </div>
            </details>
          ))}
        </div>
      </div>
    </Section>
  );
}

export type CallToActionProps = { anchor?: string; heading: string; body: string; buttonLabel: string; buttonHref: string; tone: Tone };

export function CallToAction(p: CallToActionProps) {
  return (
    <Section tone={p.tone} anchor={p.anchor}>
      <div className="mx-auto flex max-w-2xl flex-col items-center gap-4 text-center">
        <h2 className="text-3xl font-bold tracking-tight text-balance">{p.heading}</h2>
        {p.body ? <p className="text-lg opacity-80">{p.body}</p> : null}
        <div className="pt-2">
          <CtaButton label={p.buttonLabel} href={p.buttonHref} tone={p.tone} />
        </div>
      </div>
    </Section>
  );
}

export type ImageProps = { src: string; alt: string; caption: string; width: "narrow" | "wide" | "full"; tone: Tone };

export function ImageBlock(p: ImageProps & { editing?: boolean }) {
  const src = safeImageSrc(p.src);
  const width = { narrow: "max-w-2xl", wide: "max-w-5xl", full: "max-w-none" }[p.width] ?? "max-w-5xl";
  return (
    <Section tone={p.tone} className="[&>div]:py-8">
      <figure className={`mx-auto flex flex-col gap-3 ${width}`}>
        {src ? (
          // width/height only reserve a 16:9 box until the image loads; h-auto then keeps its own shape.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt={p.alt ?? ""} width={1600} height={900} loading="lazy" decoding="async" className="h-auto w-full rounded-2xl" />
        ) : p.editing ? (
          <div className="grid aspect-[16/9] place-items-center rounded-2xl border-2 border-dashed border-neutral-300 text-sm text-neutral-500">Add an image URL</div>
        ) : null}
        {p.caption ? <figcaption className="text-center text-sm opacity-70">{p.caption}</figcaption> : null}
      </figure>
    </Section>
  );
}

export type TextProps = { anchor?: string; heading: string; body: string; align: "left" | "center"; tone: Tone };

export function TextBlock(p: TextProps) {
  return (
    <Section tone={p.tone} anchor={p.anchor} className="[&>div]:py-10">
      <div className={`mx-auto flex max-w-3xl flex-col gap-4 text-lg leading-relaxed ${p.align === "center" ? "text-center" : ""}`}>
        {p.heading ? <h2 className="text-3xl font-bold tracking-tight">{p.heading}</h2> : null}
        <Paragraphs text={p.body} className="opacity-85" />
      </div>
    </Section>
  );
}

export function LivoformEmbed({ formId, title, height, editing }: { formId: string; title: string; height: number; editing?: boolean }) {
  const valid = LIVOFORM_ID.test(formId ?? "");
  const h = Math.min(Math.max(Number(height) || 600, 240), 2000);
  return (
    <Section tone="light" className="[&>div]:py-10">
      <div className="mx-auto max-w-2xl">
        {!valid || editing ? (
          <div style={{ minHeight: Math.min(h, 360) }} className="grid place-items-center rounded-2xl border-2 border-dashed border-neutral-300 p-6 text-center text-sm text-neutral-500">
            {valid ? `Livoform form ${formId} appears here on the live page.` : "Add the id of a Livoform form to embed it."}
          </div>
        ) : (
          <iframe
            src={`https://livoform.com/embed/${encodeURIComponent(formId)}`}
            title={title || "Form"}
            loading="lazy"
            style={{ height: h }}
            className="w-full rounded-2xl border border-neutral-200 bg-white"
            sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
          />
        )}
      </div>
    </Section>
  );
}

/** The page footer: the business's sender name and postal address from its profile, when set. */
export function PageFooter({ business, senderName, postalAddress }: { business: string; senderName?: string | null; postalAddress?: string | null }) {
  return (
    <footer className="bg-white text-neutral-500">
      <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-2 border-t border-neutral-200 px-5 py-6 text-sm sm:px-8">
        <span className="flex flex-col gap-0.5">
          <span>© {senderName || business}</span>
          {postalAddress ? <span className="whitespace-pre-line text-xs">{postalAddress}</span> : null}
        </span>
        <a href="https://climbos.app" className="hover:text-neutral-900">Made with climbOS</a>
      </div>
    </footer>
  );
}
