"use client";
import { Button, Field, IconButton } from "@/ui/kit";

/** Extra competitor addresses under the first one, up to two. */
export function MoreCompetitors({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="flex flex-col gap-2">
      {value.map((m, n) => <div key={n} className="flex items-center gap-2"><Field label={`Competitor ${n + 2}`} inputMode="url" placeholder={`competitor${n + 2}.com`} height="h-11" className="text-[15px]" value={m} onChange={(x) => onChange(value.map((y, k) => (k === n ? x : y)))} autoCapitalize="none" spellCheck={false} /><IconButton name="xmark" title={`Remove competitor ${n + 2}`} onClick={() => onChange(value.filter((_, k) => k !== n))} /></div>)}
      {value.length < 2 && <Button kind="ghost" size="small" icon="plus" className="-ml-2.5 self-start" onClick={() => onChange([...value, ""])}>Add another competitor</Button>}
    </div>
  );
}
