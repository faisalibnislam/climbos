// Small outline glyphs used inside the controls (16px grid, 1.5px stroke, like components/icons.tsx).
import type { SVGProps } from "react";

function G({ children, ...p }: SVGProps<SVGSVGElement>) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
      {children}
    </svg>
  );
}

export const ChevronDown = (p: SVGProps<SVGSVGElement>) => <G {...p}><path d="m4.5 6.25 3.5 3.5 3.5-3.5" /></G>;
export const ChevronUpDown = (p: SVGProps<SVGSVGElement>) => <G {...p}><path d="m5 6 3-3 3 3M5 10l3 3 3-3" /></G>;
export const ChevronLeft = (p: SVGProps<SVGSVGElement>) => <G {...p}><path d="M9.75 4.5 6.25 8l3.5 3.5" /></G>;
export const ChevronRight = (p: SVGProps<SVGSVGElement>) => <G {...p}><path d="M6.25 4.5 9.75 8l-3.5 3.5" /></G>;
export const Check = (p: SVGProps<SVGSVGElement>) => <G {...p}><path d="m3.5 8.5 3 3 6-7" /></G>;
export const Minus = (p: SVGProps<SVGSVGElement>) => <G {...p}><path d="M4 8h8" /></G>;
export const Plus = (p: SVGProps<SVGSVGElement>) => <G {...p}><path d="M8 4v8M4 8h8" /></G>;
export const Close = (p: SVGProps<SVGSVGElement>) => <G {...p}><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></G>;
export const Calendar = (p: SVGProps<SVGSVGElement>) => <G {...p}><rect x="2.5" y="3.5" width="11" height="10" rx="1.5" /><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" /></G>;
export const Clock = (p: SVGProps<SVGSVGElement>) => <G {...p}><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3l2 1.5" /></G>;
export const Upload = (p: SVGProps<SVGSVGElement>) => <G {...p}><path d="M8 10.5V3M5 6l3-3 3 3M3 10.5v2a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-2" /></G>;
export const FileGlyph = (p: SVGProps<SVGSVGElement>) => <G {...p}><path d="M9 2.5H4.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V6z" /><path d="M9 2.5V6h3.5" /></G>;
export const Search = (p: SVGProps<SVGSVGElement>) => <G {...p}><circle cx="7" cy="7" r="4.25" /><path d="m10.25 10.25 3.25 3.25" /></G>;
export const Alert = (p: SVGProps<SVGSVGElement>) => <G {...p}><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3.25M8 10.75v.01" /></G>;
