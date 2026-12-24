// One cell of a spreadsheet file. Words that begin like a formula get a mark in front, or the program that opens the file would run them: a name or a finding can come from anyone.
export const cell = (v: string | number): string => {
  const t = typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v);
  return /[",\n\r]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t;
};
