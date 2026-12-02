"use client";

// The Mac app only (NEXT_PUBLIC_CLIMBOS_LOCAL): People Data Labs' free company dataset into the
// Directory (1.1.02). PDL hands the file out through a form, so the admin pastes the download link
// it gives them; the size is shown before anything downloads, and the import (download, unpack,
// read, build companies) runs as a Directory job with its live bar under Imports.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, ErrorText, inputClass } from "@/components/ui";
import { CopyValue } from "@/components/ui/copy-value";
import { PendingProgress } from "@/components/progress";
import { localRpc, sizeLabel } from "./local-file";

type Checked = { bytes: number | null; filename: string; resumable: boolean; licence: string };

export function PdlDataset() {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [checked, setChecked] = useState<Checked | null>(null);
  const [busy, setBusy] = useState<"check" | "start" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);

  const check = async () => {
    setBusy("check");
    setError(null);
    setChecked(null);
    try {
      setChecked(await localRpc<Checked>("climbos_directory_pdl_check", { url: url.trim() }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "That link couldn't be checked.");
    } finally {
      setBusy(null);
    }
  };
  const start = async () => {
    setBusy("start");
    setError(null);
    try {
      await localRpc("climbos_directory_pdl_import", { url: url.trim(), bytes: checked?.bytes ?? null });
      setStarted(true);
      setUrl("");
      setChecked(null);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The import couldn't start.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-meta text-fg-2">
        Fill in the form at{" "}
        <CopyValue value="https://www.peopledatalabs.com/company-dataset" label="link" open="https://www.peopledatalabs.com/company-dataset">
          <span className="font-medium text-fg">peopledatalabs.com/company-dataset</span>
        </CopyValue>
        , then paste the download link it gives you.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          className={`${inputClass} min-w-0 flex-1 basis-72`}
          value={url}
          placeholder="https://…"
          aria-label="Download link"
          onChange={(e) => {
            setUrl(e.target.value);
            setChecked(null);
            setStarted(false);
          }}
        />
        <Button variant="secondary" disabled={!url.trim() || busy !== null} onClick={() => void check()}>
          Check size
        </Button>
      </div>
      <PendingProgress pending={busy === "check"} stages={["Asking the server for the file's size"]} expectedMs={3_000} />
      {checked ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-control bg-surface-2 px-3 py-2">
          <span className="text-meta tnum">
            {checked.filename}: {checked.bytes ? sizeLabel(checked.bytes) : "size not given"}
            {checked.resumable ? ", resumes if stopped" : ", can't resume if stopped"}. {checked.licence}
          </span>
          <Button disabled={busy !== null} onClick={() => void start()}>
            Download and import
          </Button>
        </div>
      ) : null}
      {started ? <p className="text-meta text-fg-2">Started. Its progress shows under Imports below.</p> : null}
      {error ? <ErrorText>{error}</ErrorText> : null}
    </div>
  );
}
