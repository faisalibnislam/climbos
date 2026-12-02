// What the assistant knows about the page you're on (owner decision
// 2026-12-01: "enrich these" and "why is this company hot?" work on what's on
// screen). The route tells the area and the record; list pages publish their
// selection and visible ids with publishAssistantSelection(). Only ids,
// labels and counts are kept: the page context goes to the cloud model
// (masked, fenced as data).

export type RecordType = "company" | "contact" | "person" | "list" | "campaign" | "opportunity" | "signal" | "tender";

export type PageContext = {
  route: string;
  slug: string | null;
  /** "leads", "outreach", "settings", "admin", "ask", … */
  area: string | null;
  /** The page's own heading words ("Companies", "Directory search"). */
  title: string;
  record: { type: RecordType; id: string } | null;
  /** The page's view or tab from its address (Signals' ?view=intent, a company's ?tab=people), when it has one. */
  view?: string | null;
  selection: { type: RecordType; ids: string[] } | null;
  visible: { type: RecordType; ids: string[] } | null;
};

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

const RECORD_ROUTES: { re: RegExp; type: RecordType }[] = [
  { re: new RegExp(`/leads/companies/(${UUID})`, "i"), type: "company" },
  { re: new RegExp(`/leads/contacts/(${UUID})`, "i"), type: "contact" },
  { re: new RegExp(`/leads/lists/(${UUID})`, "i"), type: "list" },
  { re: new RegExp(`/outreach/campaigns/(${UUID})`, "i"), type: "campaign" },
  { re: new RegExp(`/opportunities/(${UUID})`, "i"), type: "opportunity" },
];

const TITLES: { re: RegExp; title: string }[] = [
  { re: /\/leads\/directory\/search/, title: "Directory search" },
  { re: /\/leads\/directory/, title: "Directory" },
  { re: /\/leads\/companies\/[^/]+/, title: "Company" },
  { re: /\/leads\/companies/, title: "Companies" },
  { re: /\/leads\/contacts\/[^/]+/, title: "Person" },
  { re: /\/leads\/contacts/, title: "People" },
  { re: /\/leads\/lists/, title: "Lists" },
  { re: /\/leads\/find/, title: "Find leads" },
  { re: /\/leads\/intent/, title: "Buying intent" },
  { re: /\/leads\/signals/, title: "Signals" },
  { re: /\/leads\/tenders/, title: "Tenders" },
  { re: /\/leads\/opportunities\/[^/]+/, title: "Opportunity" },
  { re: /\/leads\/opportunities/, title: "Opportunities" },
  { re: /\/leads\/pipeline/, title: "Pipeline" },
  { re: /\/leads/, title: "Leads" },
  { re: /\/outreach\/campaigns\/[^/]+/, title: "Campaign" },
  { re: /\/outreach/, title: "Outreach" },
  { re: /\/settings/, title: "Settings" },
  { re: /\/ask/, title: "Ask climbOS" },
  { re: /^\/admin\/models/, title: "Admin › Local AI models" },
  { re: /^\/admin\/directory/, title: "Admin › Directory" },
  { re: /^\/admin/, title: "Admin" },
];

const VIEW_TITLES: Record<string, string> = { intent: "Buying intent", tenders: "Tenders", mentions: "Mentions", alerts: "Alerts" };

