// Stand-ins for Livoform, Meetrao, Influaincer and Involets, with made-up people. Run on its own: node --import tsx test/products.ts
import { createServer } from "node:http";

const DAY = 86_400_000, HOUR = 3_600_000, now = Date.now(), iso = (t: number) => new Date(t).toISOString(), noon = new Date().setHours(12, 0, 0, 0);
type Json = Record<string, unknown>;
const stamp = now.toString(36); // new answers each time this starts
const forms = [{ id: "f_demo", title: "Book a demo", status: "live", url: "https://livoform.com/f/demo", completed: 3 }, { id: "f_news", title: "Newsletter sign-up", status: "live", url: "https://livoform.com/f/news", completed: 1 }];
const questions: Record<string, Json[]> = {
  f_demo: [{ id: "q1", key: "name", type: "name", title: "Your name" }, { id: "q2", key: "email", type: "email", title: "Work email" }, { id: "q3", key: "company", type: "company", title: "Company" }, { id: "q4", key: null, type: "long", title: "What would you like to see?" }, { id: "q5", key: null, type: "yes-no", title: "May we email you about new features?" }],
  f_news: [{ id: "n1", key: "email", type: "email", title: "Email" }],
};
const answer = (form: string, n: number, hours: number, said: [string, string, string][]) => ({ id: `r${stamp}_${form}_${n}`, submittedAt: iso(now - hours * HOUR), respondent: {}, viewUrl: `https://livoform.com/r/${n}`, answers: said.map(([questionId, question, value]) => ({ questionId, question, value })) });
const people: [string, string, string, string, string][] = [["Mara Field", "mara@fieldworks.test", "Fieldworks", "How the reports look for our clients", "Yes"], ["Tom Reyes", "tom@brightside.test", "Brightside", "Pricing for two websites", "No"], ["Ines Costa", "", "Costa Studio", "A quick tour", "Yes"]];
const replies: Record<string, ReturnType<typeof answer>[]> = {
  f_demo: people.map(([name, email, company, wish, yes], i) => answer("f_demo", i, 3 + i * 20, [["q1", "Your name", name], ["q2", "Work email", email], ["q3", "Company", company], ["q4", "What would you like to see?", wish], ["q5", "May we email you about new features?", yes]])),
  f_news: [answer("f_news", 0, 50, [["n1", "Email", "hello@fieldworks.test"]])],
};
const booking = (n: number, starts: number, name: string, email: string, more: Json = {}) => ({ id: `b_${n}`, reference: `MT-${1040 + n}`, meeting_name: n % 2 ? "Intro call" : "Product demo", duration_minutes: 30, starts_at: iso(starts), ends_at: iso(starts + HOUR / 2), status: "confirmed", guest_name: name, guest_email: email, guest_timezone: "America/New_York", location: "google_meet", meet_url: `https://meet.example.com/b${n}`, guest_rsvp: "accepted", answers: [{ label: "What should we talk about?", value: "Our new website" }], created_at: iso(now - 3 * DAY), ...more });
const bookings = [booking(1, noon - 2 * DAY, "Tom Reyes", "tom@brightside.test"), booking(2, noon + DAY, "Mara Field", "mara@fieldworks.test"), booking(3, noon + 2 * DAY + 3 * HOUR, "Ines Costa", "ines@costa.test"), booking(4, noon + 3 * DAY, "Sol Park", "sol@parkhouse.test", { status: "cancelled" })];
const post = (n: number, at: number, text: string, done = false, more: Json = {}) => ({ id: `p_${n}`, idea: text.slice(0, 60), status: done ? "published" : "scheduled", plannedFor: iso(at), variants: [{ id: `v_${n}`, network: n % 2 ? "linkedin" : "instagram", status: done ? "published" : "scheduled", text, scheduledAt: iso(at), ...(done ? { publishedAt: iso(at), externalUrl: `https://example.com/p/${n}` } : {}) }], ...more });
const posts = [post(1, noon - 6 * DAY, "Three small fixes that raised sign-ups on a client's website.", true), post(2, noon - 3 * DAY, "Before and after: a calmer checkout page.", true), post(3, noon + DAY, "What 50 simulated visitors noticed first on our own home page."), post(4, noon + 2 * DAY, "We are looking for a designer who likes plain words.", false, { issues: [{ message: "The picture is too small for Instagram." }] })];
const customers = new Map<string, { id: string; name: string; email: string; reference: string }>(), invoices: Json[] = [], made = new Map<string, Json>();
let number = 40;

