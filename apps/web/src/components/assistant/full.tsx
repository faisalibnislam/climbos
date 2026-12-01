"use client";

// The assistant at full size: Ask climbOS's page (owner decision 2026-12-01:
// Ask climbOS merges into the assistant; the page opens it full size and keeps
// its earlier questions and answers below).
import AssistantPanel from "./panel";

export function AssistantFull({ slug }: { slug: string }) {
  return <AssistantPanel slug={slug} mode="full" />;
}
