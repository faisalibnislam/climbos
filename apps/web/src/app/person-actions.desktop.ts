// Desktop twin of person-actions.ts (docs/stage4-conversion.md, "Actions").
// Each action is database calls the signed-in person makes under their own role (update_person, notes through
// row-level security, set_person_never_contact, find_people): they run as is. Without this twin the person page's
// Edit, notes and Never contact threw "not converted" in the Mac app.
export const DESKTOP_AS_IS = ["savePersonField", "findCompanies", "personForEdit", "addNote", "editNote", "deleteNote", "setNeverContact", "createPerson"] as const;
