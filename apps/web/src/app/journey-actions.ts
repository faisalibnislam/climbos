"use server";

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { JOURNEY_TEMPLATES } from "@climbos/messaging";
import { senderDefaults, validTimeZone } from "@/lib/business-profile";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { audience, filterPeople, needsLink, TEMPLATE_CHOICES, type ContactRow, type JourneyKind } from "@/lib/journeys";
import type { FormState } from "./actions";

const s = (fd: FormData, k: string, max = 300) => String(fd.get(k) ?? "").trim().slice(0, max);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONDITIONS = new Set(["always", "not_purchased", "not_opened"]);

async function editable(fd: FormData) {
  const ws = await workspaceBySlug(s(fd, "slug", 60));
  if (!ws || ws.role === "viewer") return null;
  return ws;
}

/** The journey, if it is in this workspace (row-level security also checks). */
async function journeyIn(wsId: string, id: string) {
  if (!UUID.test(id)) return null;
  const supabase = await createClient();
  const { data } = await supabase.from("journeys").select("id, status, channel, link_url").eq("id", id).eq("workspace_id", wsId).maybeSingle();
  return data;
}

function dbError(message: string | undefined, fallback: string): string {
  // Our own trigger and function messages are written for people; others aren't.
  if (message && /^(Pause the journey|Add |Every email|Only owners|This journey|Journey not found)/.test(message)) return message;
  return fallback;
}

/** The platform's default quiet hours (platform_settings), or 21:00 to 08:00. */
async function defaultQuietHours(supabase: Awaited<ReturnType<typeof createClient>>): Promise<{ start: number; end: number }> {
  const { data } = await supabase.rpc("platform_defaults");
  const q = (data as { quiet_hours_default?: { start?: unknown; end?: unknown } } | null)?.quiet_hours_default;
  const hour = (v: unknown, d: number) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 23 ? v : d);
  return { start: hour(q?.start, 21), end: hour(q?.end, 8) };
}

export async function createJourney(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can create journeys." };
  const kind = s(fd, "kind", 30) as JourneyKind;
  if (!TEMPLATE_CHOICES.some((t) => t.kind === kind)) return { error: "Pick a starting point." };
  const template = JOURNEY_TEMPLATES[kind]({ name: ws.name });
  const name = s(fd, "name", 120) || template.name;
  const user = await currentUser();
  const supabase = await createClient();
  // New journeys start from the business profile's sender details and the platform's default quiet hours.
  const [profile, quiet] = await Promise.all([senderDefaults(supabase, ws.id), defaultQuietHours(supabase)]);
  const browserTz = s(fd, "timezone", 64);
  const timezone = profile.time_zone || (validTimeZone(browserTz) ? browserTz : "Europe/London");
  const { data: j, error } = await supabase
    .from("journeys")
    .insert({
      workspace_id: ws.id,
      name,
      kind,
      channel: "email",
      quiet_start: quiet.start,
      quiet_end: quiet.end,
      timezone,
      from_name: profile.sender_name || ws.name,
      postal_address: profile.postal_address,
      created_by: user?.id,
    })
    .select("id")
    .single();
  if (error || !j) return { error: "We couldn't create the journey." };
  const { error: stepError } = await supabase.from("journey_steps").insert(
    template.steps.map((st, i) => ({
      workspace_id: ws.id,
      journey_id: j.id,
      position: i,
      wait_hours: st.waitHours,
      subject: st.subject ?? null,
      body: st.body,
      condition: st.condition ?? "always",
    })),
  );
  if (stepError) return { error: "The journey was created but its steps weren't. Add them by hand." };
  redirect(`/app/${ws.slug}/journeys/${j.id}`);
}

