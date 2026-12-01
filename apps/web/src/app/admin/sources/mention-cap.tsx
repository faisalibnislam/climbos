"use client";

import { useState } from "react";
import { setMentionCap } from "@/app/admin-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { NumberInput } from "@/components/ui/number-input";

/** One workspace's daily Reddit and LinkedIn search cap, saved as it's typed. */
export function MentionCapInput({ workspaceId, name, initial, disabled }: { workspaceId: string; name: string; initial: number; disabled?: boolean }) {
  const [value, setValue] = useState(initial);
  const auto = useAutosave<number>({
    initial,
    save: (v) => setMentionCap(workspaceId, v),
    validate: (v) => (Number.isInteger(v) && v >= 0 && v <= 500 ? null : "0 to 500"),
  });
  return (
    <span className="flex items-center gap-2">
      <NumberInput
        value={value}
        min={0}
        max={500}
        size="sm"
        disabled={disabled}
        aria-label={`Daily mention searches for ${name}`}
        onValueChange={(v) => {
          const n = typeof v === "number" ? v : Number(v);
          setValue(n);
          auto.change(n);
        }}
      />
      <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
    </span>
  );
}
