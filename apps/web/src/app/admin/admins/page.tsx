import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, Field, Pill, Select, Tooltip, inputClass } from "@/components/ui";
import { currentUser } from "@/lib/supabase/server";
import { listAdmins } from "@/lib/admin";
import { addAdmin, removeAdmin } from "@/app/admin-actions";
import { ActionForm } from "../action-form";
import { cap, day } from "../format";
import { isOwner } from "../gate";
import { Avatar, LoadError, PageHeader, PageSkeleton } from "../shell";

export const metadata: Metadata = { title: "Admins" };

export default function AdminAdmins() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AdminsContent />
    </Suspense>
  );
}

async function AdminsContent() {
  let admins;
  try {
    admins = await listAdmins();
  } catch (e) {
    return <LoadError message={(e as Error).message} />;
  }
  const [owner, me] = await Promise.all([isOwner(), currentUser()]);
  const owners = admins.filter((a) => a.role === "owner").length;

  return (
    <>
      <PageHeader title="Admins" subtitle="Owners can do everything here. Support can look after users and workspaces but can't change keys, settings or admins." />
      <div className="grid items-start gap-6 p-6 lg:grid-cols-[1fr_340px]">
        <Card className="overflow-hidden">
          <ul>
            {admins.map((a) => {
              const lastOwner = a.role === "owner" && owners === 1;
              return (
                <li key={a.user_id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                  <Avatar name={a.full_name ?? a.email ?? "?"} />
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="truncate text-[13px] font-medium">
                      {a.full_name ?? a.email}
                      {a.user_id === me?.id ? <span className="font-normal text-fg-3"> (you)</span> : null}
                    </p>
                    <p className="truncate text-xs text-fg-3">
                      {a.email} · Added {day(a.created_at)}
                      {a.added_by_email && a.added_by_email !== a.email ? ` by ${a.added_by_email}` : ""}
                    </p>
                  </div>
                  <Pill tone={a.role === "owner" ? "good" : "info"}>{cap(a.role)}</Pill>
                  {owner && !lastOwner ? (
                    <ActionForm
                      action={removeAdmin}
                      inline
                      size="sm"
                      variant="danger"
                      submit="Remove"
                      pending="Removing…"
                      confirm={a.user_id === me?.id ? "Remove your own admin access? You'll lose this console straight away." : `Remove ${a.email} as an admin?`}
                    >
                      <input type="hidden" name="id" value={a.user_id} />
                    </ActionForm>
                  ) : lastOwner ? (
                    <Tooltip content="climbOS needs at least one platform owner."><span className="text-xs text-fg-3">Last owner</span></Tooltip>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Card>
        {owner ? (
          <Card className="p-4">
            <p className="mb-1 text-[13px] font-medium">Add an admin</p>
            <p className="mb-3 text-xs text-fg-3">They need to have signed in to climbOS once. Adding someone who&apos;s already an admin changes their role.</p>
            <ActionForm action={addAdmin} submit="Add admin" pending="Adding…">
              <Field label="Email">
                <input name="email" type="email" required placeholder="sam@climbos.app" className={inputClass} />
              </Field>
              <Field label="Role">
                <Select
                  name="role"
                  defaultValue="support"
                  options={[
                    { value: "support", label: "Support: users and workspaces" },
                    { value: "owner", label: "Owner: everything" },
                  ]}
                />
              </Field>
            </ActionForm>
          </Card>
        ) : (
          <Card className="p-4">
            <p className="text-[13px] text-fg-2">Only platform owners can add or remove admins.</p>
          </Card>
        )}
      </div>
    </>
  );
}
