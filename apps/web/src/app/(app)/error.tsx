"use client";
import { useEffect } from "react";
import { Button, Empty } from "@/ui/kit";
export default function Failed({ error, reset }: { error: Error; reset: () => void }) {
  // React hands the error to this page, so the browser's own error reports never see it.
  useEffect(() => { if (process.env.NEXT_PUBLIC_SENTRY_DSN?.trim()) void import("@sentry/nextjs").then((Sentry) => Sentry.captureException(error)).catch(() => {}); }, [error]);
  return <Empty fill icon="circle-exclamation" title="climbOS can’t be reached" text="Your tests are safe. Check your connection, then try again."><Button kind="primary" onClick={() => { reset(); location.reload(); }}>Try again</Button></Empty>;
}
