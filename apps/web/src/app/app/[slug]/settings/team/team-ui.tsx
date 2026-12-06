"use client";

import { startTransition, useState } from "react";
import { addTeamMember, cancelTeamInvite, removeTeamMember, setTeamRole, transferOwnership } from "@/app/team-actions";
import type { FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Card, DropdownMenu, ErrorText, Field, MenuItem, MenuSeparator, buttonClass, inputClass, toast, useConfirm } from "@/components/ui";
import { Segmented } from "@/components/ui/segmented";
import { MoreGlyph } from "../../leads/toolbar";
import type { TeamRole } from "./roles";

// Handing ownership over needs the auth service in the Mac app, which doesn't do it yet (team-actions.desktop.ts,
// G38), so the Mac app doesn't offer it.
const CAN_HAND_OVER = process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP !== "1";

/** Adds someone by email (Owners and Admins). */
export function AddPersonForm() {
  const { state, form } = useActionForm<FormState>(addTeamMember);
  const [role, setRole] = useState<"member" | "admin">("member");
  return (
    <Card className="flex h-fit flex-col gap-4 p-4">
      <div>
        <h2 className="text-section-title">Add someone</h2>
        <p className="text-meta text-fg-2">They get this role when they sign in to climbOS with this email.</p>
      </div>
      <form {...form} noValidate className="flex flex-col gap-3">
        <Field label="Email">
          <input name="email" type="email" autoComplete="off" placeholder="sam@example.com" className={inputClass} />
        </Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-ui font-medium">Role</span>
          <Segmented
            name="role"
            aria-label="Role"
            value={role}
            onValueChange={(v) => setRole(v as "member" | "admin")}
            options={[
              { value: "member", label: "Member" },
              { value: "admin", label: "Admin" },
            ]}
          />
          <span className="text-meta text-fg-2">{role === "admin" ? "Can approve, manage people and use Admin." : "Can do the work and ask for approval."}</span>
        </div>
        <ErrorText>{state?.error}</ErrorText>
        {state?.ok ? <p role="status" className="text-meta text-sage">{state.ok}</p> : null}
        <SubmitButton>Add to team</SubmitButton>
      </form>
    </Card>
  );
}

type Row = { userId: string | null; email: string; name: string; role: TeamRole };

async function run(action: (s: FormState, fd: FormData) => Promise<FormState>, fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  const r = await action(undefined, fd);
  toast(r?.error ?? r?.ok ?? "Done", { tone: r?.error ? "error" : "success" });
}

/**
 * The "⋯" menu on one person: change Admin/Member and remove (Owners and
 * Admins, never on the Owner's row), hand over ownership (the Owner only),
 * cancel an email that hasn't signed in yet.
 */
export function TeamRowMenu({ row, me, myRole }: { row: Row; me: string; myRole: TeamRole }) {
  const ask = useConfirm();
  const isMe = row.userId === me;
  const go = (action: (s: FormState, fd: FormData) => Promise<FormState>, fields: Record<string, string>) =>
    startTransition(() => run(action, fields));

  if (!row.userId) {
    const cancel = async () => {
      const ok = await ask({ title: `Cancel ${row.email}?`, body: "They won't join the team when they sign in.", confirmLabel: "Cancel it", destructive: true });
      if (ok) go(cancelTeamInvite, { email: row.email });
    };
    return (
      <DropdownMenu align="end" trigger={<button type="button" aria-label={`Actions for ${row.email}`} className={buttonClass("ghost", "md", "w-8 px-0")}><MoreGlyph /></button>}>
        <MenuItem tone="danger" onClick={() => void cancel()}>Cancel</MenuItem>
      </DropdownMenu>
    );
  }
  if (row.role === "owner") return null;
  const user = row.userId;
  const handOver = async () => {
    const ok = await ask({
      title: `Make ${row.name} the Owner?`,
      body: "They get everything, including handing ownership on. You become an Admin, and only the new Owner can undo this.",
      confirmLabel: "Hand over ownership",
      destructive: true,
    });
    if (ok) go(transferOwnership, { user });
  };
  const remove = async () => {
    const ok = await ask({
      title: isMe ? "Leave the team?" : `Remove ${row.name} from the team?`,
      body: isMe ? "You lose access to every workspace." : "They lose access to every workspace. Their work stays.",
      confirmLabel: isMe ? "Leave" : "Remove",
      destructive: true,
    });
    if (ok) go(removeTeamMember, { user });
  };
  return (
    <DropdownMenu align="end" trigger={<button type="button" aria-label={`Actions for ${row.name}`} className={buttonClass("ghost", "md", "w-8 px-0")}><MoreGlyph /></button>}>
      {row.role === "member" ? (
        <MenuItem onClick={() => go(setTeamRole, { user, role: "admin" })}>Make Admin</MenuItem>
      ) : (
        <MenuItem onClick={() => go(setTeamRole, { user, role: "member" })}>Make Member</MenuItem>
      )}
      {myRole === "owner" && CAN_HAND_OVER ? <MenuItem onClick={() => void handOver()}>Make Owner…</MenuItem> : null}
      <MenuSeparator />
      <MenuItem tone="danger" onClick={() => void remove()}>
        {isMe ? "Leave the team" : "Remove from team"}
      </MenuItem>
    </DropdownMenu>
  );
}
