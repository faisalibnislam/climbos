import type { SubjectType } from "@climbos/engine";
import type { IconName } from "@/ui/icons";
import { typeLook } from "./type-looks";

/** How a test row in a list looks: its type's icon, and for anything but a website, the type and its own title. */
export function rowLook(t: { subject: string | null; title: string | null }): { icon: IconName; type: string | null; title: string | null } {
  if (!t.subject) return { icon: typeLook("website").icon, type: null, title: null };
  const look = typeLook(t.subject as SubjectType);
  return { icon: look.icon, type: look.title, title: t.title };
}
