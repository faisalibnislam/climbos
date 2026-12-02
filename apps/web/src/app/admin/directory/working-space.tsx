"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { Button, ErrorText } from "@/components/ui";
import { localRpc, sizeLabel } from "./local-file";

// Admin › Directory › Settings (Mac app only): "Working space for big imports", a folder on another drive where big
// imports put their temporary and staging files; the Directory itself stays on the Mac. Kept per Mac, never synced
// (apps/mac/src/engine/directory/working-space.ts). Change opens the system's folder chooser; Reset goes back to the Mac.

export type WorkingSpaceView = {
  path: string | null;
  available: boolean;
  free: number | null;
  note: string | null;
  mac_path: string;
  mac_free: number | null;
  floor: number;
};

export function WorkingSpace({ initial = null }: { initial?: WorkingSpaceView | null }) {
  const id = useId();
  const [view, setView] = useState<WorkingSpaceView | null>(initial);
  const [busy, setBusy] = useState<"change" | "reset" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await localRpc<WorkingSpaceView>("climbos_directory_working_space"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "The working space couldn't be read.");
    }
  }, []);
  useEffect(() => {
    if (!initial) void load();
  }, [initial, load]);

  const act = async (kind: "change" | "reset") => {
    setBusy(kind);
    setError(null);
    try {
      setView(await localRpc<WorkingSpaceView>("climbos_directory_set_working_space", kind === "reset" ? { reset: true } : { pick: true }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "That folder can't be used.");
    } finally {
      setBusy(null);
    }
  };

  const free = (b: number | null) => (b === null ? "free space unknown" : `${sizeLabel(b)} free`);
  return (
    <section className="flex min-w-0 flex-col rounded-card border border-line bg-surface" aria-labelledby={`${id}-title`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id={`${id}-title`} className="text-section-title">
            Working space for big imports
          </h2>
          <p className="truncate text-meta text-fg-2">Temporary files go to a folder on another drive. The Directory stays on this Mac.</p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => void act("change")}>
            {busy === "change" ? "Choosing…" : view?.path ? "Change" : "Choose folder"}
          </Button>
          {view?.path ? (
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void act("reset")}>
              {busy === "reset" ? "Resetting…" : "Reset"}
            </Button>
          ) : null}
        </div>
      </div>
      <div className="flex flex-col gap-1 p-4 text-ui">
        {!view ? (
          <p className="text-fg-2">{error ? "" : "Loading…"}</p>
        ) : view.path ? (
          <>
            <p className="break-all font-medium">{view.path}</p>
            <p className="tnum text-meta text-fg-2">{view.available ? free(view.free) : "Not available now"}</p>
            {view.note ? <p className="text-meta text-red">{view.note}</p> : null}
          </>
        ) : (
          <>
            <p>This Mac</p>
            <p className="tnum text-meta text-fg-2">{free(view.mac_free)}</p>
          </>
        )}
        {view ? (
          <p className="text-meta text-fg-2">
            Imports use every disk&apos;s space except its last {sizeLabel(view.floor)}. If the working space&apos;s drive is unplugged, imports work on this Mac and say so.
          </p>
        ) : null}
        <ErrorText>{error}</ErrorText>
      </div>
    </section>
  );
}
