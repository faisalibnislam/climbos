"use client";

// The assistant's panel: the chat, suggested next steps for the page,
// confirmation cards, the undo link, a progress bar for every wait (what is
// happening, what is slow), voice input in the Mac app, history, and the cost
// of the conversation. Floating at the bottom right, or full size on Ask
// climbOS. Loaded only when the assistant is first opened.

import Link from "next/link";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { formatUsd, CONFIRM_LABEL } from "@climbos/plan/assistant";
import { buttonClass } from "@/components/ui/styles";
import { Tooltip } from "@/components/ui/tooltip";
import { ProgressBar } from "@/components/progress";
import { IconArrowUp, IconCheck, IconCompose, IconExpand, IconHistory, IconStop, IconUndo, IconX } from "@/components/icons";
import type { DisplayMessage } from "@/lib/assistant/loop";
import { isDesktop } from "@/lib/assistant/transport";
import { useAssistant, type AssistantState } from "./use-assistant";
import { useVoiceInput, VoiceButton, VoiceNotice } from "./voice-button";

export type PanelProps = { slug: string | null; mode: "float" | "full"; onClose?: () => void; onExpand?: () => void };

export default function AssistantPanel({ slug, mode, onClose, onExpand }: PanelProps) {
  const a = useAssistant(slug);
  const [view, setView] = useState<"chat" | "history">("chat");
  const titleId = useId();
  const full = mode === "full";

  return (
    <section
      role={full ? "region" : "dialog"}
      aria-modal={full ? undefined : false}
      aria-labelledby={titleId}
      data-assistant-panel={mode}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !full) {
          e.stopPropagation();
          onClose?.();
        }
      }}
      className={
        full
          ? "flex min-h-[560px] w-full min-w-0 flex-col overflow-hidden rounded-panel border border-line bg-surface"
          : "fixed bottom-4 right-4 z-[65] flex h-[min(640px,calc(100dvh-32px))] w-[min(420px,calc(100vw-32px))] flex-col overflow-hidden rounded-panel border border-line bg-surface shadow-lg"
      }
    >
      <header className="flex items-center gap-2 border-b border-line px-3 py-2">
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="truncate text-ui font-semibold text-fg">
            climbOS assistant
          </h2>
          <p className="truncate text-caption text-fg-2">Asks before it changes anything.</p>
        </div>
        <HeaderButton label="New conversation" onClick={() => (setView("chat"), a.newChat())}>
          <IconCompose />
        </HeaderButton>
        <HeaderButton
          label={view === "history" ? "Back to the conversation" : "Your earlier conversations"}
          pressed={view === "history"}
          onClick={() => {
            if (view === "chat") a.history.load();
            setView(view === "chat" ? "history" : "chat");
          }}
        >
          <IconHistory />
        </HeaderButton>
        {!full && onExpand ? (
          <HeaderButton label="Open full size" onClick={onExpand}>
            <IconExpand />
          </HeaderButton>
        ) : null}
        {!full && onClose ? (
          <HeaderButton label="Close the assistant (Escape)" onClick={onClose}>
            <IconX />
          </HeaderButton>
        ) : null}
      </header>
      {a.error ? (
        <p className="m-3 rounded-card bg-surface-2 p-3 text-ui text-fg-2" role="status">
          {a.error}
        </p>
      ) : !a.ready ? (
        <div className="m-3 flex flex-col gap-2" role="status">
          <ProgressBar label="Opening the assistant" />
          <p className="text-caption text-fg-2">Opening the assistant</p>
        </div>
      ) : view === "history" ? (
        <HistoryView a={a} onOpen={(id) => (a.history.open(id), setView("chat"))} />
      ) : (
        <Chat a={a} full={full} />
      )}
    </section>
  );
}

function HeaderButton({ label, onClick, pressed, children }: { label: string; onClick: () => void; pressed?: boolean; children: React.ReactNode }) {
  return (
    <Tooltip content={label} className="inline-flex shrink-0">
      <button type="button" aria-label={label} aria-pressed={pressed} onClick={onClick} className={buttonClass("ghost", "sm", "size-7 shrink-0 px-0")}>
        {children}
      </button>
    </Tooltip>
  );
}

