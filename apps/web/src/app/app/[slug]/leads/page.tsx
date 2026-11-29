import type { Metadata } from "next";
import { FindForm } from "./find-form";

export const metadata: Metadata = { title: "Find leads" };
export const maxDuration = 60;

export default async function FindLeads({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <div className="flex flex-col gap-4 p-6">
      <FindForm params={params} />
    </div>
  );
}
