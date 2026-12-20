import "@fontsource-variable/inter";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import "../globals.css";

export const metadata: Metadata = { title: { default: "climbOS", template: "%s · climbOS" }, robots: { index: false } };

export default async function Layout({ children }: { children: React.ReactNode }) {
  const theme = (await cookies()).get("theme")?.value;
  return <html suppressHydrationWarning lang="en" data-theme={theme === "light" || theme === "dark" ? theme : undefined}><body className="h-dvh overflow-hidden">{children}</body></html>;
}
