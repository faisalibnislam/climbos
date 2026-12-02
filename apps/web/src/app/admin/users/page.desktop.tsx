// /admin/users in the Mac app: the web console's list of everyone who signed in (a climbos.app page) isn't in
// the Mac Admin (docs/ux-audit.md, decision 5). The team's people are in Team (Settings › Team); old links go there.
import { redirect } from "next/navigation";

export const metadata = { title: "Team" };

export default function UsersToTeam(): never {
  redirect("/admin/admins");
}
