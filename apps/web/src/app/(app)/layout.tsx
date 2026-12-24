import "@fontsource-variable/inter";
import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import localFont from "next/font/local";
import { isMacApp } from "@/server/session";
import "../globals.css";

/** For the words on the hill and for what people said. Everything else, numbers in tables included, is Inter. */
const reckless = localFont({ src: "../fonts/reckless/RecklessNeue-Regular.woff2", weight: "400", variable: "--font-reckless", display: "swap", adjustFontFallback: "Times New Roman" });

export const metadata: Metadata = { title: { default: "climbOS", template: "%s · climbOS" }, robots: { index: false } };

/** In the Mac app: no web right-click menu (Reload, Back, Inspect) except where text can be copied or typed, and no drag-out of links and pictures. */
const MAC = `addEventListener("contextmenu",function(e){var t=e.target;if(!(t instanceof Element)||!t.closest("input,textarea,[contenteditable],[data-selectable],pre,code")||!String(getSelection()||"").trim()&&!t.closest("input,textarea,[contenteditable]"))e.preventDefault()},true);addEventListener("dragstart",function(e){var t=e.target;if(t instanceof Element&&!t.closest("[draggable=true]"))e.preventDefault()},true);`;

export default async function Layout({ children }: { children: React.ReactNode }) {
  const theme = (await cookies()).get("theme")?.value;
  const asked = await headers(), mac = isMacApp(asked);
  return <html suppressHydrationWarning lang="en" data-app="" className={reckless.variable} data-mac={mac ? "" : undefined} data-theme={theme === "light" || theme === "dark" ? theme : undefined}><body className="h-dvh overflow-hidden">{mac && <script nonce={asked.get("x-nonce") ?? undefined} dangerouslySetInnerHTML={{ __html: MAC }} />}{children}</body></html>;
}
