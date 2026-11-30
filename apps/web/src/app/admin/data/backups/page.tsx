import type { Metadata } from "next";
import { BackupsPanel } from "./backups-panel";

export const metadata: Metadata = { title: "Backups · Data" };

export default function DataBackupsPage() {
  return <BackupsPanel />;
}
