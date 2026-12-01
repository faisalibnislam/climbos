// The footer links of an intelligence list page.
import Link from "next/link";
import { buttonClass } from "@/components/ui";
import type { pageLinks } from "./list-params";

export function PageNav({ links }: { links: ReturnType<typeof pageLinks> }) {
  if (!links) return null;
  return (
    <>
      <span className="tnum text-meta text-fg-2">{links.label}</span>
      {links.first ? (
        <Link href={links.first} className={buttonClass("secondary", "sm")}>
          First page
        </Link>
      ) : null}
      {links.prev ? (
        <Link href={links.prev} className={buttonClass("secondary", "sm")}>
          Previous
        </Link>
      ) : null}
      {links.next ? (
        <Link href={links.next} className={buttonClass("secondary", "sm")}>
          Next page
        </Link>
      ) : null}
    </>
  );
}
