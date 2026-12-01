// The assistant's few extra icons, drawn like components/icons.tsx (16px grid, 1.5px stroke).
import type { SVGProps } from "react";

function I({ children, ...p }: SVGProps<SVGSVGElement>) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
      {children}
    </svg>
  );
}

export const GlyphMic = (p: SVGProps<SVGSVGElement>) => <I {...p}><rect x="6" y="2" width="4" height="7.5" rx="2" /><path d="M3.75 7.75a4.25 4.25 0 0 0 8.5 0M8 12v2" /></I>;
export const GlyphSend = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M8 13V3M4 7l4-4 4 4" /></I>;
export const GlyphStop = (p: SVGProps<SVGSVGElement>) => <I {...p}><rect x="4.5" y="4.5" width="7" height="7" rx="1" /></I>;
export const GlyphExpand = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" /></I>;
export const GlyphHistory = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5v2.5H5" /><path d="M8 5v3l2 1.5" /></I>;
export const GlyphUndo = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M5 4.5 2.5 7 5 9.5" /><path d="M2.5 7h7a3.5 3.5 0 0 1 0 7H8" /></I>;
export const GlyphNew = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M9 2.5H3.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V7" /><path d="M12 2l2 2-5.5 5.5H6.5v-2z" /></I>;
