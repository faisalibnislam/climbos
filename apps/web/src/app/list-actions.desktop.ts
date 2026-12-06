// Desktop twin of list-actions.ts (docs/stage4-conversion.md, "Actions").
// Each action is one database call the signed-in person makes under their own role: they run as is.
export const DESKTOP_AS_IS = ["removePeopleFromList", "removeMatchingPeopleFromList", "undoPeopleListRemoval", "renameList", "emailList", "setTableColumns"] as const;