function Chat({ a, full }: { a: AssistantState; full: boolean }) {
  const s = a.snapshot!;
  const [draft, setDraft] = useState("");
  const [partial, setPartial] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const waiting = s.pending !== null;
  const desktop = isDesktop();
  const voice = useVoiceInput({
    enabled: desktop,
    onPartial: setPartial,
    onFinal: (text) => {
      setPartial(null);
      if (text) setDraft((d) => (d ? `${d} ${text}` : text));
      input.current?.focus();
    },
  });

  useEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [s.messages, s.progress]);

  const send = (text = draft) => {
    if (!text.trim() || s.busy || waiting) return;
    a.send(text);
    setDraft("");
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  return (
    <>
      <div ref={log} role="log" aria-live="polite" aria-relevant="additions text" aria-label="Conversation" className={`flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3 ${full ? "max-h-[70dvh]" : ""}`}>
        {s.messages.length === 0 ? <Welcome a={a} onPick={send} /> : s.messages.map((m) => <Message key={m.id} m={m} a={a} />)}
        {s.progress ? (
          <div className="flex flex-col gap-1.5 rounded-card border border-line bg-surface-2 p-2.5" role="status">
            <ProgressBar label={s.progress.label} percent={s.progress.percent ?? null} />
            <p className="text-caption text-fg">{s.progress.label}</p>
            {s.progress.detail ? <p className="text-caption text-fg-2">{s.progress.detail}</p> : null}
            {s.progress.slow ? <p className="text-caption text-amber">{s.progress.slow}</p> : null}
          </div>
        ) : null}
      </div>
      {s.undo ? (
        <div className="flex items-center gap-2 border-t border-line px-3 py-1.5">
          <button type="button" onClick={a.undo} disabled={s.busy} className="inline-flex items-center gap-1.5 text-caption text-fg-2 underline-offset-2 hover:text-fg hover:underline disabled:opacity-50">
            <IconUndo className="size-3.5" />
            Undo: {s.undo.label}
          </button>
        </div>
      ) : null}
      {desktop ? <VoiceNotice voice={voice} /> : null}
      <form
        className="flex flex-col gap-1.5 border-t border-line p-2"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <label className="sr-only" htmlFor="assistant-input">
          Message the assistant
        </label>
        <textarea
          id="assistant-input"
          ref={input}
          rows={2}
          value={partial !== null ? `${draft}${draft && partial ? " " : ""}${partial}` : draft}
          readOnly={partial !== null}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          placeholder={waiting ? "Answer the card above first" : "Ask, or tell climbOS what to do"}
          className={`min-h-14 w-full resize-none rounded-control border border-line bg-surface px-3 py-2 text-ui text-fg outline-none placeholder:text-fg-3 focus-visible:border-fg-3 ${partial !== null ? "text-fg-2" : ""}`}
          maxLength={4000}
          aria-describedby="assistant-cost"
        />
        <div className="flex items-center gap-2">
          {desktop ? <VoiceButton voice={voice} disabled={s.busy || waiting} /> : null}
          <p id="assistant-cost" className="min-w-0 flex-1 truncate text-caption text-fg-3">
            {s.costUsd > 0 ? `Cloud AI for this conversation: ${formatUsd(s.costUsd)}` : "⌘J opens and closes the assistant"}
          </p>
          {s.busy && !waiting ? (
            <button type="button" onClick={a.stop} className={buttonClass("secondary", "sm")} aria-label="Stop">
              <IconStop className="size-3.5" />
              Stop
            </button>
          ) : (
            <button type="submit" disabled={!draft.trim() || waiting} className={buttonClass("primary", "sm")} aria-label="Send">
              <IconArrowUp className="size-3.5" />
              Send
            </button>
          )}
        </div>
      </form>
    </>
  );
}

