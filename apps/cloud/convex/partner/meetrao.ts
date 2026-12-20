// Meetrao's API v1, as its src/app/api/v1 and convex/apiPublic.ts work. Read only: nothing can be booked, moved or cancelled through it, and webhooks are added by hand in its settings.
import { ask, list, obj, str, web, when, type Door, type Json } from "./http";

export type MeetingType = { id: string; name: string; slug: string; minutes: number; about: string; place: string; on: boolean };
export type Booking = { id: string; reference: string; type: string; minutes: number; startsAt: number; endsAt: number; cancelled: boolean; name: string; email: string; zone: string; place: string; url?: string; rsvp: string; answers: { question: string; value: string }[]; /** Missing in a webhook. */ createdAt?: number };

const go = (d: Door, path: string) => ask("meetrao", d, `/api/v1${path}`);
export const types = async (d: Door) => list((await go(d, "/meetings")).data).map((m): MeetingType => ({ id: str(m.id, 64), name: str(m.name, 200), slug: str(m.slug, 100), minutes: Number(m.duration_minutes) || 0, about: str(m.description, 1000), place: str(m.location, 40), on: m.is_active === true }));
/** The API doesn't say whose key it is. */
export async function check(d: Door) { const n = (await types(d)).length; return { name: `${n} meeting ${n === 1 ? "type" : "types"}` }; }

/** In order of when they start, at most 200. `next` is where the following ones begin. */
export async function bookings(d: Door, from: number, to: number) {
  const r = await go(d, `/bookings?${new URLSearchParams({ from: new Date(from).toISOString(), to: new Date(to).toISOString(), limit: "200" })}`), items = list(r.data).map(booking).filter((b) => b !== null), last = items.at(-1)?.startsAt;
  // The next page starts at the last moment again, as two meetings can start together. Ones seen twice change nothing.
  return { items, next: r.has_more === true && last !== undefined ? (last > from ? last : from + 1) : null };
}
function booking(b: Json): Booking | null {
  const startsAt = when(b.starts_at), endsAt = when(b.ends_at), id = str(b.id, 64);
  if (!id || startsAt === null || endsAt === null) return null;
  return {
    id, reference: str(b.reference, 64), type: str(b.meeting_name, 200) || "Meeting", minutes: Number(b.duration_minutes) || 0, startsAt, endsAt, cancelled: b.status === "cancelled", name: str(b.guest_name, 200), email: str(b.guest_email, 254), zone: str(b.guest_timezone, 64),
    place: str(b.location_detail, 500) || str(b.location, 40).replace(/_/g, " "), url: web(b.meet_url), rsvp: str(b.guest_rsvp, 40), answers: list(b.answers).slice(0, 50).map((a) => ({ question: str(a.label, 300), value: str(a.value, 1000) })),
    ...(when(b.created_at) ? { createdAt: when(b.created_at)! } : {}),
  };
}
/** The booking in a webhook. Null for the test message and anything unknown. */
export const heard = (body: Json): Booking | null => /^booking\.(created|changed|cancelled)$/.test(str(body.event)) ? booking(obj(body.data)) : null;
