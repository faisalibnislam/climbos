// Intent filters for the Companies list: a tier and a signal kind, as fields
// of the list's own GET filter form.

import { Select } from "@/components/ui";
import { KIND_LABEL, SIGNAL_KINDS } from "@/lib/intent";

export function IntentFilterFields({ intent, signal }: { intent?: string; signal?: string }) {
  return (
    <>
      <Select
        name="intent"
        defaultValue={intent ?? ""}
        aria-label="Intent"
        className="w-36"
        options={[
          { value: "", label: "Any intent" },
          { value: "hot", label: "Hot" },
          { value: "warm", label: "Warm" },
          { value: "cold", label: "Cold" },
          { value: "any", label: "Has signals" },
        ]}
      />
      <Select
        name="signal"
        defaultValue={signal ?? ""}
        aria-label="Signal"
        className="w-44"
        options={[{ value: "", label: "Any signal" }, ...SIGNAL_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }))]}
      />
    </>
  );
}
