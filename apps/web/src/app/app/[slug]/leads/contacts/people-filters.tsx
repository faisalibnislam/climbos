"use client";

// Leads › People's Time in role and Distance filters: two buttons beside the
// search, each opening the same pickers as Find, kept in the address (tir,
// near) like the smart-search chips.

import { Popover } from "@base-ui/react/popover";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { nearFromParam, nearToParam, timeInRoleFromParam, timeInRoleToParam, type TimeInRolePreset } from "@climbos/leads/directory-fields";
import { buttonClass } from "@/components/ui";
import { layerClass, triggerCollision, popupClass } from "@/components/ui/styles";
import { IconChevronDown } from "@/components/icons";
import { DistancePicker, TimeInRolePicker } from "@/components/leads/role-time-filters";

export function PeopleFilters({ counts }: { counts: Partial<Record<TimeInRolePreset, number>> | null }) {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const set = (key: "tir" | "near", value: string | null) => {
    const next = new URLSearchParams(sp.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete("after");
    router.push(`${path}${next.size ? `?${next}` : ""}`);
  };
  const tir = timeInRoleFromParam(sp.get("tir"));
  const near = nearFromParam(sp.get("near"));
  const box = (label: string, active: boolean, body: React.ReactNode) => (
    <Popover.Root>
      <Popover.Trigger className={`${buttonClass(active ? "secondary" : "ghost", "sm")} gap-1`}>
        {label}
        <IconChevronDown aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className={layerClass} collisionAvoidance={triggerCollision} side="bottom" align="start" sideOffset={6} collisionPadding={12}>
          <Popover.Popup className={`${popupClass} flex max-h-[var(--available-height)] w-[min(320px,calc(100vw-24px))] flex-col gap-2 overflow-y-auto p-3`}>
            <Popover.Title className="text-section-title">{label}</Popover.Title>
            {body}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
  return (
    <div className="flex items-center gap-1">
      {box("Time in role", !!tir, <TimeInRolePicker value={tir ?? undefined} counts={counts ?? undefined} onChange={(v) => set("tir", v ? timeInRoleToParam(v) : null)} />)}
      {box("Distance", !!near, <DistancePicker value={near ?? undefined} onChange={(v) => set("near", v ? nearToParam(v) : null)} />)}
    </div>
  );
}
