"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { SubmitButton } from "@/components/submit-button";
import { ErrorText, Field, inputLgClass, textareaClass } from "@/components/ui";
import { IconCheck } from "@/components/icons";

/**
 * Where the form goes: the climbOS relay (apps/relay/src/demo.ts, G38), which keeps the request for the team's Macs
 * (Admin › Demo requests). It checks the hidden field, when the form was shown, and how often an address sends.
 */
export const DEMO_REQUEST_URL = process.env.NEXT_PUBLIC_DEMO_REQUEST_URL || "https://sync.climbos.app/v1/demo-requests";

type State = { ok?: boolean; error?: string } | null;
const FIELDS = ["name", "email", "company", "website", "message", "company_url"] as const;

export function DemoForm() {
  const [state, setState] = useState<State>(null);
  const [sending, setSending] = useState(false);
  // When the form was shown: the relay refuses forms sent within seconds (bots) or after a day.
  const shownAt = useRef(0);
  useEffect(() => {
    shownAt.current = Date.now();
  }, []);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const body: Record<string, unknown> = Object.fromEntries(FIELDS.map((k) => [k, String(fd.get(k) ?? "").trim()]));
    if (!body.name) return setState({ error: "Enter your name." });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.email))) return setState({ error: "Enter a valid email address." });
    body.t = shownAt.current;
    setSending(true);
    try {
      const r = await fetch(DEMO_REQUEST_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      setState(r.ok ? { ok: true } : { error: j.error ?? "That didn't go through. Please try again in a moment." });
    } catch {
      setState({ error: "That didn't go through. Check your connection and try again." });
    } finally {
      setSending(false);
    }
  };

  if (state?.ok) {
    return (
      <div role="status" className="flex flex-col items-start gap-2">
        <span className="grid size-10 place-items-center rounded-control bg-lime-soft text-sage">
          <IconCheck />
        </span>
        <h2 className="text-title">Thanks, we&apos;ve got your request</h2>
        <p className="text-body text-fg-2">We&apos;ll email you soon to set up a time. Bring your website address and we&apos;ll show you climbOS on your own business.</p>
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Your name">
          <input name="name" required maxLength={120} autoComplete="name" className={inputLgClass} />
        </Field>
        <Field label="Work email">
          <input name="email" type="email" required maxLength={254} autoComplete="email" className={inputLgClass} />
        </Field>
        <Field label="Business name">
          <input name="company" maxLength={160} autoComplete="organization" className={inputLgClass} />
        </Field>
        <Field label="Website">
          <input name="website" maxLength={300} inputMode="url" autoComplete="url" placeholder="yourbusiness.com" className={inputLgClass} />
        </Field>
      </div>
      <Field label="What do you want to grow? (optional)">
        <textarea name="message" maxLength={2000} rows={4} placeholder="More bookings, more leads for our sales team, a better website…" className={textareaClass} />
      </Field>
      {/* Hidden from people; only bots fill it in. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 overflow-hidden">
        <label>
          Company URL
          <input name="company_url" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <ErrorText>{state?.error}</ErrorText>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton size="lg" pending={sending}>Request a demo</SubmitButton>
        <p className="text-meta text-fg-2 [text-wrap:pretty]">
          We only use these details to contact you about climbOS. See our <a href="/privacy" className="underline underline-offset-2 hover:text-fg">privacy policy</a>.
        </p>
      </div>
    </form>
  );
}
