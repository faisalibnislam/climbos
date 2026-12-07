"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useCallback, useEffect, useState } from "react";
import { Button, EmptyState, Pill, buttonClass, toast, useConfirm } from "@/components/ui";
import { Segmented } from "@/components/ui/segmented";
import { CopyValue } from "@/components/ui/copy-value";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { ProgressBar } from "@/components/progress";
import { IconMail } from "@/components/icons";
import { day, when } from "../format";

// Admin › Demo requests in the Mac app (G38, owner decision 2026-12-07). climbos.app's "Request a demo" goes to the
// team's relay; the Mac holding the sending lease pulls the requests every 5 minutes (and "Check now" here pulls on
// this Mac). Approve invites the person through climbOS's sign-in service with the role chosen; Decline records it.
// The engine answers at /__climbos/team/demo-requests{,/check,/decide} (apps/mac/src-tauri/src/account/team_api.rs)
// and refuses anyone but an Owner or Admin.

export type HistoryEntry = { at: string; what: "asked" | "asked_again" | "approved" | "declined"; by?: string; role?: "admin" | "member" };
export type DemoRequest = {
  id: string;
  name: string;
  email: string;
  company: string | null;
  website: string | null;
  message: string | null;
  status: "new" | "approved" | "declined";
  created_at: string;
  updated_at: string;
  handled_at: string | null;
  handled_by_email: string | null;
  invited_role: "admin" | "member" | null;
  history: HistoryEntry[];
  on_team: boolean;
};
type View = { requests: DemoRequest[]; inTeam: boolean };
type Filter = "new" | "approved" | "declined" | "all";

const BASE = "/__climbos/team/demo-requests";
/** Waits shorter than this show nothing; longer ones show a bar and what is happening (climbOS UI rules). */
const SHOW_AFTER_MS = 500;
const STATUS = { new: { tone: "info", label: "New" }, approved: { tone: "good", label: "Approved" }, declined: { tone: "neutral", label: "Declined" } } as const;
const ROLE = { admin: "Admin", member: "Member" } as const;

async function call<T>(path: string, body?: object): Promise<T> {
  const r = await fetch(path, body ? { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } } : { cache: "no-store" });
  const j = (await r.json().catch(() => ({}))) as T & { message?: string };
  if (!r.ok) throw new Error(j.message ?? "That didn't work. Please try again.");
  return j;
}

/** True once `busy` has lasted longer than SHOW_AFTER_MS. */
function useSlow(busy: boolean) {
  const [slow, setSlow] = useState(false);
  if (!busy && slow) setSlow(false);
  useEffect(() => {
    if (!busy) return;
    const t = setTimeout(() => setSlow(true), SHOW_AFTER_MS);
    return () => clearTimeout(t);
  }, [busy]);
  return slow;
}

/** The request's history line: what happened last, by whom, when. */
export function historyLine(r: Pick<DemoRequest, "history" | "created_at">): string {
  const last = r.history[r.history.length - 1];
  if (!last) return `Asked ${day(r.created_at)}`;
  const at = day(last.at);
  switch (last.what) {
    case "approved":
      return `Approved by ${last.by ?? "someone on the team"} on ${at}${last.role ? `, invited as ${ROLE[last.role]}` : ""}`;
    case "declined":
      return `Declined by ${last.by ?? "someone on the team"} on ${at}`;
    case "asked_again":
      return `Asked again on ${at} (first asked ${day(r.history[0]?.at ?? r.created_at)})`;
    default:
      return `Asked ${at}`;
  }
}

