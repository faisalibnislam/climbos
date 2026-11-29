import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { IconArrowRight } from "@/components/icons";
import { ButtonLink } from "@/components/ui";
import { currentUser } from "@/lib/supabase/server";
import { supabaseConfigured } from "@/lib/supabase/env";

// The public pages are static; only these small holes check who is signed in,
// so a returning customer sees "Open climbOS" instead of "Sign in" and "Request a demo".
async function signedIn(): Promise<boolean> {
  if (!supabaseConfigured()) return false;
  try {
    return Boolean(await currentUser());
  } catch (e) {
    unstable_rethrow(e);
    return false;
  }
}

function SignedOutHeader() {
  return (
    <>
      <Link href="/sign-in" className="rounded-md px-2.5 py-1.5 text-[13px] text-fg-2 hover:bg-hover hover:text-fg">
        Sign in
      </Link>
      <ButtonLink href="/demo" size="sm">Request a demo</ButtonLink>
    </>
  );
}

async function HeaderInner() {
  if (!(await signedIn())) return <SignedOutHeader />;
  return (
    <ButtonLink href="/app" size="sm">
      Open climbOS <IconArrowRight />
    </ButtonLink>
  );
}

export function HeaderAuth() {
  return (
    <Suspense fallback={<SignedOutHeader />}>
      <HeaderInner />
    </Suspense>
  );
}

async function CtaInner({ signedOut, className }: { signedOut: ReactNode; className?: string }) {
  if (!(await signedIn())) return <>{signedOut}</>;
  return (
    <ButtonLink href="/app" className={className}>
      Open climbOS <IconArrowRight />
    </ButtonLink>
  );
}

/** The main call to action: "Request a demo" for visitors (climbOS is invite-only), "Open climbOS" once signed in. */
export function PrimaryCta({ label = "Request a demo", href = "/demo", className = "h-10 px-4 text-sm" }: { label?: string; href?: string; className?: string }) {
  const signedOut = (
    <ButtonLink href={href} className={className}>
      {label} <IconArrowRight />
    </ButtonLink>
  );
  return (
    <Suspense fallback={signedOut}>
      <CtaInner signedOut={signedOut} className={className} />
    </Suspense>
  );
}
