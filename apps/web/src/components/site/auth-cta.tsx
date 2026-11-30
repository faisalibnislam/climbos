import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { IconArrowRight } from "@/components/icons";
import { ButtonLink } from "@/components/ui";
import { currentUser } from "@/lib/supabase/server";
import { supabaseConfigured } from "@/lib/supabase/env";
import { APP_PAUSED } from "@/lib/site-mode";

// The public pages are static; only these small holes check who is signed in,
// so a returning customer sees "Open climbOS" instead of "Sign in" and "Request a demo".
async function signedIn(): Promise<boolean> {
  // Nobody can be signed in while the web app is paused.
  if (APP_PAUSED || !supabaseConfigured()) return false;
  try {
    return Boolean(await currentUser());
  } catch (e) {
    unstable_rethrow(e);
    return false;
  }
}

/** A quiet text link in the site header. */
export const siteLinkClass = "inline-flex h-9 items-center rounded-control px-3 text-ui text-fg-2 hover:bg-hover hover:text-fg";
/** A row in the phone menu (44px tall). */
export const menuLinkClass = "flex h-11 items-center rounded-control px-3 text-body text-fg hover:bg-hover";

function SignedOutHeader() {
  return (
    <>
      {/* On phones Sign in lives in the menu, so the bar keeps the logo, the one action and the menu button. */}
      {!APP_PAUSED && (
        <Link href="/sign-in" className={`${siteLinkClass} max-md:hidden`}>
          Sign in
        </Link>
      )}
      <ButtonLink href="/demo" size="sm">
        Request a demo
      </ButtonLink>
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

// Plain links in the phone menu (see components/site/mobile-menu.tsx).
const signInRow = (
  <a href="/sign-in" className={menuLinkClass}>
    Sign in
  </a>
);

async function MenuInner() {
  if (!(await signedIn())) return signInRow;
  return (
    // eslint-disable-next-line @next/next/no-html-link-for-pages -- a full page load closes the phone menu
    <a href="/app" className={menuLinkClass}>
      Open climbOS
    </a>
  );
}

/** The sign-in (or Open climbOS) row of the phone menu. */
export function MenuAuth() {
  if (APP_PAUSED) return null;
  return (
    <Suspense fallback={signInRow}>
      <MenuInner />
    </Suspense>
  );
}

async function CtaInner({ signedOut, className }: { signedOut: ReactNode; className?: string }) {
  if (!(await signedIn())) return <>{signedOut}</>;
  return (
    <ButtonLink href="/app" size="lg" className={className}>
      Open climbOS <IconArrowRight />
    </ButtonLink>
  );
}

/** The main call to action: "Request a demo" for visitors (climbOS is invite-only), "Open climbOS" once signed in. */
export function PrimaryCta({ label = "Request a demo", href = "/demo", className = "" }: { label?: string; href?: string; className?: string }) {
  const signedOut = (
    <ButtonLink href={href} size="lg" className={className}>
      {label}
    </ButtonLink>
  );
  return (
    <Suspense fallback={signedOut}>
      <CtaInner signedOut={signedOut} className={className} />
    </Suspense>
  );
}
