/** Why a file without a single byte can't be used, or null. Asked before anything opens it, as what opens it would take it for a file of the wrong kind. */
export const emptyFile = (f: { name: string; size: number }): string | null => (f.size === 0 ? `${f.name} is empty, so choose another file.` : null);
