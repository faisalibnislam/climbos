"use client";
// Asks for an invitation from any page. The sign-in page thanks them, and asks for a little more if they like.
import { useState } from "react";
import { call, Problem } from "@/lib/call";
import { ASKED } from "@/screens/asked";
import { btn, cx } from "./look";

export function Request({ onLime, center }: { onLime?: boolean; center?: boolean }) {
  const [email, setEmail] = useState(""), [busy, setBusy] = useState(false), [wrong, setWrong] = useState("");
  const send = async () => {
    setBusy(true); setWrong("");
    try {
      const { key } = await call("requests.ask", { email });
      sessionStorage.setItem(ASKED, JSON.stringify({ email: email.trim(), key }));
      location.assign("/sign-in?new=1");
    } catch (e) { setWrong(e instanceof Problem ? e.message : "That didn’t work. Try again."); setBusy(false); }
  };
  return (
    <form className={cx("w-full max-w-[460px]", center && "mx-auto")} onSubmit={(e) => { e.preventDefault(); if (!busy) void send(); }}>
      <div className="flex gap-2.5 max-sm:flex-col">
        <input type="email" name="email" required autoComplete="email" maxLength={254} aria-label="Your email address" aria-invalid={Boolean(wrong)} aria-describedby={wrong ? "request-wrong" : undefined} placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)}
          className="h-11 min-w-0 flex-1 rounded-control border border-line-3 bg-white px-3.5 text-[15px] text-lime-ink shadow-xs placeholder:text-[#62685d] max-sm:flex-none max-sm:text-[16px]" />
        <button type="submit" disabled={busy} className={cx(btn, onLime ? "bg-lime-ink text-white hover:bg-[#2f3c29]" : "bg-lime text-lime-ink hover:bg-lime-hover")}>{busy ? "Sending…" : "Request an invitation"}</button>
      </div>
      {wrong && <p id="request-wrong" role="alert" className="mt-2 text-left text-ui font-medium text-red">{wrong}</p>}
    </form>
  );
}