export async function saveJourneySettings(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can change journeys." };
  const j = await journeyIn(ws.id, s(fd, "id", 60));
  if (!j) return { error: "Journey not found." };
  if (j.status === "active") return { error: "Pause the journey before changing it." };

  const name = s(fd, "name", 120);
  if (!name) return { error: "Give the journey a name." };
  const quiet = s(fd, "quiet", 10) === "on";
  const qs = Number(s(fd, "quiet_start", 2));
  const qe = Number(s(fd, "quiet_end", 2));
  if (quiet && (!Number.isInteger(qs) || !Number.isInteger(qe) || qs < 0 || qs > 23 || qe < 0 || qe > 23)) {
    return { error: "Quiet hours are whole hours from 0 to 23." };
  }
  const timezone = s(fd, "timezone", 64) || "Europe/London";
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: timezone });
  } catch {
    return { error: "That time zone isn't recognised. Use a name like Europe/London." };
  }
  const replyTo = s(fd, "reply_to", 200);
  if (replyTo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyTo)) return { error: "Enter a valid reply-to address." };
  let link = s(fd, "link_url", 500);
  if (link && !/^https?:\/\//.test(link)) link = `https://${link}`;
  if (link) {
    try {
      new URL(link);
    } catch {
      return { error: "Enter a valid link, like acme.com/shop." };
    }
  }

  const supabase = await createClient();
  // Empty sender details fall back to the business profile.
  const profile = await senderDefaults(supabase, ws.id);
  const { error } = await supabase
    .from("journeys")
    .update({
      name,
      quiet_start: quiet ? qs : null,
      quiet_end: quiet ? qe : null,
      timezone,
      from_name: s(fd, "from_name", 120) || null,
      reply_to: replyTo || null,
      postal_address: s(fd, "postal_address", 500) || profile.postal_address || null,
      link_url: link || null,
    })
    .eq("id", j.id);
  if (error) return { error: dbError(error.message, "We couldn't save the settings.") };
  refresh();
  return { ok: "Saved" };
}

export async function saveStep(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can change journeys." };
  const id = s(fd, "step_id", 60);
  if (!UUID.test(id)) return { error: "Step not found." };
  const amount = Number(s(fd, "wait", 6));
  const unit = s(fd, "unit", 6) === "days" ? 24 : 1;
  const waitHours = Math.round(amount * unit);
  if (!Number.isFinite(waitHours) || waitHours < 0 || waitHours > 8760) return { error: "The wait is between 0 hours and 365 days." };
  const condition = s(fd, "condition", 20);
  const body = s(fd, "body", 10000);
  if (!body) return { error: "Write the message." };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("journey_steps")
    .update({
      subject: s(fd, "subject", 200) || null,
      body,
      wait_hours: waitHours,
      condition: CONDITIONS.has(condition) ? condition : "always",
    })
    .eq("id", id)
    .eq("workspace_id", ws.id)
    .select("id");
  if (error) return { error: dbError(error.message, "We couldn't save the step.") };
  if (!data?.length) return { error: "Step not found." };
  refresh();
  return { ok: "Saved" };
}

export async function addStep(fd: FormData): Promise<void> {
  const ws = await editable(fd);
  if (!ws) return;
  const j = await journeyIn(ws.id, s(fd, "id", 60));
  if (!j || j.status === "active") return;
  const supabase = await createClient();
  const { data: last } = await supabase.from("journey_steps").select("position").eq("journey_id", j.id).order("position", { ascending: false }).limit(1);
  await supabase.from("journey_steps").insert({
    workspace_id: ws.id,
    journey_id: j.id,
    position: (last?.[0]?.position ?? -1) + 1,
    wait_hours: 48,
    subject: "A quick follow-up",
    body: "Hi {{firstName}},\n\n\n\n{{business}}",
    condition: "always",
  });
  refresh();
}

export async function deleteStep(fd: FormData): Promise<void> {
  const ws = await editable(fd);
  if (!ws) return;
  const id = s(fd, "step_id", 60);
  if (!UUID.test(id)) return;
  const supabase = await createClient();
  await supabase.from("journey_steps").delete().eq("id", id).eq("workspace_id", ws.id);
  refresh();
}