export function DemoRequestsPanel() {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("new");
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [setup, setSetup] = useState<{ tag: string; configured: boolean } | null>(null);
  const [approving, setApproving] = useState<DemoRequest | null>(null);
  const ask = useConfirm();
  const loadingSlow = useSlow(view === null && error === null);
  const busySlow = useSlow(busy !== null);

  const load = useCallback(async () => {
    try {
      setView(await call<View>(BASE));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load demo requests.");
    }
  }, []);

  useEffect(() => {
    // A bell notification opens the page on its request.
    const id = new URLSearchParams(window.location.search).get("id");
    const t = setTimeout(() => {
      if (id) {
        setOpen(id);
        setFilter("all");
      }
      void load();
    }, 0);
    return () => clearTimeout(t);
  }, [load]);

  const run = useCallback(
    async (what: string, path: string, body: object) => {
      setBusy(what);
      try {
        const r = await call<{ ok?: boolean; message?: string; setup?: { tag: string; configured: boolean } }>(path, body);
        setSetup(r.setup ?? null);
        toast(r.message ?? "Done", { tone: r.ok === false ? "error" : "success" });
        await load();
        return true;
      } catch (e) {
        toast(e instanceof Error ? e.message : "That didn't work. Please try again.", { tone: "error" });
        await load();
        return false;
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  const decline = async (r: DemoRequest) => {
    const ok = await ask({ title: `Decline ${r.name}'s request?`, body: `${r.email} won't be invited. Nothing is sent to them.`, confirmLabel: "Decline", destructive: true });
    if (ok) await run(`Declining ${r.email}'s request`, `${BASE}/decide`, { id: r.id, approve: false });
  };

  if (!view) {
    return (
      <div className="flex flex-col gap-2 px-4 py-4">
        {error ? (
          <>
            <p role="alert" className="text-meta text-red">{error}</p>
            <Button size="sm" variant="secondary" className="self-start" onClick={() => void load()}>
              Try again
            </Button>
          </>
        ) : loadingSlow ? (
          <>
            <ProgressBar label="Loading demo requests" />
            <p className="text-meta text-fg-2">Loading demo requests…</p>
          </>
        ) : null}
      </div>
    );
  }

  const count = (f: Filter) => (f === "all" ? view.requests.length : view.requests.filter((r) => r.status === f).length);
  const rows = view.requests.filter((r) => filter === "all" || r.status === filter);

  return (
    <div className="flex flex-col" aria-label="Demo requests">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        <Segmented
          aria-label="Show requests"
          size="sm"
          value={filter}
          onValueChange={(v) => setFilter(v as Filter)}
          options={(["new", "approved", "declined", "all"] as const).map((f) => ({ value: f, label: `${f === "all" ? "All" : STATUS[f].label} ${count(f)}` }))}
        />
        <span className="flex-1" />
        <span className="text-meta text-fg-2">New requests arrive every 5 minutes.</span>
        <Button size="sm" variant="secondary" disabled={busy !== null || !view.inTeam} onClick={() => void run("Checking climbOS's cloud for new requests", `${BASE}/check`, {})}>
          Check now
        </Button>
      </div>

      {busy && busySlow ? (
        <div className="flex flex-col gap-1 border-b border-line px-4 py-3">
          <ProgressBar label={busy} />
          <p className="text-meta text-fg-2">{busy}…</p>
        </div>
      ) : null}

      {setup ? (
        <div role="status" className="flex flex-col gap-2 border-b border-line bg-surface-2 px-4 py-3">
          <p className="text-ui font-medium">{setup.configured ? "Demo requests go to another team" : "The relay isn't taking demo requests yet"}</p>
          <p className="text-meta text-fg-2">Set INTAKE_TEAM on the relay (sync.climbos.app) to this team&apos;s tag, then deploy it.</p>
          <CopyValue value={setup.tag} label="team tag">
            <code className="text-meta">{setup.tag}</code>
          </CopyValue>
        </div>
      ) : null}

      {rows.length === 0 ? (
        <div className="p-4">
          <EmptyState
            kind={filter === "new" ? "all-done" : "no-results"}
            icon={<IconMail />}
            title={filter === "new" ? "No new requests" : "Nothing here"}
            body={filter === "new" ? "Requests from climbos.app/demo show up here." : "Try another filter."}
          />
        </div>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((r) => {
            const expanded = open === r.id;
            return (
              <li key={r.id} className={expanded ? "bg-surface-2" : "hover:bg-hover"}>
                <div className="flex items-start gap-3 px-4 py-3">
                  <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : r.id)} className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left">
                    <span className="flex max-w-full items-center gap-2">
                      <span className="truncate text-ui font-medium">{r.name}</span>
                      {r.company ? <span className="truncate text-ui text-fg-2">{r.company}</span> : null}
                    </span>
                    <span className="max-w-full truncate text-meta text-fg-2">{historyLine(r)}</span>
                  </button>
                  {r.on_team ? <Pill tone="good">On the team</Pill> : null}
                  <Pill tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Pill>
                  {r.status === "new" ? (
                    <span className="flex shrink-0 gap-2">
                      <Button size="sm" disabled={busy !== null} onClick={() => setApproving(r)}>
                        Approve
                      </Button>
                      <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => void decline(r)}>
                        Decline
                      </Button>
                    </span>
                  ) : null}
                </div>
                {expanded ? <Details r={r} /> : null}
              </li>
            );
          })}
        </ul>
      )}

      <ApproveDialog
        request={approving}
        onClose={() => setApproving(null)}
        onApprove={(r, role) => {
          setApproving(null);
          void run(`Inviting ${r.email} as ${ROLE[role]}`, `${BASE}/decide`, { id: r.id, approve: true, role });
        }}
      />
    </div>
  );
}

