"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { hrefForOldAnchor } from "./tabs";

/** A link to the old one-page Directory (/admin/directory#duplicates) opens the tab that holds that part now. */
export function OldAnchorRedirect({ local }: { local: boolean }) {
  const router = useRouter();
  useEffect(() => {
    const go = () => {
      const href = window.location.hash ? hrefForOldAnchor(window.location.hash, local) : null;
      if (href) router.replace(href);
    };
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, [local, router]);
  return null;
}
