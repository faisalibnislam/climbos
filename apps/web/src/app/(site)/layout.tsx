import "@fontsource-variable/inter";
import type { Metadata } from "next";
import localFont from "next/font/local";
import { Footer, Header } from "@/site/chrome";
import "../globals.css";

const reckless = localFont({
  variable: "--font-reckless", display: "swap",
  src: [{ path: "../fonts/reckless/RecklessNeue-Regular.woff2", weight: "400" }, { path: "../fonts/reckless/RecklessNeue-RegularItalic.woff2", weight: "400", style: "italic" }, { path: "../fonts/reckless/RecklessNeue-Medium.woff2", weight: "500" }],
});
const description = "climbOS sends simulated visitors to your website in a real browser and gives you a graded report of what confused them, what stopped them and what to fix first.";
export const metadata: Metadata = {
  metadataBase: new URL(process.env.SITE_URL ?? "https://climbos.app"), title: { default: "climbOS: see why people leave your website", template: "%s · climbOS" }, description,
  openGraph: { type: "website", siteName: "climbOS", title: "See why people leave your website", description, images: [{ url: "/site/og.png", width: 1200, height: 630, alt: "climbOS: see why people leave your website" }] }, twitter: { card: "summary_large_image" },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html suppressHydrationWarning lang="en" data-theme="light" className={`${reckless.variable} scroll-smooth`}>
      <body className="flex min-h-dvh flex-col bg-surface!">
        <a href="#main" className="sr-only z-50 rounded-control bg-lime px-3 py-2 text-ui font-medium text-lime-ink focus:not-sr-only focus:fixed focus:left-3 focus:top-3">Skip to the page</a>
        <Header /><main id="main" className="flex-1">{children}</main><Footer />
      </body>
    </html>
  );
}
