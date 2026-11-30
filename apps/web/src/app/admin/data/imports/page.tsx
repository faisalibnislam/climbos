import type { Metadata } from "next";
import { ImportsPanel } from "./imports-panel";

export const metadata: Metadata = { title: "Imports · Data" };

export default function DataImportsPage() {
  return <ImportsPanel />;
}
