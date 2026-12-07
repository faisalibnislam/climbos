// Desktop twin of team-actions.ts (docs/stage4-conversion.md, "Actions").
//
// In the Mac app the team lives in the sign-in service (Google sign-in,
// apps/auth): Settings › Team shows LocalTeam, which talks to the engine's
// /__climbos/team endpoints. These keep the web form's names and answers for
// anything still calling them, through the same endpoints, so the service
// decides who may do what and its messages come back. Handing ownership over
// goes through the service too (G38); the old Owner becomes an Admin.
import { refresh } from "next/cache";
import { EngineError, engineApi } from "@/desktop/data/engine";
import { createClient } from "@/lib/supabase/server";
import type { FormState } from "./actions";

const text = (fd: FormData, key: string, max = 200) => String(fd.get(key) ?? "").trim().slice(0, max);
const pickRole = (v: string): "admin" | "member" | null => (v === "admin" || v === "member" ? v : null);

async function change(path: `/__climbos/team/${string}`, body: Record<string, unknown>, fallback: string): Promise<FormState> {
  try {
    const r = await engineApi<{ message?: string }>(path, body);
    refresh();
    return { ok: r.message ?? "Done." };
  } catch (e) {
    return { error: e instanceof EngineError ? e.message : fallback };
  }
}

/** The email of someone on the team, from their user id (the service works by email). */
async function emailOf(userId: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return null;
  const { data } = await (await createClient()).rpc("team_list");
  const row = ((data ?? []) as { user_id?: string | null; email?: string | null }[]).find((p) => p.user_id === userId);
  return row?.email ?? null;
}

export async function addTeamMember(_: FormState, fd: FormData): Promise<FormState> {
  const email = text(fd, "email").toLowerCase();
  const role = pickRole(text(fd, "role", 10));
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter a valid email address." };
  if (!role) return { error: "Choose Admin or Member." };
  return change("/__climbos/team/invite", { email, role }, "We couldn't add them. Try again.");
}

export async function setTeamRole(_: FormState, fd: FormData): Promise<FormState> {
  const role = pickRole(text(fd, "role", 10));
  const email = await emailOf(text(fd, "user", 60));
  if (!email || !role) return { error: "Choose Admin or Member." };
  return change("/__climbos/team/role", { email, role }, "We couldn't change their role. Try again.");
}

export async function removeTeamMember(_: FormState, fd: FormData): Promise<FormState> {
  const email = await emailOf(text(fd, "user", 60));
  if (!email) return { error: "They're not on the team." };
  return change("/__climbos/team/remove", { email }, "We couldn't remove them. Try again.");
}

export async function cancelTeamInvite(_: FormState, fd: FormData): Promise<FormState> {
  const email = text(fd, "email").toLowerCase();
  if (!email) return { error: "We couldn't cancel it. Try again." };
  return change("/__climbos/team/remove", { email }, "We couldn't cancel it. Try again.");
}

export async function transferOwnership(_: FormState, fd: FormData): Promise<FormState> {
  const email = await emailOf(text(fd, "user", 60));
  if (!email) return { error: "They're not on the team." };
  return change("/__climbos/team/transfer", { email }, "We couldn't hand over ownership. Try again.");
}