export async function enrollContacts(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can add people to journeys." };
  const j = await journeyIn(ws.id, s(fd, "id", 60));
  if (!j) return { error: "Journey not found." };
  const user = await currentUser();
  const supabase = await createClient();
  const [{ data: contacts }, { data: sup }, { data: existing }] = await Promise.all([
    supabase
      .from("contacts")
      .select("id, full_name, email, phone, consent, kind, unsubscribed_at, marketing_channels, companies(country)")
      .eq("workspace_id", ws.id)
      .limit(5000),
    supabase.from("suppressions").select("value").eq("workspace_id", ws.id),
    supabase.from("journey_enrollments").select("contact_id").eq("journey_id", j.id),
  ]);
  const people = filterPeople((contacts ?? []) as unknown as ContactRow[], {
    q: s(fd, "q", 100),
    consent: s(fd, "consent", 30),
    kind: s(fd, "kind", 20),
  });
  const { eligible, blocked } = audience(
    people,
    j.channel as "email",
    new Set((sup ?? []).map((r) => r.value)),
    new Set((existing ?? []).map((r) => r.contact_id)),
  );
  if (!eligible.length) {
    return { error: blocked.length ? `No one in this filter can be added: ${blocked[0].reason}` : "Everyone in this filter is already in the journey." };
  }
  const rows = eligible.map((contact_id) => ({ workspace_id: ws.id, journey_id: j.id, contact_id, created_by: user?.id }));
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await supabase.from("journey_enrollments").upsert(rows.slice(i, i + 500), { onConflict: "journey_id,contact_id", ignoreDuplicates: true });
    if (error) return { error: "We couldn't add everyone. Try again." };
  }
  refresh();
  const skipped = blocked.reduce((n, b) => n + b.count, 0);
  return { ok: `Added ${eligible.length} ${eligible.length === 1 ? "person" : "people"}${skipped ? `; ${skipped} can't be emailed` : ""}.` };
}

export async function stopEnrollment(fd: FormData): Promise<void> {
  const ws = await editable(fd);
  if (!ws) return;
  const id = s(fd, "enrollment_id", 60);
  if (!UUID.test(id)) return;
  const supabase = await createClient();
  await supabase.from("journey_enrollments").update({ state: "stopped", state_reason: "Removed by a person." }).eq("id", id).eq("workspace_id", ws.id);
  refresh();
}

export async function requestActivation(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can turn journeys on." };
  const j = await journeyIn(ws.id, s(fd, "id", 60));
  if (!j) return { error: "Journey not found." };
  const supabase = await createClient();
  const { data: steps } = await supabase.from("journey_steps").select("subject, body").eq("journey_id", j.id);
  if (needsLink(steps ?? []) && !j.link_url) return { error: "Some steps use {{link}}. Add the link in the settings first." };
  const { error } = await supabase.rpc("request_journey_activation", { j: j.id });
  if (error) return { error: dbError(error.message, "We couldn't send the request.") };
  refresh();
  return { ok: "Sent for approval. It goes live once an owner or editor approves it in Approvals." };
}

export async function pauseJourney(fd: FormData): Promise<void> {
  const ws = await editable(fd);
  if (!ws) return;
  const j = await journeyIn(ws.id, s(fd, "id", 60));
  if (!j) return;
  const supabase = await createClient();
  await supabase.rpc("pause_journey", { j: j.id, why: "Paused by a person." });
  refresh();
}

export async function deleteJourney(fd: FormData): Promise<void> {
  const ws = await editable(fd);
  if (!ws) return;
  const j = await journeyIn(ws.id, s(fd, "id", 60));
  if (!j || j.status === "active") return;
  const supabase = await createClient();
  await supabase.from("journeys").delete().eq("id", j.id);
  redirect(`/app/${ws.slug}/journeys`);
}
