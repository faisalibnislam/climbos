// Team roles shared by the Team page (a server component) and its client
// controls. Kept out of the "use client" module: a constant exported from a
// client module is a client reference on the server, not the value.

export type TeamRole = "owner" | "admin" | "member";

export const ROLE_LABEL: Record<TeamRole, string> = { owner: "Owner", admin: "Admin", member: "Member" };
