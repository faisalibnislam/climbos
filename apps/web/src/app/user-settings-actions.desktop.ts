// Desktop twin of user-settings-actions.ts (docs/stage4-conversion.md, "Actions").
// Personal settings save one field through the person's own client (row-level security), and the theme
// cookie goes to document.cookie: the originals run as they are. Signing out everywhere signs this Mac
// out too, through the engine, so the window goes back to its sign-in screen.
import { signOutOfDesktop } from "@/desktop/data/engine";
import { createClient } from "@/lib/supabase/server";

export const DESKTOP_AS_IS = ["saveMyName", "setMyAvatar", "removeMyAvatar", "restoreGooglePhoto", "saveMyTheme", "saveMyTimeZone", "saveMyBookingLink", "setNotificationPref", "setMyAlertPrefs", "setMyAlertType"] as const;

/** Signs this person out on every device, this Mac included. */
export async function signOutEverywhere(): Promise<void> {
  const supabase = await createClient();
  await signOutOfDesktop(() => supabase.auth.signOut({ scope: "global" }));
}
