import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { ButtonLink } from "@/components/ui";
import { currentUser } from "@/lib/supabase/server";
import { adminRole, canClaimAdmin } from "@/lib/admin";
import { claimFirstAdmin } from "@/app/admin-actions";
import { ActionForm } from "./action-form";
import { IconLock } from "./icons";

/** Shows children only to platform staff; everyone else sees the no-access page. */
export async function AdminGate({ children }: { children: ReactNode }) {
  // Both at once: the user is checked locally, and the role is cached for the request.
  const [user, role] = await Promise.all([currentUser(), adminRole()]);
  if (!user) redirect("/sign-in?next=/admin");
  if (role) return <>{children}</>;
  const canClaim = await canClaimAdmin();
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-20 text-center">
      <div className="mb-1 grid size-10 place-items-center rounded-lg border border-line bg-surface-2 text-fg-3">
        <IconLock />
      </div>
      <h1 className="text-xl tracking-tight">You don&apos;t have access</h1>
      <p className="max-w-sm text-[13px] text-fg-2">
        This area is for climbOS staff. You&apos;re signed in as {user.email ?? "an account without an email"}. Ask a platform owner to add you.
      </p>
      {canClaim ? (
        <div className="mt-2 flex flex-col items-center gap-2">
          <p className="max-w-sm text-xs text-fg-2">No admins exist yet, and your email is on the bootstrap list. Claim the first owner seat to set up the console.</p>
          <ActionForm action={claimFirstAdmin} submit="Claim admin" pending="Claiming…" />
        </div>
      ) : (
        <ButtonLink href="/app" variant="secondary" className="mt-2">Back to the app</ButtonLink>
      )}
    </div>
  );
}

/** For pages that only owners may change: true when the viewer is an owner. */
export async function isOwner(): Promise<boolean> {
  return (await adminRole()) === "owner";
}
