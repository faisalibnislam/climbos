"use client";

// Landing pages › Web address (Mac app, G34): pages live at pages.climbos.app/<workspace>/<page>, or on the team's own
// domain once its CNAME points to pages.climbos.app. "Check and use" runs the DNS check on this Mac and again on the
// relay (POST /__climbos/pages/domain, Owners and Admins).
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, inputClass, toast, useConfirm } from "@/components/ui";
import { CopyValue } from "@/components/ui/copy-value";
import { ProgressBar } from "@/components/progress";
import { EngineError, engineApi } from "@/desktop/data/engine";

const PAGES_HOST = "pages.climbos.app";

export function DomainCard({ slug, workspaceId, canManage, domain }: { slug: string; workspaceId: string; canManage: boolean; domain: { host: string; verified_at: string | null; error: string | null } | null }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [host, setHost] = useState(domain?.verified_at ? "" : (domain?.host ?? ""));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(domain && !domain.verified_at ? domain.error : null);
  const live = domain?.verified_at ? domain.host : null;

  const save = async (next: string | null) => {
    setError(null);
    setBusy(next ? `Checking ${next}'s DNS and connecting it` : "Going back to the climbOS address");
    try {
      await engineApi("/__climbos/pages/domain", { workspaceId, host: next });
      toast(next ? `Pages now live at ${next}` : `Pages are back on ${PAGES_HOST}`, { tone: "success" });
      setHost("");
      router.refresh();
    } catch (e) {
      setError(e instanceof EngineError ? e.message : "We couldn't change the domain. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!live) return;
    const yes = await confirm({ title: `Stop using ${live}?`, body: `Published pages move back to ${PAGES_HOST}/${slug}/. Links to ${live} stop working.`, confirmLabel: "Stop using it", destructive: true });
    if (yes) await save(null);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="text-meta text-fg-2">Pages are at</span>
        <CopyValue value={live ? `https://${live}/` : `https://${PAGES_HOST}/${slug}/`} label="pages address" className="text-ui font-medium text-fg" />
      </div>
      {canManage ? (
        live ? (
          <div>
            <Button variant="secondary" size="sm" onClick={() => void remove()} pending={busy !== null} disabled={busy !== null}>
              Stop using {live}
            </Button>
          </div>
        ) : (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (host.trim()) void save(host.trim());
            }}
          >
            <Field label="Your own domain (optional)" hint={`Add a CNAME record for it pointing to ${PAGES_HOST}, then check.`}>
              <span className="flex flex-wrap gap-2">
                <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="go.yourcompany.com" maxLength={253} className={`${inputClass} max-w-xs`} />
                <Button type="submit" variant="secondary" pending={busy !== null} disabled={busy !== null || !host.trim()}>
                  Check and use
                </Button>
              </span>
            </Field>
          </form>
        )
      ) : null}
      {busy ? (
        <div className="flex flex-col gap-1.5">
          <ProgressBar label={busy} />
          <p aria-live="polite" className="text-meta text-fg-2">{busy}…</p>
        </div>
      ) : null}
      {error && !busy ? (
        <p role="alert" className="text-meta text-red">
          {error}
        </p>
      ) : null}
    </div>
  );
}
