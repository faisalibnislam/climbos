// climbOS's small menu for a right-clicked link (./app-feel.ts opens it): "Open" for a link inside the app,
// "Open in browser" for a web page elsewhere (the shell's opener, never inside the climbOS window), "Copy link";
// an email address or phone number gets "Copy email" / "Copy phone" instead.

import { useState } from "react";
import { ContextOnlyMenu, CopyMenuItem, MenuItem, toast } from "@/components/ui";
import { IconArrowUpRightFromSquare } from "@/components/icons";
import { openInBrowser as open, webUrl } from "@/lib/open-external";
import { isExternalLink } from "./app-feel";

type Target = { href: string; element?: HTMLAnchorElement };

/** Opens a web page in the person's browser (the shared helper the ↗ buttons use, lib/open-external.ts). */
async function openInBrowser(url: string): Promise<void> {
  if (!(await open(url))) toast("We couldn't open your browser", { description: "Copy the link and open it yourself.", tone: "error" });
}

export function LinkMenu() {
  const [target, setTarget] = useState<Target | null>(null);
  const href = target?.href ?? "";
  let scheme = "";
  try {
    scheme = href ? new URL(href).protocol : "";
  } catch {
    scheme = "";
  }
  const external = href ? isExternalLink(href) : false;
  const plain = (prefix: string) => decodeURIComponent(href.slice(prefix.length).split("?")[0] ?? "");
  return (
    <ContextOnlyMenu kind="link" label="Link actions" onOpenAt={(data) => setTarget((data as Target | undefined) ?? null)}>
      {scheme === "mailto:" ? (
        <CopyMenuItem label="email" value={plain("mailto:")} />
      ) : scheme === "tel:" ? (
        <CopyMenuItem label="phone" value={plain("tel:")} />
      ) : (
        <>
          {external && webUrl(href) ? (
            <MenuItem icon={<IconArrowUpRightFromSquare />} onClick={() => void openInBrowser(href)}>
              Open in browser
            </MenuItem>
          ) : external ? null : (
            // The link's own click: next/link or the root layout's handler navigates in the window.
            <MenuItem onClick={() => target?.element?.click()}>Open</MenuItem>
          )}
          <CopyMenuItem label="link" value={href} />
        </>
      )}
    </ContextOnlyMenu>
  );
}
