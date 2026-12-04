"use client";

// Wires the people search to the page URL: the filters are the query string,
// and changes go through history.pushState (Next keeps useSearchParams in
// step), so the server page isn't fetched again on every filter change.

import { useSearchParams } from "next/navigation";
import { useCallback, useMemo } from "react";
import { createDirectoryClient, type DirectoryClient } from "@/lib/directory-search";
import { createSmartClient } from "@/lib/smart-search";
import { createDirectoryAiClient } from "@/lib/directory-ai";
import { createClient } from "@/lib/supabase/client";
import { PeopleSearch, type PeopleSearchProps } from "./people-search";

export function PeopleSearchRoute({ client, ...props }: Omit<PeopleSearchProps, "client" | "query" | "onQueryChange" | "ai"> & { client?: DirectoryClient }) {
  const sp = useSearchParams();
  const query = sp.toString();
  const live = useMemo(() => client ?? createDirectoryClient(createClient()), [client]);
  const smart = useMemo(() => createSmartClient(createClient()), []);
  const ai = useMemo(() => createDirectoryAiClient(createClient()), []);
  const onQueryChange = useCallback((q: string) => {
    window.history.pushState(null, "", q ? `?${q}` : window.location.pathname);
  }, []);
  return <PeopleSearch {...props} client={live} smart={smart} ai={ai} query={query} onQueryChange={onQueryChange} />;
}
