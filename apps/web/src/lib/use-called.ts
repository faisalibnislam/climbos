"use client";
// The name of a project where a page only has its address or key, such as a heading.
import { isNamed } from "@climbos/cloud/named";
import { useContext } from "react";
import { AppContext } from "@/screens/app";
import { useData } from "./call";

/** Gives a website's address back as it is, and any other project's name. */
export function useCalled(): (host: string) => string {
  const app = useContext(AppContext), { data } = useData("projects.names", app ? { team: app.team } : null);
  return (host) => (isNamed(host) ? (data?.names.find((n) => n.host === host)?.name ?? "Project") : host);
}
