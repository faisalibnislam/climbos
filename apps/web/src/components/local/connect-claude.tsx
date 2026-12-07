"use client";

// Connect Claude (Mac app only; docs/gaps-2026-12.md G37): climbOS's local MCP server for Claude Desktop and Claude
// Code. Settings › This Mac › Connect Claude shows each person their own connections and makes new ones (the config
// snippet holds a per-person token, shown once); Admin › workspace › Connect Claude lets an Owner or Admin turn it
// on for the workspace and revoke anyone's connection on this Mac. The engine answers at /__climbos/mcp/{view,
// enable, create, revoke} (apps/mac/src-tauri/src/mcp/routes.rs) and checks every role again.

import { useCallback, useEffect, useState } from "react";
import { Button, Card, Pill, Switch, useConfirm } from "@/components/ui";
import { ProgressBar } from "@/components/progress";
import { copyText } from "@/components/ui/copy-value";
import { engineApi } from "@/desktop/data/engine";

export type McpConnection = { id: string; name: string; prefix: string; user_id: string; user_email: string | null; created_at: string; last_used_at: string | null };
export type McpView = { enabled: boolean; canManage: boolean; mine: McpConnection[]; others: McpConnection[]; running: boolean };
export type McpMade = { id: string; token: string; desktopConfig: string; codeCommand: string; view: McpView };
type Where = { slug: string } | { workspaceId: string };

/** Waits shorter than this show nothing; longer ones show a bar and what is happening (climbOS UI rules). */
const SHOW_AFTER_MS = 500;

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

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "never");

function useMcp(where: Where) {
  const [view, setView] = useState<McpView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const key = JSON.stringify(where);
  useEffect(() => {
    let live = true;
    engineApi<McpView>("/__climbos/mcp/view", JSON.parse(key))
      .then((v) => live && setView(v))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [key]);
  const act = useCallback(
    async <T,>(what: string, path: "/__climbos/mcp/enable" | "/__climbos/mcp/create" | "/__climbos/mcp/revoke", body: object): Promise<T | null> => {
      setBusy(what);
      setError(null);
      try {
        return await engineApi<T>(path, { ...JSON.parse(key), ...body });
      } catch (e) {
        setError(e instanceof Error ? e.message : "That didn't work. Please try again.");
        return null;
      } finally {
        setBusy(null);
      }
    },
    [key],
  );
  return { view, setView, error, busy, act };
}

function Waiting({ label, busy }: { label: string; busy: boolean }) {
  const slow = useSlow(busy);
  if (!slow) return null;
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3">
      <ProgressBar label={label} />
      <p className="text-meta text-fg-2">{label}…</p>
    </div>
  );
}

function ConnectionRow({ c, showWho, onRevoke, revoking }: { c: McpConnection; showWho: boolean; onRevoke: () => void; revoking: boolean }) {
  return (
    <li className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-0">
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 truncate text-ui font-medium">
          {c.name} <span className="font-mono text-meta font-normal text-fg-2">{c.prefix}…</span>
        </p>
        <p className="truncate text-meta text-fg-2">
          {showWho && c.user_email ? `${c.user_email} · ` : ""}Made {day(c.created_at)}, last used {day(c.last_used_at)}
        </p>
      </div>
      <Button variant="danger" size="sm" pending={revoking} onClick={onRevoke}>
        Revoke
      </Button>
    </li>
  );
}

function useRevoke(act: ReturnType<typeof useMcp>["act"], setView: (v: McpView) => void) {
  const confirm = useConfirm();
  return async (c: McpConnection) => {
    const ok = await confirm({ title: `Revoke ${c.name}?`, body: "Claude stops reaching climbOS through it at once. You can make a new one any time.", confirmLabel: "Revoke", destructive: true });
    if (!ok) return;
    const v = await act<McpView>(`revoke:${c.id}`, "/__climbos/mcp/revoke", { id: c.id });
    if (v) setView(v);
  };
}

