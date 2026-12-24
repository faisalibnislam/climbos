// What two or more tests that belong together are called.
export const togetherName = (relation: string | null | undefined): string | null => (relation === "adToPage" ? "Ad to page" : relation === "campaign" ? "Whole campaign" : null);
