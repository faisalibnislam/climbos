// Icons used only by the workspace shell (nav, mobile bar, command palette).
// Same 16px grid and 1.5px stroke as components/icons.tsx.
import type { SVGProps } from "react";

function I({ children, ...p }: SVGProps<SVGSVGElement>) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
      {children}
    </svg>
  );
}

export const IconMegaphone = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M2.5 6.5v3h2l5 3v-9l-5 3zM4.5 9.5l1 3.5h1.5M12 6.2a2.5 2.5 0 0 1 0 3.6" /></I>;
export const IconCompass = (p: SVGProps<SVGSVGElement>) => <I {...p}><circle cx="8" cy="8" r="5.5" /><path d="m10.2 5.8-1.3 3.1-3.1 1.3 1.3-3.1z" /></I>;
export const IconCard = (p: SVGProps<SVGSVGElement>) => <I {...p}><rect x="2" y="3.5" width="12" height="9" rx="1.5" /><path d="M2 6.5h12M4.5 10h2" /></I>;
export const IconCode = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="m5.5 4.5-3 3.5 3 3.5M10.5 4.5l3 3.5-3 3.5M9 3 7 13" /></I>;
export const IconBellLine = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M4 11.5V7a4 4 0 0 1 8 0v4.5l1 1.5H3z" /><path d="M6.5 13.5a1.5 1.5 0 0 0 3 0" /></I>;
export const IconMenu = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" /></I>;
export const IconBuilding = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M3 13.5v-10a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v10M10 6.5h2a1 1 0 0 1 1 1v6M1.5 13.5h13M5.5 5h2M5.5 7.5h2M5.5 10h2" /></I>;
export const IconUser = (p: SVGProps<SVGSVGElement>) => <I {...p}><circle cx="8" cy="5.5" r="2.5" /><path d="M3 13.5c.5-2.5 2.5-4 5-4s4.5 1.5 5 4" /></I>;
export const IconDeal = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M2.5 5.5h11v7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1zM5.5 5.5v-1a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1M2.5 8.5h11" /></I>;
export const IconGrid = (p: SVGProps<SVGSVGElement>) => <I {...p}><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="9" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="2.5" y="9" width="4.5" height="4.5" rx="1" /><rect x="9" y="9" width="4.5" height="4.5" rx="1" /></I>;
export const IconBolt = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z" /></I>;
export const IconAsk = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5A1.5 1.5 0 0 1 11.5 11H7l-3 2.5V11h-.5A1.5 1.5 0 0 1 2 9.5z" /><path d="M8 5.2v1.6M7.2 6h1.6" /></I>;
export const IconSidebar = (p: SVGProps<SVGSVGElement>) => <I {...p}><rect x="2" y="2.5" width="12" height="11" rx="1.5" /><path d="M6 2.5v11M3.75 5h.5M3.75 7h.5" /></I>;
export const IconChevron = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="m6 4 4 4-4 4" /></I>;
export const IconHelp = (p: SVGProps<SVGSVGElement>) => <I {...p}><circle cx="8" cy="8" r="5.5" /><path d="M6.4 6.3a1.7 1.7 0 0 1 3.2.7c0 1.1-1.6 1.4-1.6 2.4M8 11.2v.1" /></I>;
export const IconShield = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M8 2 3 4v3.5c0 3 2.1 5.4 5 6.5 2.9-1.1 5-3.5 5-6.5V4z" /></I>;
export const IconSettings2 = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" /><circle cx="10" cy="4.5" r="1.5" /><circle cx="6" cy="11.5" r="1.5" /></I>;
export const IconSend = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="m2.5 7.5 11-5-4 11-2-4.5z" /><path d="m7.5 9 6-6.5" /></I>;
