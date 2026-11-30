import type { Metadata } from "next";
import { PrivacyPanel } from "./privacy-panel";

export const metadata: Metadata = { title: "Privacy · Data" };

export default function DataPrivacyPage() {
  return <PrivacyPanel />;
}
