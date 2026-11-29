import { supabaseConfigured } from "@/lib/supabase/env";
import { safeNext } from "@/lib/safe-next";
import { ErrorText } from "@/components/ui";
import { signInWithGoogle } from "./actions";
import { GoogleButtonClient } from "./google-button-client";

export async function GoogleButton({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  if (!supabaseConfigured()) {
    return <ErrorText>Sign-in isn&apos;t set up on this copy of climbOS yet: the Supabase settings are missing.</ErrorText>;
  }
  return (
    <div className="flex flex-col gap-3">
      <ErrorText>{error}</ErrorText>
      <form action={signInWithGoogle}>
        <input type="hidden" name="next" value={safeNext(next)} />
        <GoogleButtonClient />
      </form>
    </div>
  );
}