function Details({ r }: { r: DemoRequest }) {
  return (
    <div className="flex flex-col gap-3 px-4 pb-4 text-ui">
      <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1.5">
        <dt className="text-fg-2">Email</dt>
        <dd className="min-w-0">
          <CopyValue value={r.email} label="email">
            <span className="truncate">{r.email}</span>
          </CopyValue>
        </dd>
        {r.website ? (
          <>
            <dt className="text-fg-2">Website</dt>
            <dd className="min-w-0">
              <CopyValue value={r.website} label="website" open={r.website} />
            </dd>
          </>
        ) : null}
        <dt className="text-fg-2">Asked</dt>
        <dd>{when(r.created_at)}</dd>
      </dl>
      {r.message ? <p className="whitespace-pre-line rounded-card border border-line bg-surface px-3 py-2 text-fg">{r.message}</p> : <p className="text-meta text-fg-2">No message.</p>}
      <div className="flex flex-col gap-1">
        <p className="text-meta font-medium text-fg-2">History</p>
        <ol className="flex flex-col gap-0.5 text-meta text-fg-2">
          {r.history.map((h, i) => (
            <li key={`${h.at}-${i}`}>
              {when(h.at)}: {h.what === "asked" ? "Asked for a demo" : h.what === "asked_again" ? "Asked again" : h.what === "approved" ? `Approved by ${h.by ?? "someone on the team"}${h.role ? `, invited as ${ROLE[h.role]}` : ""}` : `Declined by ${h.by ?? "someone on the team"}`}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

/** Approve: the role they join as, then the invite through climbOS's sign-in service. */
function ApproveDialog({ request, onClose, onApprove }: { request: DemoRequest | null; onClose: () => void; onApprove: (r: DemoRequest, role: "admin" | "member") => void }) {
  const [role, setRole] = useState<"admin" | "member">("member");
  return (
    <AlertDialog.Root
      open={request !== null}
      onOpenChange={(o) => {
        if (!o) {
          setRole("member");
          onClose();
        }
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={dialogBackdropClass} />
        <AlertDialog.Popup className={dialogPopupClass}>
          <AlertDialog.Title className="text-title font-semibold leading-snug">Approve {request?.name}?</AlertDialog.Title>
          <AlertDialog.Description className="mt-1.5 text-ui leading-relaxed text-fg-2">
            {request?.email} is invited and can sign in to climbOS with Google. No email is sent; tell them yourself.
          </AlertDialog.Description>
          <div className="mt-4 flex flex-col gap-1.5">
            <span className="text-ui font-medium">Joins as</span>
            <Segmented
              aria-label="Joins as"
              value={role}
              onValueChange={(v) => setRole(v as "admin" | "member")}
              options={[
                { value: "member", label: "Member" },
                { value: "admin", label: "Admin" },
              ]}
            />
            <span className="text-meta text-fg-2">{role === "admin" ? "Can approve, manage people and use Admin." : "Can do the work and ask for approval."}</span>
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close className={buttonClass("secondary")}>Cancel</AlertDialog.Close>
            <button
              type="button"
              autoFocus
              className={buttonClass("primary")}
              onClick={() => {
                if (request) onApprove(request, role);
                setRole("member");
              }}
            >
              Approve and invite
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