/** The page context a route gives on its own (no selection yet). */
export function contextFromRoute(route: string): PageContext {
  const path = route.split(/[?#]/)[0] || "/";
  const slug = path.match(/^\/app\/([^/]+)/)?.[1] ?? null;
  const area = path.startsWith("/admin") ? "admin" : (path.match(/^\/app\/[^/]+\/([^/]+)/)?.[1] ?? (slug ? "overview" : null));
  let record: PageContext["record"] = null;
  for (const r of RECORD_ROUTES) {
    const m = path.match(r.re);
    if (m) {
      record = { type: r.type, id: m[1]!.toLowerCase() };
      break;
    }
  }
  // Signals' views (Intent, Tenders, Mentions, Alerts) and a record's tab live in the address's query.
  const query = new URLSearchParams(route.split("#")[0]!.split("?")[1] ?? "");
  const view = query.get("view") ?? query.get("tab") ?? null;
  let title = TITLES.find((t) => t.re.test(slug ? path.replace(/^\/app\/[^/]+/, "") : path))?.title ?? (slug ? "Overview" : "climbOS");
  if (title === "Signals" && view) title = VIEW_TITLES[view] ?? title;
  return { route: path, slug, area, title, record, view, selection: null, visible: null };
}

// ---------------------------------------------------------------------------
// The selection a list page publishes (a tiny store, no React needed)
// ---------------------------------------------------------------------------

type Published = { route: string; selection: PageContext["selection"]; visible: PageContext["visible"] };

let published: Published | null = null;
const listeners = new Set<() => void>();

/**
 * Called by list pages when their selection or visible rows change. Cheap: nothing runs until the assistant is
 * opened. Ids are capped at 500 (the assistant names counts beyond that).
 */
export function publishAssistantSelection(route: string, p: { selection?: PageContext["selection"]; visible?: PageContext["visible"] }): void {
  const cap = (s: PageContext["selection"] | undefined) => (s && s.ids.length ? { type: s.type, ids: s.ids.slice(0, 500) } : null);
  published = { route: route.split(/[?#]/)[0] || "/", selection: cap(p.selection), visible: cap(p.visible) };
  for (const l of listeners) l();
}

export function clearAssistantSelection(route: string): void {
  if (published && published.route === (route.split(/[?#]/)[0] || "/")) {
    published = null;
    for (const l of listeners) l();
  }
}

export function onSelectionChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The full page context now: the route's, plus what the page published for this same route. */
export function currentPageContext(route: string): PageContext {
  const base = contextFromRoute(route);
  if (published && published.route === base.route) return { ...base, selection: published.selection, visible: published.visible };
  return base;
}

const NOUNS: Record<RecordType, [string, string]> = { company: ["company", "companies"], contact: ["person", "people"], person: ["Directory person", "Directory people"], list: ["list", "lists"], campaign: ["campaign", "campaigns"], opportunity: ["opportunity", "opportunities"], signal: ["signal", "signals"], tender: ["tender", "tenders"] };
const count = (n: number, t: RecordType) => `${n} ${NOUNS[t][n === 1 ? 0 : 1]}`;

/** The page context as text for the model (ids only; the window masks it before sending). */
export function pageText(p: PageContext): string {
  const lines = [`Page: ${p.title} (${p.route}${p.view ? ` ${/\/leads\/companies\//.test(p.route) ? "tab" : "view"} ${p.view}` : ""})`];
  if (p.record) lines.push(`Open record: ${p.record.type} ${p.record.id}`);
  if (p.selection) lines.push(`Selected: ${count(p.selection.ids.length, p.selection.type)}: ${p.selection.ids.slice(0, 100).join(", ")}${p.selection.ids.length > 100 ? ", …" : ""}`);
  if (p.visible) lines.push(`Visible: ${count(p.visible.ids.length, p.visible.type)}: ${p.visible.ids.slice(0, 60).join(", ")}${p.visible.ids.length > 60 ? ", …" : ""}`);
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Suggested next steps for the page
// ---------------------------------------------------------------------------

/** Up to four things to ask on this page, in the person's words. */
export function suggestionsFor(p: PageContext): string[] {
  const sel = p.selection?.ids.length ?? 0;
  const these = sel ? `the ${sel} selected` : "these";
  if (p.record?.type === "company") return ["Why is this company hot?", "Enrich this company", "Check buying intent for this company", "Draft a first email to them"];
  if (p.record?.type === "contact") return ["What do we know about this person?", "Draft a first email to them", "Enrich this person"];
  if (p.record?.type === "campaign") return ["Write a three-step sequence for this campaign", "Who is in this campaign?", "Ask for approval to send"];
  if (p.record?.type === "list") return ["Enrich everyone in this list", "Check buying intent for this list", "Start a campaign for this list"];
  switch (p.title) {
    case "Companies":
    case "Leads":
      return sel
        ? [`Enrich ${these} companies`, `Check buying intent for ${these}`, `Add ${these} to a list`, "Find duplicates among them"]
        : ["Show my hottest companies this week", "Which companies have new signals?", "Enrich the companies on this page", "Make a list of dentists in Austin"];
    case "People":
      return ["Which people have no email yet?", "Enrich the people on this page", "Draft a first email to the newest people"];
    case "Directory search":
    case "Directory":
      return sel ? [`Add ${these} people to my leads`, `Add ${these} to a list`, `Enrich ${these}`] : ["Find marketing heads at dental clinics in Texas", "Find owners of plumbing companies in Austin"];
    case "Buying intent":
      return ["Why are these companies hot?", "Add the hottest five to a list", "Draft emails to the top three"];
    case "Outreach":
      return ["Start a campaign draft for my newest list", "Draft a reply to my latest message", "How are my campaigns doing?"];
    case "Settings":
      return ["What does my business profile say?", "Turn off alerts for new signals", "What are my paid lookup limits?"];
    case "Ask climbOS":
      return ["What should I focus on this week?", "Why are fewer people booking?", "What's holding my leads back?"];
    case "Admin › Local AI models":
      return ["Download the recommended models", "Which features run on this Mac's own models?", "Why is a feature using cloud AI?"];
    case "Admin":
      return ["Is local AI set up on this Mac?", "Download the recommended models", "Is everything synced?"];
    case "Admin › Directory":
      return ["Merge every duplicate pair that's 95% alike or more", "How many possible duplicates are there?"];
    default:
      return ["What should I focus on this week?", "Show my hottest companies", "Is everything synced?"];
  }
}
