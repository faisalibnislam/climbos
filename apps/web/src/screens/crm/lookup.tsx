"use client";
import { usePathname, useRouter } from "next/navigation";
import { useMemo, type ReactNode } from "react";
import type { Kind } from "@climbos/crm";
import { call, useData } from "@/lib/call";
import { LookupProvider, type Lookup } from "@/ui/lookup";
import { usePeek } from "@/ui/peek";
import { useApp } from "../app";
import { crmChanged, THINGS } from "./data";

/** Lets every shared part find records and teammates. Mounted once in the shell. */
export function CrmLookup({ children }: { children: ReactNode }) {
  const { team } = useApp(), { data } = useData("teams.get", { team }), { open } = usePeek(), path = usePathname(), router = useRouter(), people = data?.people;
  const value = useMemo<Lookup>(() => ({
    members: people?.map((p) => ({ id: p.id, title: p.name || p.email, avatar: p.name || p.email })),
    search: async (kind, text) => (await call("crm.list", { team, kind, query: { search: text || undefined, limit: 30 } })).items.map((i) => ({ id: i.id, title: i.title, note: kind === "person" ? (i.values.emails as string[] | undefined)?.[0] : undefined })),
    create: async (kind, title) => { const [first, ...rest] = title.split(/\s+/), [made] = await call("crm.create", { team, kind, list: [{ values: kind === "person" ? { firstName: first!, lastName: rest.join(" ") } : kind === "task" || kind === "note" ? { title } : { name: title } }] }); crmChanged(); return made!.id; },
    open: (kind: Kind, id) => { if (path.startsWith("/app/") && !path.startsWith("/app/settings")) open(kind, id); else router.push(`${THINGS[kind].path}/${id}`); },
  }), [people, team, path, open, router]);
  return <LookupProvider value={value}>{children}</LookupProvider>;
}
