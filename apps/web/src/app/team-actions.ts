"use server";

// Settings › Team: one team, three roles (migration 20261201060000). The
// database functions check who may do what; these only shape the input and
// turn errors into plain words.
import { refresh } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { userMessage } from "@/lib/db-errors";
import type { FormState } from "./actions";

const UUID = /^[0-9a-f-]{36}$/i;

function text(fd: FormData, key: string, max = 200): string {
  return String(fd.get(key) ?? "").trim().slice(0, max);
}

const pickRole = (v: string): "admin" | "member" | null => (v === "admin" || v === "member" ? v : null);

/** Adds someone by email as an Admin or Member: at once if they've signed in before, else when they first sign in on a Mac. */
export async function addTeamMember(_: FormState, fd: FormData): Promise<FormState> {
  const email = text(fd, "email").toLowerCase();
  const role = pickRole(text(fd, "role", 10));
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter a valid email address." };
  if (!role) return { error: "Choose Admin or Member." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("team_add", { email_in: email, role_in: role });
  if (error) return { error: userMessage(error, "We couldn't add them. Try again.") };
  refresh();
  const label = role === "admin" ? "an Admin" : "a Member";
  return {
    ok: data === "added" ? `${email} is now ${label}.` : `${email} joins as ${label} when they first sign in to climbOS on their Mac.`,
  };
}

/** Admin <-> Member. */
export async function setTeamRole(_: FormState, fd: FormData): Promise<FormState> {
  const target = text(fd, "user", 60);
  const role = pickRole(text(fd, "role", 10));
  if (!UUID.test(target) || !role) return { error: "Choose Admin or Member." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("team_set_role", { target, role_in: role });
  if (error) return { error: userMessage(error, "We couldn't change their role. Try again.") };
  refresh();
  return { ok: role === "admin" ? "They're an Admin now." : "They're a Member now." };
}

/** Takes someone off the team (every workspace at once). */
export async function removeTeamMember(_: FormState, fd: FormData): Promise<FormState> {
  const target = text(fd, "user", 60);
  if (!UUID.test(target)) return { error: "They're not on the team." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("team_remove", { target });
  if (error) return { error: userMessage(error, "We couldn't remove them. Try again.") };
  refresh();
  return { ok: "Removed from the team." };
}

/** Withdraws an email that was added but hasn't signed in yet. */
export async function cancelTeamInvite(_: FormState, fd: FormData): Promise<FormState> {
  const email = text(fd, "email").toLowerCase();
  const supabase = await createClient();
  const { error } = await supabase.rpc("team_cancel_invite", { email_in: email });
  if (error) return { error: userMessage(error, "We couldn't cancel it. Try again.") };
  refresh();
  return { ok: "Cancelled." };
}

/** The Owner hands the team to someone on it; the Owner becomes an Admin. */
export async function transferOwnership(_: FormState, fd: FormData): Promise<FormState> {
  const target = text(fd, "user", 60);
  if (!UUID.test(target)) return { error: "Choose someone on the team." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("team_transfer_ownership", { target });
  if (error) return { error: userMessage(error, "We couldn't hand over ownership. Try again.") };
  refresh();
  return { ok: "Ownership handed over. You're an Admin now." };
}
