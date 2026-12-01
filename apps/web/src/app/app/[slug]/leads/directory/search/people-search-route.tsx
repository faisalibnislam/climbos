"use client";

// Wires the people search to the page URL: the filters are the query string,
// and changes go through history.pushState (Next keeps useSearchParams in
// step), so the server page isn't fetched again on every filter change.

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { createDirectoryClient, type DirectoryClient } from "@/lib/directory-search";
import { createSmartClient } from "@/lib/smart-search";
import { createClient } from "@/lib/supabase/client";
import { PeopleSearch, type PeopleSearchProps } from "./people-search";

export function PeopleSearchRoute({ client, defaultQuery = "", ...props }: Omit<PeopleSearchProps, "client" | "query" | "onQueryChange"> & { client?: DirectoryClient; defaultQuery?: string }) {
  const sp = useSearchParams();
  const query = sp.toString();
  const live = useMemo(() => client ?? createDirectoryClient(createClient()), [client]);
  const smart = useMemo(() => createSmartClient(createClient()), []);
  const onQueryChange = useCallback((q: string) => {
    window.history.pushState(null, "", q ? `?${q}` : window.location.pathname);
  }, []);
  // The business profile's buyers are the starting filters, once per visit (cleared filters stay clear).
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!query && defaultQuery) window.history.replaceState(null, "", `?${defaultQuery}`);
  }, [query, defaultQuery]);
  return <PeopleSearch {...props} client={live} smart={smart} query={query} onQueryChange={onQueryChange} />;
}
