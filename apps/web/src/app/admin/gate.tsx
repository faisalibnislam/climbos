import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { ButtonLink } from "@/components/ui";
import { currentUser } from "@/lib/supabase/server";
import { adminRole, canClaimAdmin } from "@/lib/admin";
import { claimFirstAdmin } from "@/app/admin-actions";
import { ActionForm } from "./action-form";
import { IconLock } from "@/components/icons";

/** Shows children only to the team's Owner and Admins; Members and everyone else see the no-access page. */
export async function AdminGate({ children }: { children: ReactNode }) {
  // Both at once: the user is checked locally, and the role is cached for the request.
  const [user, role] = await Promise.all([currentUser(), adminRole()]);
  if (!user) redirect("/sign-in?next=/admin");
  if (role) return <>{children}</>;
  const canClaim = await canClaimAdmin();
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-20 text-center">
      <div className="mb-1 grid size-10 place-items-center rounded-card border border-line bg-surface-2 text-fg-3">
        <IconLock />
      </div>
      <h1 className="text-page-title">Admin is for Owners and Admins</h1>
      <p className="max-w-[48ch] text-body text-fg-2">
        You&apos;re signed in as {user.email ?? "an account without an email"}. Everything else in climbOS is yours to use. If you need something changed here, ask an Owner or Admin.
      </p>
      {canClaim ? (
        <div className="mt-2 flex flex-col items-center gap-2">
          <p className="max-w-sm text-meta text-fg-2">Nobody is on the team yet, and your email is on the bootstrap list. Claim the Owner seat to set up the console.</p>
          <ActionForm action={claimFirstAdmin} submit="Claim admin" pending="Claiming…" />
        </div>
      ) : (
        <ButtonLink href="/app" variant="secondary" className="mt-2">Back to the app</ButtonLink>
      )}
    </div>
  );
}

/**
 * For Admin pages that change things: true for the Owner and Admins. (Admins
 * may do everything in the Admin area since the one-team roles; the name is
 * kept for the pages that call it.)
 */
export async function isOwner(): Promise<boolean> {
  return (await adminRole()) !== null;
}
