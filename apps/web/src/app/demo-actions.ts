"use server";

import { headers } from "next/headers";
import { createPublicClient } from "@/lib/supabase/public";
import { memoryRateHit } from "@/lib/rate-limit";
import { withValues } from "@/lib/form-values";
import type { FormState } from "./actions";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const READABLE = new Set(["22023", "P0001"]);

function text(fd: FormData, key: string, max: number): string {
  return String(fd.get(key) ?? "").trim().slice(0, max);
}

/**
 * "Request a demo" from climbos.app/demo. Anyone may send it; the database
 * (request_demo, migration 20261129360000) checks the input, keeps one open
 * request per email and caps the whole form at 60 an hour.
 */
export async function requestDemo(_: FormState, fd: FormData): Promise<FormState> {
  // A field people never see. Bots that fill every field get a quiet "thanks".
  if (text(fd, "company_url", 200)) return { ok: "sent" };

  const name = text(fd, "name", 120);
  const email = text(fd, "email", 254).toLowerCase();
  if (!name) return withValues(fd, { error: "Enter your name." });
  if (!EMAIL.test(email)) return withValues(fd, { error: "Enter a valid email address." });

  // A few tries per address per server instance; the database has the overall cap.
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!memoryRateHit(`demo:${ip}`, 5, 60 * 60_000)) return withValues(fd, { error: "You've sent a few requests already. We'll be in touch soon." });

  const { error } = await createPublicClient().rpc("request_demo", {
    name_in: name,
    email_in: email,
    company_in: text(fd, "company", 160) || null,
    website_in: text(fd, "website", 300) || null,
    message_in: text(fd, "message", 2000) || null,
  });
  if (error) {
    if (error.code && READABLE.has(error.code)) return withValues(fd, { error: error.message });
    console.error("[demo] request failed", error.code ?? "", error.message);
    return withValues(fd, { error: "That didn't go through. Please try again in a moment." });
  }
  return { ok: "sent" };
}
