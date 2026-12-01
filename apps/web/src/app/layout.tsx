import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { UIProvider } from "@/components/ui/provider";
import { beforePaintScript } from "@/lib/before-paint";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });
// Monospace is only used for small bits of code and numbers inside the app, so it
// isn't preloaded on every page (the public site and landing pages don't use it).
const mono = JetBrains_Mono({ variable: "--font-mono-face", subsets: ["latin"], weight: ["400", "500"], preload: false });

export const metadata: Metadata = {
  title: { default: "climbOS", template: "%s · climbOS" },
  description:
    "climbOS finds what is holding your business back, plans the work, and measures every result. You approve anything that goes live.",
};

// The theme, the collapsed sidebar and (in the Mac app) the floating window buttons, before the first paint.
const BEFORE_PAINT = beforePaintScript(process.env.NEXT_PUBLIC_CLIMBOS_LOCAL === "1");

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The script above changes <html> attributes before React hydrates.
    <html lang="en" className={`${inter.variable} ${mono.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: BEFORE_PAINT }} />
      </head>
      <body className="min-h-full flex flex-col">
        <UIProvider>{children}</UIProvider>
      </body>
    </html>
  );
}