function Welcome({ a, onPick }: { a: AssistantState; onPick: (t: string) => void }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-ui text-fg-2">
        Ask about your leads, signals and outreach, or tell climbOS what to do. You&rsquo;re on {a.page.title}
        {a.page.selection ? `, with ${a.page.selection.ids.length} selected` : ""}.
      </p>
      <ul className="flex flex-col gap-1.5" aria-label="Suggested for this page">
        {a.suggestions.map((t) => (
          <li key={t}>
            <button type="button" onClick={() => onPick(t)} className="w-full rounded-control border border-line px-3 py-2 text-left text-ui text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-fg-3">
              {t}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Message({ m, a }: { m: DisplayMessage; a: AssistantState }) {
  switch (m.kind) {
    case "user":
      return <p className="ml-8 self-end whitespace-pre-wrap rounded-card bg-surface-2 px-3 py-2 text-ui text-fg">{m.text}</p>;
    case "assistant":
      return (
        <p className="mr-4 whitespace-pre-wrap text-ui text-fg" aria-busy={m.streaming || undefined}>
          {m.text}
        </p>
      );
    case "notice":
      return (
        <p role={m.tone === "error" ? "alert" : "status"} className={`rounded-card px-3 py-2 text-ui ${m.tone === "error" ? "bg-red-soft text-fg" : "bg-surface-2 text-fg-2"}`}>
          {m.text}
        </p>
      );
    case "action":
      return (
        <div className="flex items-start gap-2 text-caption">
          <span aria-hidden="true" className={`mt-0.5 ${m.status === "done" ? "text-sage" : m.status === "failed" || m.status === "refused" ? "text-red" : "text-fg-3"}`}>
            {m.status === "done" ? <IconCheck className="size-3.5" /> : m.status === "undone" ? <IconUndo className="size-3.5" /> : <IconX className="size-3.5" />}
          </span>
          <p className="min-w-0 flex-1 text-fg-2">
            <span className="sr-only">{STATUS_WORD[m.status]}: </span>
            {m.summary}
            {m.link ? (
              <>
                {" "}
                <Link href={m.link.href} className="text-fg underline underline-offset-2">
                  {m.link.label}
                </Link>
              </>
            ) : null}
          </p>
        </div>
      );
    case "confirm":
      return <ConfirmCard m={m} a={a} />;
  }
}

const STATUS_WORD = { done: "Done", failed: "Didn't work", cancelled: "Cancelled", refused: "Not allowed", undone: "Undone" } as const;

function ConfirmCard({ m, a }: { m: Extract<DisplayMessage, { kind: "confirm" }>; a: AssistantState }) {
  const id = useId();
  const confirmRef = useRef<HTMLButtonElement>(null);
  const waiting = m.state === "waiting";
  useEffect(() => {
    if (waiting) confirmRef.current?.focus();
  }, [waiting]);
  return (
    <div role="group" aria-labelledby={`${id}-t`} aria-describedby={`${id}-d`} className={`flex flex-col gap-2 rounded-card border p-3 ${waiting ? "border-fg-3 bg-surface" : "border-line bg-surface-2"}`}>
      <p className="text-caption text-fg-2">{CONFIRM_LABEL[m.cls]}</p>
      <p id={`${id}-t`} className="text-ui font-semibold text-fg">
        {m.card.title}
      </p>
      <ul id={`${id}-d`} className="flex flex-col gap-0.5 text-ui text-fg-2">
        {m.card.lines.map((l, i) => (
          <li key={i} className="break-words">
            {l}
          </li>
        ))}
        {m.card.cost ? <li className="text-fg">{m.card.cost}</li> : null}
        {m.card.irreversible ? <li className="text-fg">This can&rsquo;t be undone.</li> : null}
      </ul>
      {waiting ? (
        <div className="flex gap-2">
          <button ref={confirmRef} type="button" onClick={() => a.decide(true)} className={buttonClass(m.cls === "delete_merge" ? "destructive" : "primary", "sm")}>
            {m.card.confirmLabel ?? "Confirm"}
          </button>
          <button type="button" onClick={() => a.decide(false)} className={buttonClass("secondary", "sm")}>
            Cancel
          </button>
        </div>
      ) : (
        <p className="text-caption text-fg-3">{m.state === "confirmed" ? "Confirmed" : "Cancelled"}</p>
      )}
    </div>
  );
}

function HistoryView({ a, onOpen }: { a: AssistantState; onOpen: (id: string) => void }) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const list = a.history.list;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
      <p className="text-caption text-fg-2">Only you can see these. They sync to your own Macs.</p>
      {list === null ? (
        <div role="status" className="flex flex-col gap-1.5">
          <ProgressBar label="Loading your conversations" />
          <p className="text-caption text-fg-2">Loading your conversations</p>
        </div>
      ) : list.length === 0 ? (
        <p className="text-ui text-fg-2">No earlier conversations.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {list.map((c) => (
            <li key={c.id}>
              <button type="button" onClick={() => onOpen(c.id)} className="flex w-full flex-col rounded-control px-2 py-1.5 text-left hover:bg-hover">
                <span className="truncate text-ui text-fg">{c.title || "Untitled"}</span>
                <span className="text-caption text-fg-3">
                  {new Date(c.updated_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}
                  {c.cost_usd > 0 ? ` · ${formatUsd(c.cost_usd)}` : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-auto border-t border-line pt-2">
        {asking ? (
          <div className="flex flex-col gap-2" role="group" aria-label="Clear your history">
            <p className="text-ui text-fg">Clear all your assistant conversations? This removes them from your Macs and can&rsquo;t be undone.</p>
            <div className="flex gap-2">
              <button
                type="button"
                className={buttonClass("destructive", "sm")}
                onClick={async () => {
                  const n = await a.history.clear();
                  setAsking(false);
                  setNote(n === null ? "Your history couldn't be cleared. Try again." : "Your history is cleared.");
                }}
              >
                Clear history
              </button>
              <button type="button" className={buttonClass("secondary", "sm")} onClick={() => setAsking(false)}>
                Keep it
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className={buttonClass("ghost", "sm")} onClick={() => setAsking(true)} disabled={!list?.length}>
            Clear history
          </button>
        )}
        {note ? (
          <p role="status" className="mt-1 text-caption text-fg-2">
            {note}
          </p>
        ) : null}
      </div>
    </div>
  );
}
