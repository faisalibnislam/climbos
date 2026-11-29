// Admin-only outline icons, drawn like src/components/icons.tsx (16px grid, 1.5px stroke).
import type { SVGProps } from "react";

function I({ children, ...p }: SVGProps<SVGSVGElement>) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
      {children}
    </svg>
  );
}

export const IconKey = (p: SVGProps<SVGSVGElement>) => <I {...p}><circle cx="5.5" cy="10.5" r="3" /><path d="m7.6 8.4 5.9-5.9M11 5l1.5 1.5M9.5 6.5 11 8" /></I>;
export const IconShield = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M8 1.75 13 3.5v4c0 3.1-2.1 5.6-5 6.75C5.1 13.1 3 10.6 3 7.5v-4z" /><path d="m5.75 8 1.6 1.6 2.9-3.1" /></I>;
export const IconList = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M5.5 4h8M5.5 8h8M5.5 12h8" /><circle cx="2.75" cy="4" r=".5" /><circle cx="2.75" cy="8" r=".5" /><circle cx="2.75" cy="12" r=".5" /></I>;
export const IconBuilding = (p: SVGProps<SVGSVGElement>) => <I {...p}><rect x="3" y="2" width="7" height="12" rx=".5" /><path d="M10 6h2.5a.5.5 0 0 1 .5.5V14M1.75 14h12.5M5.5 4.75h2M5.5 7.5h2M5.5 10.25h2" /></I>;
export const IconLock = (p: SVGProps<SVGSVGElement>) => <I {...p}><rect x="3" y="7" width="10" height="7" rx="1.25" /><path d="M5.25 7V5a2.75 2.75 0 0 1 5.5 0v2" /></I>;
export const IconChevronLeft = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M10 3.5 5.5 8l4.5 4.5" /></I>;
export const IconInbox = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M2 9.5 3.6 3.4a.5.5 0 0 1 .5-.4h7.8a.5.5 0 0 1 .5.4L14 9.5V13a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 2 13z" /><path d="M2 9.5h3.25l.75 1.5h4l.75-1.5H14" /></I>;
export const IconDatabase = (p: SVGProps<SVGSVGElement>) => <I {...p}><ellipse cx="8" cy="3.75" rx="5" ry="1.75" /><path d="M3 3.75v8.5c0 .97 2.24 1.75 5 1.75s5-.78 5-1.75v-8.5M3 8c0 .97 2.24 1.75 5 1.75S13 8.97 13 8" /></I>;
