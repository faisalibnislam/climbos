"use client";

// Saved searches: save the current filters under a name, then open, rename or
// delete them. Every member can open them; owners and editors change them.
// A search with its alert on is run again after each Directory import or
// rebuild; "N new" opens just the people it found.

import { Popover } from "@base-ui/react/popover";
import { useState, type FormEvent } from "react";
import { Button, DropdownMenu, MenuItem, toast, useConfirm } from "@/components/ui";
import { buttonClass, inputClass, layerClass, triggerCollision, popupClass } from "@/components/ui/styles";
import { activeFilterCount, cleanName, formatNumber, type DirectoryClient, type DirectorySearchFilters, type SavedAlert, type SavedSearch } from "@/lib/directory-search";
import { WaitProgress } from "./parts";
import { IconChevronDown, IconEllipsis } from "@/components/icons";

const message = (e: unknown) => (e instanceof Error && e.message ? e.message : "That didn't work. Try again.");

export function SavedSearches({
  ws,
  client,
  canEdit,
  filters,
  onOpenSearch,
}: {
  ws: string;
  client: DirectoryClient;
  canEdit: boolean;
  filters: DirectorySearchFilters;
  onOpenSearch: (s: SavedSearch) => void;
}) {
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<SavedSearch[] | null>(null);
  const [busy, setBusy] = useState<null | "load" | "save" | "rename" | "delete" | "alert">(null);
  const [alerts, setAlerts] = useState<Record<string, SavedAlert>>({});
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);

  const run = async (kind: NonNullable<typeof busy>, work: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  };

  const load = () =>
    run("load", async () => {
      const [list, found] = await Promise.all([client.listSaved(ws), client.savedAlerts ? client.savedAlerts(ws).catch(() => ({})) : Promise.resolve({})]);
      setRows(list);
      setAlerts(found);
    });

  const setAlert = (s: SavedSearch, on: boolean) =>
    run("alert", async () => {
      if (!client.setSavedAlert) return;
      const row = await client.setSavedAlert(s.id, on);
      setRows((r) => (r ?? []).map((x) => (x.id === row.id ? row : x)));
      toast(on ? `You'll hear when new people match "${row.name}"` : `Alerts off for "${row.name}"`, { tone: "success" });
    });

  const save = (e: FormEvent) => {
    e.preventDefault();
    const n = cleanName(name);
    if (!n) return setError("Name the search first.");
    void run("save", async () => {
      const row = await client.createSaved(ws, n, filters);
      setRows((r) => [...(r ?? []), row].sort((a, b) => a.name.localeCompare(b.name)));
      setName("");
      toast(`Saved "${row.name}"`, { tone: "success" });
    });
  };

  const rename = (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const n = cleanName(editing.name);
    if (!n) return setError("A saved search needs a name.");
    void run("rename", async () => {
      const row = await client.renameSaved(editing.id, n);
      setRows((r) => (r ?? []).map((x) => (x.id === row.id ? row : x)));
      setEditing(null);
    });
  };

  const remove = async (s: SavedSearch) => {
    const ok = await confirm({ title: `Delete "${s.name}"?`, body: "The saved search goes for everyone in this workspace. People already in your leads stay.", confirmLabel: "Delete search", destructive: true });
    if (!ok) return;
    void run("delete", async () => {
      await client.deleteSaved(s.id);
      setRows((r) => (r ?? []).filter((x) => x.id !== s.id));
    });
  };

  const stages: Record<NonNullable<typeof busy>, string> = {
    load: "Loading your saved searches",
    save: "Saving this search",
    rename: "Renaming the search",
    delete: "Deleting the search",
    alert: "Saving the alert",
  };
  const nothingToSave = activeFilterCount(filters) === 0;

  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o && rows === null && busy === null) void load();
        if (!o) setEditing(null);
      }}
    >
      <Popover.Trigger className={buttonClass("secondary")}>
        Saved searches <IconChevronDown className="size-4 text-fg-3" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className={layerClass} collisionAvoidance={triggerCollision} side="bottom" align="end" sideOffset={4} collisionPadding={8}>
          <Popover.Popup className={`${popupClass} flex max-h-[var(--available-height)] w-80 max-w-[var(--available-width)] flex-col overflow-y-auto`}>
            <div className="flex flex-col gap-0.5 border-b border-line px-3 py-2.5">
              <Popover.Title className="text-section-title">Saved searches</Popover.Title>
              <Popover.Description className="text-meta text-fg-2">Shared with everyone in this workspace.</Popover.Description>
            </div>
            <WaitProgress className="px-3 pt-2" pending={busy !== null} title={busy ? stages[busy] : "Working"} stages={[busy ? stages[busy] : "Working"]} expectedMs={1_500} />
            {error ? (
              <p role="alert" className="mx-3 mt-2 rounded-chip bg-red-soft px-2 py-1.5 text-meta text-red">
                {error}
              </p>
            ) : null}
            <ul className="max-h-72 overflow-y-auto p-1" aria-label="Saved searches">
              {rows === null ? (
                <li className="px-2 py-3 text-meta text-fg-2">{busy === "load" ? "Loading…" : "Couldn't load them."}</li>
              ) : rows.length === 0 ? (
                <li className="px-2 py-3 text-meta text-fg-2">Nothing saved yet. Pick some filters, then save them here.</li>
              ) : (
                rows.map((s) =>
                  editing?.id === s.id ? (
                    <li key={s.id} className="p-1">
                      <form onSubmit={rename} className="flex gap-1">
                        <input
                          autoFocus
                          aria-label="New name"
                          value={editing.name}
                          maxLength={80}
                          onChange={(e) => setEditing({ id: s.id, name: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.stopPropagation();
                              setEditing(null);
                            }
                          }}
                          className={`${inputClass} h-7`}
                        />
                        <Button type="submit" size="sm" variant="secondary" pending={busy === "rename"}>
                          Rename
                        </Button>
                      </form>
                    </li>
                  ) : (
                    <li key={s.id} className="group flex items-center gap-1 rounded-chip hover:bg-hover">
                      <button
                        type="button"
                        onClick={() => {
                          onOpenSearch(s);
                          setOpen(false);
                        }}
                        className="min-h-8 min-w-0 flex-1 truncate rounded-chip px-2 text-left text-ui outline-none focus-visible:ring-2 focus-visible:ring-sage"
                      >
                        {s.name}
                        {s.alert ? <span className="ml-1.5 text-meta text-fg-2">· Alert on</span> : null}
                      </button>
                      {(() => {
                        const a = alerts[s.id];
                        if (!s.alert || !a || a.new_count <= 0 || a.new_from === null || a.new_to === null) return null;
                        const range: [number, number] = [a.new_from, a.new_to];
                        return (
                          <button
                            type="button"
                            onClick={() => {
                              onOpenSearch({ ...s, filters: { ...s.filters, newIds: range } });
                              setOpen(false);
                            }}
                            className="shrink-0 rounded-chip px-2 py-1 text-meta font-medium text-sage hover:bg-press"
                          >
                            {a.new_count > 1000 ? "1,000+" : formatNumber(a.new_count)} new
                          </button>
                        );
                      })()}
                      {canEdit ? (
                        <DropdownMenu
                          align="end"
                          trigger={
                            <button type="button" aria-label={`More for ${s.name}`} className="grid size-7 shrink-0 place-items-center rounded-chip text-fg-2 hover:bg-press hover:text-fg">
                              <IconEllipsis />
                            </button>
                          }
                        >
                          <MenuItem onClick={() => setEditing({ id: s.id, name: s.name })}>Rename</MenuItem>
                          {client.setSavedAlert ? (
                            <MenuItem onClick={() => void setAlert(s, !s.alert)}>{s.alert ? "Stop alerts" : "Alert me about new people"}</MenuItem>
                          ) : null}
                          <MenuItem tone="danger" onClick={() => void remove(s)}>
                            Delete
                          </MenuItem>
                        </DropdownMenu>
                      ) : null}
                    </li>
                  ),
                )
              )}
            </ul>
            {canEdit ? (
              <form onSubmit={save} className="flex flex-col gap-1.5 border-t border-line p-3">
                <label htmlFor="saved-search-name" className="text-ui font-medium">
                  Save this search
                </label>
                <div className="flex gap-1.5">
                  <input
                    id="saved-search-name"
                    value={name}
                    maxLength={80}
                    placeholder="Marketing heads in Texas"
                    onChange={(e) => setName(e.target.value)}
                    disabled={nothingToSave}
                    className={`${inputClass} h-7`}
                  />
                  <Button type="submit" size="sm" variant="secondary" pending={busy === "save"} disabled={nothingToSave}>
                    Save
                  </Button>
                </div>
                {nothingToSave ? <p className="text-meta text-fg-2">Pick a filter or type keywords first.</p> : null}
              </form>
            ) : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
