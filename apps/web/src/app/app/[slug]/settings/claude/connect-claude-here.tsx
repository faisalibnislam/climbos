"use client";

import { useParams } from "next/navigation";
import { ConnectClaudeSettings } from "@/components/local/connect-claude";

/** The workspace from the address, for the panel. */
export function ConnectClaudeHere() {
  const { slug } = useParams<{ slug: string }>();
  return <ConnectClaudeSettings slug={slug} />;
}
