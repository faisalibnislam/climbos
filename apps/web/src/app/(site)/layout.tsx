import "@fontsource-variable/inter";
import type { Metadata } from "next";
import localFont from "next/font/local";
import { Footer, Header } from "@/site/chrome";
import { arrived } from "@/site/coming";
import { openings } from "@/site/state";
import "../globals.css";
import "@/site/mock/mock.css";
import "@/site/home/home.css";

const reckless = localFont({
  variable: "--font-reckless", display: "swap", adjustFontFallback: "Times New Roman",
  src: [{ path: "../fonts/reckless/RecklessNeue-Regular.woff2", weight: "400" }, { path: "../fonts/reckless/RecklessNeue-RegularItalic.woff2", weight: "400", style: "italic" }, { path: "../fonts/reckless/RecklessNeue-Medium.woff2", weight: "500" }],
});
export const metadata: Metadata = { metadataBase: new URL(process.env.SITE_URL ?? "https://climbos.app"), title: { default: "climbOS", template: "%s · climbOS" } };
/** The buttons follow the sign-up switch in Admin, which can change at any time. */
export const revalidate = 300;
export default async function Layout({ children }: { children: React.ReactNode }) {
  const { signUp, api } = await openings();
  return (
    <html suppressHydrationWarning lang="en" data-theme="light" className={`${reckless.variable}`}>
      <body className="flex min-h-dvh flex-col bg-surface!">
        <a href="#main" className="sr-only z-50 rounded-control bg-lime px-5 py-3 text-[15px] font-medium text-lime-ink focus:not-sr-only focus:fixed focus:left-3 focus:top-3">Skip to the page</a>
        <Header open={signUp} api={api} arrived={arrived()} /><main id="main" className="grain-soft flex-1">{children}</main><Footer api={api} arrived={arrived()} />
      </body>
    </html>
  );
}
