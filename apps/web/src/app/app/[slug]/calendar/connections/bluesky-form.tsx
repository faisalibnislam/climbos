import { LinkForm } from "@/components/link-form";
import { buttonClass, inputClass } from "@/components/ui";

// Bluesky sign-in. Most accounts live on bsky.social, so the button alone is
// enough: Bluesky asks which account to use. Accounts on another server can
// give their handle first. Nobody types a password here.
export function BlueskyConnect({ slug, again }: { slug: string; again: boolean }) {
  return (
    <LinkForm action="/api/connections/bluesky/start" className="flex flex-col gap-2">
      <input type="hidden" name="ws" value={slug} />
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className={buttonClass(again ? "secondary" : "primary", "sm")}>{again ? "Connect another" : "Connect Bluesky"}</button>
        <details className="text-xs text-fg-3">
          <summary className="cursor-pointer select-none hover:text-fg-2">Account on another server?</summary>
          <label className="mt-2 flex min-w-56 flex-col gap-1 text-xs text-fg-2">
            Your handle
            <input name="handle" autoComplete="off" spellCheck={false} placeholder="you.example.com" className={inputClass} />
          </label>
        </details>
      </div>
      <p className="text-xs text-fg-3">You sign in on Bluesky&apos;s own page and approve climbOS. climbOS never sees your password.</p>
    </LinkForm>
  );
}