function reply(path: string, q: URLSearchParams, method: string, body: Json, key: string): { status?: number; body: Json } {
  const m = (r: RegExp) => r.exec(path), none = { status: 404, body: { error: { code: "not_found", message: "Not here" } } }, between = (t: string) => Date.parse(t) >= Date.parse(q.get("from") ?? iso(0)) && Date.parse(t) <= Date.parse(q.get("to") ?? iso(now + 999 * DAY));
  if (path === "/api/v2/me") return { body: { name: "Made-up Studio", email: "studio@made-up.test" } };
  if (path === "/api/v2/hooks") return { body: method === "POST" ? { id: `h_${Date.now()}`, secret: "made-up-hook-secret" } : { data: [] } };
  if (path.startsWith("/api/v2/hooks/") || path.startsWith("/api/v1/webhooks/")) return { body: {} };
  if (path === "/api/v2/forms") return { body: { data: forms } };
  let x = m(/^\/api\/v2\/forms\/([^/]+)$/); if (x) { const f = forms.find((y) => y.id === x![1]); return f ? { body: { ...f, questions: questions[f.id] } } : none; }
  x = m(/^\/api\/v2\/forms\/([^/]+)\/responses$/); if (x) return { body: { data: (replies[x[1]!] ?? []).filter((r) => Date.parse(r.submittedAt) >= Date.parse(q.get("since") ?? iso(0))), next: null } };
  x = m(/^\/api\/v2\/responses\/(.+)$/); if (x) { const r = Object.values(replies).flat().find((y) => y.id === x![1]); return r ? { body: r } : none; }
  if (path === "/api/v1/meetings") return { body: { data: [{ id: "m1", name: "Intro call", slug: "intro", duration_minutes: 30, description: "A first chat", location: "google_meet", is_active: true }, { id: "m2", name: "Product demo", slug: "demo", duration_minutes: 30, description: "", location: "google_meet", is_active: true }, { id: "m3", name: "Workshop", slug: "workshop", duration_minutes: 90, description: "", location: "in_person", is_active: false }] } };
  if (path === "/api/v1/bookings") return { body: { data: bookings.filter((b) => between(b.starts_at)), has_more: false } };
  if (path === "/api/v1/me") return { body: { data: { name: "Made-up Studio", workspace: { name: "Made-up Studio" }, key: { scopes: ["read", "draft"] } } } };
  if (path === "/api/v1/accounts") return { body: { data: [{ id: "a1", network: "linkedin", displayName: "Made-up Studio", status: "connected" }, { id: "a2", network: "instagram", handle: "madeupstudio", status: "connected" }] } };
  if (path === "/api/v1/posts") return { body: method === "POST" ? { data: post(9, Date.parse(String(body.plannedFor ?? iso(noon + DAY))), String((body.variants as Json[])[0]?.text)) } : { data: posts.filter((p) => between(p.plannedFor)), nextCursor: null } };
  x = m(/^\/api\/v1\/posts\/p_(\d)\/analytics$/); if (x) return { body: { data: { variants: [{ variantId: `v_${x[1]}`, network: Number(x[1]) % 2 ? "linkedin" : "instagram", impressions: 1840 + Number(x[1]) * 311, reach: 1210, engagement: 96 + Number(x[1]) * 7, clicks: 41 }] } } };
  if (path === "/api/v1/webhooks") return { body: { data: { id: "wh1", secret: "made-up-hook-secret" } } };
  if (path === "/api/v1/customers") { const ref = String(body.reference), c = customers.get(ref) ?? { id: `c_${customers.size + 1}`, name: String(body.name), email: String(body.email ?? ""), reference: ref }; customers.set(ref, c); return { body: { data: c } }; }
  if (path === "/api/v1/invoices" && method === "POST") {
    const old = made.get(key); if (old) return { body: { data: old } };
    const subtotal = (body.lines as { quantity: string; unit_price: number }[]).reduce((n, l) => n + Math.round(Number(l.quantity) * l.unit_price), 0), i = { id: `i_${++number}`, number: `2026-0${number}`, status: "draft", currency: body.currency, subtotal, tax: 0, total: subtotal, issued: iso(now).slice(0, 10), due: body.due, customer: [...customers.values()].find((c) => c.id === body.customer), url: `https://www.involets.com/i/${number}`, sent_at: null, paid_at: null };
    made.set(key, i); invoices.push(i); return { body: { data: i } };
  }
  if (path === "/api/v1/invoices") return { body: { data: invoices, next_cursor: null } };
  x = m(/^\/api\/v1\/invoices\/([^/]+)(\/send)?$/); if (x) { const i = invoices.find((y) => y.id === x![1]); if (!i) return none; if (x[2]) { if (body.expected_total !== i.total) return { status: 409, body: { error: { code: "changed", message: "The total changed" } } }; i.status = "sent"; i.sent_at = iso(Date.now()); } return { body: { data: i } }; }
  return none;
}
createServer((req, res) => {
  let raw = ""; req.on("data", (c: Buffer) => { raw += c; }); req.on("end", () => {
    const u = new URL(req.url ?? "/", "http://x"), r = /^Bearer .{10}/.test(req.headers.authorization ?? "") ? reply(u.pathname, u.searchParams, req.method ?? "GET", raw ? (JSON.parse(raw) as Json) : {}, String(req.headers["idempotency-key"] ?? "")) : { status: 401, body: { error: { code: "unauthorized", message: "Wrong key" } } };
    res.writeHead(r.status ?? 200, { "content-type": "application/json" }).end(JSON.stringify(r.body));
  });
}).listen(4173, "127.0.0.1", () => console.log("The four products answer on http://127.0.0.1:4173"));
