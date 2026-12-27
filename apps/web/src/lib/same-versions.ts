// Which versions of a comparison are the same, said alike in the form and by the server.

/** From what each version shows, in their order. Null when no two are the same. */
export function sameVersions(shown: readonly string[]): string | null {
  const twice = shown.find((s, n) => shown.indexOf(s) !== n);
  if (twice === undefined) return null;
  const same = shown.flatMap((s, n) => (s === twice ? ["ABC"[n]!] : []));
  return `Versions ${new Intl.ListFormat("en-GB").format(same)} are the same. Change ${same.length > 2 ? "two" : "one"} of them.`;
}
