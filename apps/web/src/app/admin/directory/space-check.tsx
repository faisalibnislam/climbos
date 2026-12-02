import { IconAlert } from "@/components/icons";

// The import dialog's check step (Mac app only): the engine's up-front space check for the file
// (apps/mac/src/engine/directory/import-space.ts): what the import needs on each disk, a warning when that looks
// short (the import can still start), and the note that a very large file's original rows aren't kept.

export type ImportSpaceCheck = {
  bytes: number;
  rows: number;
  huge: boolean;
  final_bytes: number;
  temp_bytes: number;
  temp_on: "working_space" | "mac";
  working_space: string | null;
  mac_free: number | null;
  temp_free: number | null;
  floor: number;
  short: boolean;
  message: string;
};

export function SpaceCheck({ space }: { space?: ImportSpaceCheck | null }) {
  if (!space) return null;
  return (
    <p
      role={space.short ? "alert" : undefined}
      className={`flex items-start gap-2 rounded-control px-3 py-2 text-ui ${space.short ? "bg-red-soft text-red" : "bg-surface-2 text-fg-2"}`}
    >
      {space.short ? <IconAlert className="mt-0.5 shrink-0" aria-hidden="true" /> : null}
      <span>{space.message}</span>
    </p>
  );
}
