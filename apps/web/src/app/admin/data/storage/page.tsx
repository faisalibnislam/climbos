import type { Metadata } from "next";
import { StoragePanel } from "./storage-panel";

export const metadata: Metadata = { title: "Storage · Data" };

export default function DataStoragePage() {
  return <StoragePanel />;
}