function Snippet({ title, hint, text }: { title: string; hint: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-ui font-medium">{title}</p>
        <Button
          variant="secondary"
          size="sm"
          onClick={async () => {
            setCopied(await copyText(text));
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <p className="truncate text-meta text-fg-2">{hint}</p>
      <pre className="max-h-56 overflow-auto rounded-control border border-line bg-hover px-3 py-2 font-mono text-meta whitespace-pre-wrap break-all select-text" data-snippet={title}>
        {text}
      </pre>
    </div>
  );
}

/** Settings › This Mac › Connect Claude: your own connections. */
export function ConnectClaudeSettings({ slug }: { slug: string }) {
  const { view, setView, error, busy, act } = useMcp({ slug });
  const [made, setMade] = useState<McpMade | null>(null);
  const revoke = useRevoke(act, setView);

  const create = async () => {
    const r = await act<McpMade>("create", "/__climbos/mcp/create", { name: "Claude" });
    if (r) {
      setMade(r);
      setView(r.view);
    }
  };

  if (!view) {
    return (
      <Card className="overflow-hidden">
        {error ? <p role="alert" className="px-4 py-3 text-meta text-red">{error}</p> : <Waiting label="Loading your Claude connections" busy />}
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-4" aria-label="Connect Claude">
      {error ? (
        <p role="alert" className="text-meta text-red">
          {error}
        </p>
      ) : null}
      <Card className="flex flex-col gap-3 p-4">
        <div className="flex items-center gap-2">
          <h3 className="text-ui font-medium">Claude on this Mac</h3>
          {view.enabled ? <Pill tone="good">On</Pill> : <Pill>Off</Pill>}
        </div>
        <p className="text-meta text-fg-2">
          {view.enabled
            ? "Claude can search your leads, add notes and tasks, and draft emails as you. Sending and paid lookups always wait for approval."
            : view.canManage
              ? "Turn it on for this workspace in Admin › Connect Claude first."
              : "An Owner or Admin turns it on for this workspace first."}
        </p>
        {view.enabled ? (
          <div>
            <Button onClick={create} pending={busy === "create"}>
              Make a connection
            </Button>
          </div>
        ) : null}
        {busy === "create" ? <Waiting label="Making your connection" busy /> : null}
      </Card>

      {made ? (
        <Card className="flex flex-col gap-4 p-4" aria-live="polite">
          <div>
            <h3 className="text-ui font-medium">Your connection is ready</h3>
            <p className="truncate text-meta text-fg-2">Copy one snippet now: the token in it isn&apos;t shown again.</p>
          </div>
          <Snippet title="Claude Desktop" hint="Settings › Developer › Edit Config, paste into claude_desktop_config.json, then restart Claude." text={made.desktopConfig} />
          <Snippet title="Claude Code" hint="Run this once in Terminal." text={made.codeCommand} />
          <p className="text-meta text-fg-2">climbOS must be open and signed in as you while Claude uses it.</p>
          <div>
            <Button variant="secondary" size="sm" onClick={() => setMade(null)}>
              Done
            </Button>
          </div>
        </Card>
      ) : null}

      <Card className="overflow-hidden">
        <div className="border-b border-line px-4 py-3">
          <h3 className="text-ui font-medium">Your connections</h3>
          <p className="truncate text-meta text-fg-2">Each one is a token for one Claude app. Revoke any you no longer use.</p>
        </div>
        {view.mine.length === 0 ? (
          <p className="px-4 py-6 text-center text-ui text-fg-2">No connections yet.</p>
        ) : (
          <ul>
            {view.mine.map((c) => (
              <ConnectionRow key={c.id} c={c} showWho={false} revoking={busy === `revoke:${c.id}`} onRevoke={() => void revoke(c)} />
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

/** Admin › workspace › Connect Claude: the workspace switch (Owner or Admin) and everyone's connections on this Mac. */
export function ConnectClaudeAdmin({ workspaceId }: { workspaceId: string }) {
  const { view, setView, error, busy, act } = useMcp({ workspaceId });
  const revoke = useRevoke(act, setView);

  if (!view) {
    return (
      <Card className="overflow-hidden">
        {error ? <p role="alert" className="px-4 py-3 text-meta text-red">{error}</p> : <Waiting label="Loading Connect Claude" busy />}
      </Card>
    );
  }
  const all = [...view.mine, ...view.others];
  return (
    <div className="flex flex-col gap-3" aria-label="Connect Claude for the workspace">
      <div>
        <h2 className="text-section-title">Connect Claude</h2>
        <p className="truncate text-meta text-fg-2">A local MCP server for Claude Desktop and Claude Code. Nothing goes on the internet.</p>
      </div>
      {error ? (
        <p role="alert" className="text-meta text-red">
          {error}
        </p>
      ) : null}
      <Card className="flex flex-col gap-2 p-4">
        <Switch
          checked={view.enabled}
          disabled={!view.canManage || busy === "enable"}
          onCheckedChange={async (on) => {
            const v = await act<McpView>("enable", "/__climbos/mcp/enable", { on });
            if (v) setView(v);
          }}
          label="Let the team connect Claude"
          description={
            view.canManage
              ? "Each person makes their own connection in Settings › Connect Claude. Claude acts as them, within their role."
              : "Only an Owner or Admin can change this."
          }
        />
        {busy === "enable" ? <Waiting label="Saving" busy /> : null}
      </Card>
      <Card className="overflow-hidden">
        <div className="border-b border-line px-4 py-3">
          <h3 className="text-ui font-medium">Connections on this Mac</h3>
          <p className="truncate text-meta text-fg-2">Sending, paid lookups, deleting and settings always wait for approval.</p>
        </div>
        {all.length === 0 ? (
          <p className="px-4 py-6 text-center text-ui text-fg-2">No connections yet.</p>
        ) : (
          <ul>
            {all.map((c) => (
              <ConnectionRow key={c.id} c={c} showWho revoking={busy === `revoke:${c.id}`} onRevoke={() => void revoke(c)} />
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
