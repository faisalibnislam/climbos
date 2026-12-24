"use client";
import { useEffect } from "react";
import { tell } from "@/lib/browser-errors";
import { Button, Empty } from "@/ui/kit";
export default function Failed({ error, reset }: { error: Error; reset: () => void }) {
  // React hands the error to this page, so the browser's own error reports never see it.
  useEffect(() => tell(error), [error]);
  return <Empty fill icon="circle-exclamation" title="climbOS can’t be reached" text="Your tests are safe. Check your connection, then try again."><Button kind="primary" onClick={() => { reset(); location.reload(); }}>Try again</Button></Empty>;
}
