import type { Metadata } from "next";
import { Suspense } from "react";
import { DataTable, Field, PageHeader, PageSkeleton, Pill, Section, Select, Tooltip, inputClass, type Column } from "@/components/ui";
import { currentUser } from "@/lib/supabase/server";
import { listAdmins, type PlatformAdmin } from "@/lib/admin";
import { addAdmin, removeAdmin } from "@/app/admin-actions";
import { ActionForm } from "../action-form";
import { cap, day, num } from "../format";
import { isOwner } from "../gate";
import { Avatar, Primary } from "../shell";

export const metadata: Metadata = { title: "Admins" };

export default function AdminAdmins() {
  return (
    <>
      <PageHeader title="Admins" description="Owners can do everything. Support handles users and workspaces only." />
      <Suspense fallback={<PageSkeleton tiles={0} rows={3} />}>
        <AdminsContent />
      </Suspense>
    </>
  );
}

async function AdminsContent() {
  // A failure throws to admin/error.tsx.
  const [admins, owner, me] = await Promise.all([listAdmins(), isOwner(), currentUser()]);
  const owners = admins.filter((a) => a.role === "owner").length;

  const columns: Column<PlatformAdmin>[] = [
    {
      key: "who",
      header: "Admin",
      cell: (a) => (
        <Primary lead={<Avatar name={a.full_name ?? a.email ?? "?"} />} sub={a.full_name ? a.email : undefined}>
          {a.full_name ?? a.email}
          {a.user_id === me?.id ? <span className="font-normal text-fg-2"> (you)</span> : null}
        </Primary>
      ),
    },
    { key: "role", header: "Role", cell: (a) => <Pill tone={a.role === "owner" ? "good" : "info"}>{cap(a.role)}</Pill> },
    { key: "added", header: "Added", priority: 2, cell: (a) => `${day(a.created_at)}${a.added_by_email && a.added_by_email !== a.email ? `, by ${a.added_by_email}` : ""}` },
  ];

  return (
    <div className="grid items-start gap-section p-gutter lg:grid-cols-[minmax(0,1fr)_320px]">
      <DataTable
        dense
        caption="Admins"
        columns={columns}
        rows={admins}
        rowKey={(a) => a.user_id}
        count={`${num(admins.length)} ${admins.length === 1 ? "admin" : "admins"}`}
        actions={(a) => {
          const lastOwner = a.role === "owner" && owners === 1;
          if (lastOwner) {
            return (
              <Tooltip content="climbOS needs at least one platform owner.">
                <span className="whitespace-nowrap text-meta text-fg-2">Last owner</span>
              </Tooltip>
            );
          }
          if (!owner) return null;
          return (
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
          );
        }}
      />
      {owner ? (
        <Section title="Add an admin" description="They need to have signed in once. An existing admin gets the new role." card>
          <ActionForm action={addAdmin} submit="Add admin" pending="Adding…" variant="secondary">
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
        </Section>
      ) : (
        <p className="text-ui text-fg-2">Only platform owners can add or remove admins.</p>
      )}
    </div>
  );
}
