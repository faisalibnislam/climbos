// /admin layout in the desktop app: the Next.js layout. Its Connect links (Outreach engine › seed
// mailboxes) run through the engine's one-click sign-in (lib/connect-account.tsx).
import { useEffect, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { installConnectLinks } from "@/lib/connect-account";
import AdminLayout from "./layout";

export default function DesktopAdminLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  useEffect(() => installConnectLinks((next) => (next ? router.push(next) : router.refresh())), [router]);
  return <AdminLayout>{children}</AdminLayout>;
}
