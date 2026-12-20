"use client";
import { Button, Empty } from "@/ui/kit";
export default function Failed({ reset }: { error: Error; reset: () => void }) {
  return <Empty fill icon="circle-exclamation" title="climbOS can’t be reached" text="Your tests are safe. Check your connection, then try again."><Button kind="primary" onClick={() => { reset(); location.reload(); }}>Try again</Button></Empty>;
}
