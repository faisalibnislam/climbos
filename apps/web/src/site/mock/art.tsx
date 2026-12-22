// Icons of the made-up apps.
/** An app's icon: a colour and a simple shape. */
export const AppIcon = ({ bg, d, fg = "#fffaf0" }: { bg: string; d: string; fg?: string }) => <svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" fill={bg} /><path d={d} fill="none" stroke={fg} strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
