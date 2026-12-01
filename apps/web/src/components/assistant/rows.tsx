"use client";

// For server-rendered list pages: tells the assistant which rows are on screen
// (useAssistantSelection), so "these" means them. Renders nothing.
import type { RecordType } from "@/lib/assistant/page-context";
import { useAssistantSelection } from "@/lib/assistant/use-selection";

export function AssistantRows({ type, visible, selected }: { type: RecordType; visible: readonly string[]; selected?: readonly string[] }) {
  useAssistantSelection(type, visible, selected);
  return null;
}
