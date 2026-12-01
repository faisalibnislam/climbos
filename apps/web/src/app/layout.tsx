import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { UIProvider } from "@/components/ui/provider";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });
// Monospace is only used for small bits of code and numbers inside the app, so it
// isn't preloaded on every page (the public site and landing pages don't use it).
const mono = JetBrains_Mono({ variable: "--font-mono-face", subsets: ["latin"], weight: ["400", "500"], preload: false });

export const metadata: Metadata = {
  title: { default: "climbOS", template: "%s · climbOS" },
  description:
    "climbOS finds what is holding your business back, plans the work, and measures every result. You approve anything that goes live.",
};

// Runs before the first paint: the theme someone chose (light or dark; no
// cookie means follow the system) and whether their sidebar is collapsed, both
// from cookies the app keeps in step with their settings. Without it a dark
// theme or a collapsed sidebar would flash the default first.
// climbOS for Mac draws no title bar: the window buttons float over the sidebar (apps/mac/src-tauri/tauri.macos.conf.json).
const MAC_APP = process.env.NEXT_PUBLIC_CLIMBOS_LOCAL === "1" ? `if(/Macintosh/.test(navigator.userAgent))r.dataset.titlebar="overlay";` : "";
const BEFORE_PAINT = `try{var c=document.cookie,r=document.documentElement,t=/(?:^|; )climbos-theme=(light|dark)/.exec(c);if(t)r.dataset.theme=t[1];if(/(?:^|; )climbos-sidebar=c/.test(c))r.dataset.sidebar="c";${MAC_APP}}catch(e){}`;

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
