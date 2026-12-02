"use client";

// One assistant conversation per workspace, shared by the floating panel and
// the full-size page (Ask climbOS), so expanding keeps the conversation.
// Loaded only when the assistant is first opened (the launcher lazy-loads the
// panel, which imports this).

import { refreshEverything } from "@/lib/data-changed";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AssistantRole } from "@climbos/plan/assistant";
import { createClient } from "@/lib/supabase/client";
import { AssistantSession, type SessionSnapshot, type StepTransport } from "@/lib/assistant/loop";
import { currentPageContext, onSelectionChange, suggestionsFor, type PageContext } from "@/lib/assistant/page-context";
import { registry, type ToolCtx } from "@/lib/assistant/registry";
import { TOOLS } from "@/lib/assistant/tools";
import { clearHistory, engineTransport, isDesktop, loadConversation, recentConversations, supabaseAudit, supabaseHistory, webTransport, type ConversationRow } from "@/lib/assistant/transport";

const REGISTRY = registry(TOOLS);

type Workspace = { id: string; slug: string; role: AssistantRole; userId: string | null };

const sessions = new Map<string, AssistantSession>();
const ctxRef: { current: ToolCtx | null } = { current: null };

let engineApiPromise: Promise<StepTransport> | null = null;
function transport(): Promise<StepTransport> {
  if (!isDesktop()) return Promise.resolve(webTransport());
  engineApiPromise ??= import("@/desktop/data/engine").then((m) => engineTransport(m.engineApi as never));
  return engineApiPromise;
}

async function loadWorkspace(supabase: SupabaseClient, slug: string): Promise<Workspace | { error: string }> {
  const [ws, role, user] = await Promise.all([supabase.from("workspaces").select("id, slug").eq("slug", slug).maybeSingle(), supabase.rpc("team_role"), supabase.auth.getUser()]);
  if (!ws.data) return { error: "This workspace isn't available." };
  const r = role.data === "owner" || role.data === "admin" || role.data === "member" ? (role.data as AssistantRole) : null;
  if (!r) return { error: "You aren't on this workspace's team." };
  return { id: (ws.data as { id: string }).id, slug, role: r, userId: user.data?.user?.id ?? null };
}

/** The page context now, updated when the route or a page's selection changes. */
export function usePageContext(): PageContext {
  const path = usePathname() ?? "/";
  // Only the view or tab from the query: Signals' Intent and Tenders, a company's tab.
  const sp = useSearchParams();
  const view = sp?.get("view") ?? sp?.get("tab") ?? null;
  const pathname = view ? `${path}?${sp?.get("view") ? "view" : "tab"}=${encodeURIComponent(view)}` : path;
  const subscribe = useCallback((fn: () => void) => onSelectionChange(fn), []);
  const key = useSyncExternalStore(subscribe, () => JSON.stringify(currentPageContext(pathname)), () => JSON.stringify(currentPageContext(pathname)));
  return useMemo(() => JSON.parse(key) as PageContext, [key]);
}

export type AssistantState = {
  ready: boolean;
  error: string | null;
  role: AssistantRole | null;
  snapshot: SessionSnapshot | null;
  suggestions: string[];
  page: PageContext;
  send(text: string): void;
  decide(ok: boolean): void;
  undo(): void;
  stop(): void;
  newChat(): void;
  history: { list: ConversationRow[] | null; load(): void; open(id: string): void; clear(): Promise<number | null> };
};

export function useAssistant(slug: string | null): AssistantState {
  const router = useRouter();
  const page = usePageContext();
  const supabase = useMemo(() => createClient() as unknown as SupabaseClient, []);
  const [ws, setWs] = useState<Workspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<AssistantSession | null>(null);
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);
  const [list, setList] = useState<ConversationRow[] | null>(null);
  const pageRef = useRef(page);
  pageRef.current = page;

  useEffect(() => {
    let live = true;
    if (!slug) {
      setError("Open a workspace to use the assistant.");
      return;
    }
    setError(null);
    void loadWorkspace(supabase, slug).then((w) => {
      if (!live) return;
      if ("error" in w) setError(w.error);
      else setWs(w);
    });
    return () => {
      live = false;
    };
  }, [slug, supabase]);

  const makeSession = useCallback(
    async (w: Workspace, restore?: { conversationId: string; messages: Awaited<ReturnType<typeof loadConversation>>; costUsd: number }) => {
      const t = await transport();
      const s = new AssistantSession(
        {
          registry: REGISTRY,
          transport: t,
          context: () => {
            const c: ToolCtx = {
              slug: w.slug,
              workspaceId: w.id,
              role: w.role,
              userId: w.userId,
              supabase,
              desktop: isDesktop(),
              navigate: (href) => router.push(href),
              refresh: () => refreshEverything(router, { source: "assistant" }),
              page: pageRef.current,
              progress: () => undefined,
            };
            ctxRef.current = c;
            return c;
          },
          history: supabaseHistory(supabase, w.id),
          audit: supabaseAudit(supabase, w.id),
        },
        restore,
      );
      sessions.set(w.slug, s);
      setSession(s);
    },
    [router, supabase],
  );

  useEffect(() => {
    if (!ws) return;
    const existing = sessions.get(ws.slug);
    if (existing) setSession(existing);
    else void makeSession(ws);
  }, [ws, makeSession]);

  useEffect(() => (session ? session.subscribe(setSnapshot) : undefined), [session]);

  return {
    ready: Boolean(session && snapshot),
    error,
    role: ws?.role ?? null,
    snapshot,
    page,
    suggestions: suggestionsFor(page),
    send: (text) => void session?.send(text),
    decide: (ok) => void session?.decide(ok),
    undo: () => void session?.undoLast(),
    stop: () => session?.stop(),
    newChat: () => {
      if (!ws) return;
      session?.stop();
      sessions.delete(ws.slug);
      void makeSession(ws);
    },
    history: {
      list,
      load: () => void recentConversations(supabase).then(setList),
      open: (id) => {
        if (!ws) return;
        const row = list?.find((c) => c.id === id);
        void loadConversation(supabase, id).then((messages) => makeSession(ws, { conversationId: id, messages, costUsd: row?.cost_usd ?? 0 }));
      },
      clear: async () => {
        const n = await clearHistory(supabase);
        if (n !== null) {
          setList([]);
          if (ws) {
            sessions.delete(ws.slug);
            void makeSession(ws);
          }
        }
        return n;
      },
    },
  };
}
