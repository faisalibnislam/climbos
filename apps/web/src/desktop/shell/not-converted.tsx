// A page the desktop bundle doesn't have yet. In a hybrid build the local
// server hands it to the Next.js server, so the window loads it from there;
// otherwise (or when that load landed here again) it says so.
import { useEffect, useState } from "react";
import { ButtonLink } from "@/components/ui";

const FIRST = typeof window === "undefined" ? "" : window.location.pathname + window.location.search;

export function NotConverted() {
  // The address this note was opened for (not the live one: a navigation away re-renders it once before it goes).
  const [href] = useState(() => window.location.pathname + window.location.search);
  const here = href === FIRST;
  useEffect(() => {
    if (!here) window.location.assign(href);
  }, [here, href]);
  useEffect(() => {
    if (here) console.warn("[climbOS] not in the desktop bundle:", href);
  }, [here, href]);
  if (!here) return null;
  const slug = /^\/app\/([^/]+)/.exec(href)?.[1];
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-20 text-center">
      <h1 className="text-title">This page hasn&apos;t moved to the desktop app yet</h1>
      <p className="max-w-md text-body text-fg-2">
        It still runs in the web version of climbOS. This build only has the pages that have moved ({href}).
      </p>
      {slug ? <ButtonLink href={`/app/${slug}`}>Back to overview</ButtonLink> : null}
    </div>
  );
}
