// Admin › Managed sending: what managed sending needs and what is still
// missing, from admin_managed_sending() (the database and what the engine
// last saw). Pure, so the page and its desktop twin show the same list and
// tests can check it. docs/outreach.md "Owner's checklist" is the same list
// in prose, with how to do each step.

export type PoolMailbox = {
  id: string;
  address: string;
  domain: string;
  provider: "gmail" | "outlook";
  display_name: string | null;
  has_password: boolean;
  smtp_host: string | null;
  smtp_port: number | null;
  imap_host: string | null;
  imap_port: number | null;
  daily_cap: number;
  warmup_stage: number;
  stage_changed_at: string;
  cap: number;
  status: "active" | "paused" | "retired";
  status_reason: string | null;
  health: { connected?: boolean; error?: string | null; checked_at?: string; dns?: Record<string, string>; dns_at?: string };
  last_synced_at: string | null;
  last_error: string | null;
  workspace: { id: string; name: string; slug: string; mailbox_status: string; has_postal_address: boolean } | null;
  sent_today: number;
  sent_7d: number;
  bounced_7d: number;
  complaints_7d: number;
};

export type ManagedSending = {
  enabled: boolean;
  available: boolean;
  domain_daily_max: number;
  mailbox_daily_max: number;
  engine: { links_ready?: boolean; links_relay?: boolean; pool_ready?: number; pool_in_use?: number; health_at?: string; check_at?: string };
  engine_checked_at: string | null;
  reacher: boolean;
  seeds: number;
  warmup_enabled: boolean;
  mailboxes: PoolMailbox[];
  suppressions: number;
};

export type CheckState = "done" | "missing" | "attention" | "optional";

export type ChecklistItem = {
  key: string;
  label: string;
  state: CheckState;
  /** One line: what's there or what's missing. */
  detail: string;
  /** Where to fix it, when it is fixed in climbOS. */
  href?: string;
  /** Only the Owner can do this (outside climbOS: accounts, DNS, passwords). */
  owner?: boolean;
};

const DNS_KEYS = ["spf", "dkim", "dmarc", "mx"] as const;

/** Each sending domain's DNS: which records pass, and which aren't checked yet. */
export function domainDns(mailboxes: PoolMailbox[]): { domain: string; failing: string[]; checked: boolean }[] {
  const byDomain = new Map<string, PoolMailbox[]>();
  for (const m of mailboxes.filter((x) => x.status !== "retired")) byDomain.set(m.domain, [...(byDomain.get(m.domain) ?? []), m]);
  return [...byDomain].map(([domain, boxes]) => {
    const dns = boxes.find((b) => b.health.dns)?.health.dns;
    return { domain, checked: Boolean(dns), failing: dns ? DNS_KEYS.filter((k) => dns[k] !== "pass").map((k) => k.toUpperCase()) : [] };
  });
}

export function managedChecklist(o: ManagedSending): ChecklistItem[] {
  const live = o.mailboxes.filter((m) => m.status !== "retired");
  const ready = live.filter((m) => m.status === "active" && m.has_password);
  const refused = live.filter((m) => m.health.connected === false);
  const unchecked = ready.filter((m) => m.health.connected === undefined);
  const dns = domainDns(o.mailboxes);
  const dnsFailing = dns.filter((d) => d.failing.length);
  const noAddress = [...new Map(o.mailboxes.filter((m) => m.workspace && !m.workspace.has_postal_address).map((m) => [m.workspace!.id, m.workspace!])).values()];
  const items: ChecklistItem[] = [
    {
      key: "switch",
      label: "Managed sending is switched on",
      state: o.enabled ? "done" : "missing",
      detail: o.enabled ? "Workspaces can add climbOS mailboxes beside their own." : "Off: workspaces can't add climbOS mailboxes, and the ones they have don't send.",
      href: "/admin/settings",
    },
    {
      key: "mailboxes",
      label: "Sending mailboxes in the pool",
      state: ready.length ? "done" : "missing",
      detail: ready.length
        ? `${ready.length} ready${o.engine.pool_in_use ? `, ${o.engine.pool_in_use} in use` : ""}.`
        : "None yet. Create Google Workspace or Microsoft 365 mailboxes on your sending domains, make an app password for each, and add them below.",
      owner: !ready.length,
    },
    {
      key: "signin",
      label: "Each mailbox signs in (SMTP and IMAP)",
      state: !ready.length ? "missing" : refused.length ? "attention" : unchecked.length ? "attention" : "done",
      detail: refused.length
        ? `${refused.map((m) => m.address).join(", ")} refused the saved password. Make a new app password and enter it below.`
        : unchecked.length
          ? `${unchecked.length} not checked yet. Press Check now (nothing is sent).`
          : ready.length
            ? "All signed in at the last check."
            : "Add a mailbox first.",
      owner: refused.length > 0,
    },
    {
      key: "dns",
      label: "SPF, DKIM, DMARC and MX on every sending domain",
      state: !dns.length ? "missing" : dnsFailing.length || dns.some((d) => !d.checked) ? "attention" : "done",
      detail: !dns.length
        ? "No sending domains yet."
        : dnsFailing.length
          ? dnsFailing.map((d) => `${d.domain}: ${d.failing.join(", ")} not passing`).join("; ") + "."
          : dns.some((d) => !d.checked)
            ? "Not checked yet. Press Check now."
            : `${dns.length === 1 ? dns[0]!.domain : `${dns.length} domains`} passing.`,
      owner: dnsFailing.length > 0,
    },
    {
      key: "links",
      label: "Unsubscribe links work while every Mac is off",
      state: o.engine.links_ready ? "done" : "missing",
      detail: o.engine.links_ready
        ? o.engine.links_relay
          ? "Links go through the team's climbOS cloud relay."
          : "Links go through the web app."
        : "Waiting: this Mac needs to be in a team that uses the climbOS cloud relay (https). Nothing cold is sent until links work.",
      href: "/admin/devices",
    },
    {
      key: "address",
      label: "A postal address on every workspace that uses them",
      state: noAddress.length ? "missing" : "done",
      detail: noAddress.length ? `Missing for ${noAddress.map((w) => w.name).join(", ")}: every email shows it, so sending waits for it.` : "Every email ends with the business's name and postal address.",
    },
    {
      key: "reacher",
      label: "Address checks before first emails",
      state: o.reacher ? "done" : "optional",
      detail: o.reacher ? "Reacher checks each address first." : "Recommended: without a Reacher key only addresses already checked are emailed.",
      href: "/admin/keys",
    },
    {
      key: "seeds",
      label: "Inbox placement seed mailboxes",
      state: o.seeds ? "done" : "optional",
      detail: o.seeds ? `${o.seeds} seed mailboxes for placement tests.` : "Recommended: add seed mailboxes to see whether emails land in the inbox.",
      href: "/admin/outreach-engine",
    },
  ];
  return items;
}

/** Whether managed sending can send right now: everything required is done. */
export function managedReady(items: ChecklistItem[]): boolean {
  return items.every((i) => i.state === "done" || i.state === "optional");
}
