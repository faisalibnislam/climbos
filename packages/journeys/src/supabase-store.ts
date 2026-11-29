// The send runner's storage on Supabase. Needs a service-role client (the web
// app's lib/supabase/admin.ts, or the worker's SUPABASE_URL and
// SUPABASE_SECRET_KEY): claim_due_enrollments and receipt writes are not
// open to signed-in users.
//
// Every Supabase error throws. Reading nothing because a query failed would
// look like "no suppression", "no receipts" or "contact deleted", so the
// runner would send when it shouldn't or stop for good; a thrown error makes
// it defer the enrollment and try again.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Contact } from "@climbos/messaging";
import type { ClaimedEnrollment, ReceiptRow, ReceiptStatus, RunnerJourney, RunnerStore } from "./runner";
import { journeyFromRows, type JourneyRow, type SenderDefaults, type StepRow } from "./rows";

type Failed = { error: { message: string } | null };

/** Throws when Supabase reported an error. */
function must<T extends Failed>(what: string, res: T): T {
  if (res.error) throw new Error(`Couldn't ${what}: ${res.error.message}`);
  return res;
}

export function supabaseRunnerStore(db: SupabaseClient): RunnerStore {
  return {
    async claimDue(limit) {
      const { data, error } = await db.rpc("claim_due_enrollments", { max_rows: limit, lease_seconds: 300 });
      if (error) throw new Error(`Couldn't claim enrollments: ${error.message}`);
      return ((data ?? []) as Record<string, unknown>[]).map(
        (r): ClaimedEnrollment => ({
          id: String(r.id),
          workspaceId: String(r.workspace_id),
          journeyId: String(r.journey_id),
          contactId: String(r.contact_id),
          startedAt: String(r.started_at),
          attempts: Number(r.attempts ?? 0),
        }),
      );
    },

    async loadJourney(journeyId) {
      const { data: j } = must("load the journey", await db.from("journeys").select("*, workspaces(name)").eq("id", journeyId).maybeSingle());
      if (!j) return null;
      const { data: steps } = must("load the journey's steps", await db.from("journey_steps").select("*").eq("journey_id", journeyId).order("position").order("created_at"));
      const business = (j.workspaces as { name: string } | null)?.name ?? "";
      // The business profile's sender name and postal address fill what the journey leaves empty.
      const { data: profile } = must(
        "load the business profile",
        await db.from("business_profiles").select("sender_name, postal_address").eq("workspace_id", j.workspace_id).maybeSingle(),
      );
      // The workspace's own verified domain, when it has one (sending_domains).
      const { data: own } = must("look up the sending domain", await db.rpc("workspace_from_address", { ws: j.workspace_id }));
      const fromEmail = typeof own === "string" && own ? own : null;
      return { ...journeyFromRows(j as JourneyRow, (steps ?? []) as StepRow[], business, (profile ?? {}) as SenderDefaults), fromEmail } as RunnerJourney;
    },

    async loadContact(contactId) {
      const { data: c } = must(
        "load the contact",
        await db
          .from("contacts")
          .select("id, workspace_id, full_name, email, phone, consent, kind, unsubscribed_at, marketing_channels, companies(country)")
          .eq("id", contactId)
          .maybeSingle(),
      );
      if (!c) return null;
      const contact: Contact = {
        id: c.id,
        email: c.email,
        phone: c.phone,
        firstName: c.full_name?.trim().split(/\s+/)[0] ?? null,
        consent: c.consent,
        kind: c.kind,
        country: (c.companies as unknown as { country: string | null } | null)?.country ?? null,
        unsubscribed: c.unsubscribed_at !== null,
        marketingChannels: (c.marketing_channels as Contact["marketingChannels"]) ?? null,
      };
      let suppressed = false;
      if (c.email) {
        const email = c.email.toLowerCase();
        const { count } = must(
          "check the do-not-contact list",
          await db
            .from("suppressions")
            .select("id", { count: "exact", head: true })
            .eq("workspace_id", c.workspace_id)
            .in("value", [email, email.split("@")[1] ?? email]),
        );
        if (count == null) throw new Error("Couldn't check the do-not-contact list: no count came back.");
        suppressed = count > 0;
      }
      return { contact, suppressed };
    },

    async receipts(enrollmentId) {
      const { data } = must(
        "load the receipts",
        await db.from("message_receipts").select("id, step_id, status, sent_at, created_at, opened_at").eq("enrollment_id", enrollmentId),
      );
      return (data ?? []).map(
        (r): ReceiptRow => ({
          id: r.id,
          stepId: r.step_id,
          status: r.status as ReceiptStatus,
          sentAt: r.sent_at,
          createdAt: r.created_at,
          opened: r.opened_at !== null,
        }),
      );
    },

    async stats(workspaceId, windowHours) {
      const since = new Date(Date.now() - windowHours * 3_600_000).toISOString();
      const count = async (statuses: string[]) => {
        const { count } = must(
          "count recent messages",
          await db
            .from("message_receipts")
            .select("id", { count: "exact", head: true })
            .eq("workspace_id", workspaceId)
            .in("status", statuses)
            .gte("created_at", since),
        );
        if (count == null) throw new Error("Couldn't count recent messages: no count came back.");
        return count;
      };
      const [sentOnly, bounced, complaints] = await Promise.all([count(["sent"]), count(["bounced"]), count(["complained"])]);
      // Bounced and complained messages were sent too.
      return { sent: sentOnly + bounced + complaints, bounced, complaints };
    },

    async insertReceipt(r) {
      const { data, error } = await db
        .from("message_receipts")
        .insert({
          workspace_id: r.workspaceId,
          journey_id: r.journeyId,
          enrollment_id: r.enrollmentId,
          contact_id: r.contactId,
          step_id: r.stepId,
          channel: r.channel,
          to_address: r.toAddress,
          subject: r.subject,
          idempotency_key: r.idempotencyKey,
          status: r.status,
          reason: r.reason,
        })
        .select("id, status")
        .single();
      if (data) return { id: data.id, status: data.status as ReceiptStatus, created: true };
      if (error?.code !== "23505") throw new Error(`Couldn't write the receipt: ${error?.message}`);
      const { data: existing } = must("read the existing receipt", await db.from("message_receipts").select("id, status").eq("idempotency_key", r.idempotencyKey).single());
      if (!existing) throw new Error("Couldn't read the existing receipt.");
      return { id: existing.id, status: existing.status as ReceiptStatus, created: false };
    },

    async updateReceipt(id, patch) {
      const { error } = await db
        .from("message_receipts")
        .update({
          status: patch.status,
          reason: patch.reason ?? null,
          ...(patch.provider ? { provider: patch.provider } : {}),
          ...(patch.providerMessageId ? { provider_message_id: patch.providerMessageId } : {}),
          ...(patch.sentAt ? { sent_at: patch.sentAt } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq("id", id);
      if (error) throw new Error(`Couldn't update the receipt: ${error.message}`);
    },

    async updateEnrollment(id, patch) {
      const { error } = await db
        .from("journey_enrollments")
        .update({
          ...(patch.state ? { state: patch.state } : {}),
          ...(patch.stateReason !== undefined ? { state_reason: patch.stateReason } : {}),
          next_send_at: patch.nextSendAt,
          ...(patch.attempts !== undefined ? { attempts: patch.attempts } : {}),
          locked_until: null,
        })
        .eq("id", id);
      if (error) throw new Error(`Couldn't update the enrollment: ${error.message}`);
    },

    async pauseJourney(id, reason) {
      must("pause the journey", await db.from("journeys").update({ status: "paused", paused_reason: reason, activation_approval_id: null }).eq("id", id).eq("status", "active"));
    },
  };
}
