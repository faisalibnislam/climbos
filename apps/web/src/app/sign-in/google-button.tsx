import { supabaseConfigured } from "@/lib/supabase/env";
import { safeNext } from "@/lib/safe-next";
import { ButtonLink, ErrorText } from "@/components/ui";
import { signInWithGoogle } from "./actions";
import { GoogleButtonClient } from "./google-button-client";
import { signInError } from "./messages";

export async function GoogleButton({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error: code } = await searchParams;
  if (!supabaseConfigured()) {
    return <ErrorText>Sign-in isn&apos;t set up on this copy of climbOS yet: the Supabase settings are missing.</ErrorText>;
  }
  const error = signInError(code);
  // Someone who isn't invited gets one clear next step: request a demo.
  if (error?.kind === "invite-only") {
    return (
      <div className="flex flex-col gap-3">
        {/* The info Banner's look, drawn here so the sign-in page doesn't load the Tooltip with components/ui/page. */}
        <p role="note" className="rounded-card bg-blue-soft px-4 py-3 text-ui text-blue">
          {error.message}
        </p>
        <ButtonLink href="/demo" size="lg" className="w-full">
          Request a demo
        </ButtonLink>
        <form action={signInWithGoogle}>
          <input type="hidden" name="next" value={safeNext(next)} />
          <GoogleButtonClient label="Try another Google account" />
        </form>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <ErrorText>{error?.message}</ErrorText>
      <form action={signInWithGoogle}>
        <input type="hidden" name="next" value={safeNext(next)} />
        <GoogleButtonClient />
      </form>
    </div>
  );
}
