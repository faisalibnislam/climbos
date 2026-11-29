// Outline icons, 1.5px stroke, drawn on a 16px grid.
import type { SVGProps } from "react";

function I({ children, ...p }: SVGProps<SVGSVGElement>) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
      {children}
    </svg>
  );
}

export const IconHome = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M2.5 7 8 2.5 13.5 7v6a.5.5 0 0 1-.5.5h-3v-4H6v4H3a.5.5 0 0 1-.5-.5z" /></I>;
export const IconInbox = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M2.5 9.5 4 3.5h8l1.5 6v3a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5z" /><path d="M2.5 9.5h3l1 1.5h3l1-1.5h3" /></I>;
export const IconTarget = (p: SVGProps<SVGSVGElement>) => <I {...p}><circle cx="8" cy="8" r="5.5" /><circle cx="8" cy="8" r="2.5" /></I>;
export const IconUsers = (p: SVGProps<SVGSVGElement>) => <I {...p}><circle cx="6" cy="5.5" r="2.25" /><path d="M2 13c.4-2.2 2-3.5 4-3.5s3.6 1.3 4 3.5" /><path d="M10.5 3.5a2.25 2.25 0 0 1 0 4.2M12 9.8c1 .5 1.8 1.6 2 3.2" /></I>;
export const IconSettings = (p: SVGProps<SVGSVGElement>) => <I {...p}><circle cx="8" cy="8" r="2" /><path d="M8 1.5v1.8M8 12.7v1.8M14.5 8h-1.8M3.3 8H1.5M12.6 3.4l-1.3 1.3M4.7 11.3l-1.3 1.3M12.6 12.6l-1.3-1.3M4.7 4.7 3.4 3.4" /></I>;
export const IconSearch = (p: SVGProps<SVGSVGElement>) => <I {...p}><circle cx="7" cy="7" r="4.25" /><path d="m10.25 10.25 3.25 3.25" /></I>;
export const IconSpark = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M8 2v3M8 11v3M2 8h3M11 8h3M4 4l1.8 1.8M10.2 10.2 12 12M12 4l-1.8 1.8M5.8 10.2 4 12" /></I>;
export const IconCheck = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="m3.5 8.5 3 3 6-7" /></I>;
export const IconX = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="m4 4 8 8M12 4l-8 8" /></I>;
export const IconArrowRight = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M3 8h10M9 4l4 4-4 4" /></I>;
export const IconArrowUpRight = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M5 11 11 5M6 5h5v5" /></I>;
export const IconLogout = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M6 13.5H3.5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1H6M10.5 11l3-3-3-3M13.5 8H6" /></I>;
export const IconPlus = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M8 3v10M3 8h10" /></I>;
export const IconCoins = (p: SVGProps<SVGSVGElement>) => <I {...p}><ellipse cx="8" cy="4.5" rx="5" ry="2" /><path d="M3 4.5v3.5c0 1.1 2.2 2 5 2s5-.9 5-2V4.5M3 8v3.5c0 1.1 2.2 2 5 2s5-.9 5-2V8" /></I>;
export const IconMail = (p: SVGProps<SVGSVGElement>) => <I {...p}><rect x="2" y="3.5" width="12" height="9" rx="1.5" /><path d="m2.5 4.5 5.5 4 5.5-4" /></I>;
export const IconGlobe = (p: SVGProps<SVGSVGElement>) => <I {...p}><circle cx="8" cy="8" r="5.5" /><path d="M2.5 8h11M8 2.5c1.6 1.6 2.3 3.6 2.3 5.5S9.6 11.9 8 13.5C6.4 11.9 5.7 9.9 5.7 8S6.4 4.1 8 2.5z" /></I>;
export const IconChart = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M2.5 13.5h11M4.5 11V8M8 11V4.5M11.5 11V6.5" /></I>;
export const IconTrend = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="m2.5 11.5 3.5-3.5 2.5 2.5 5-5.5M10 5h3.5v3.5" /></I>;
export const IconFlask = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M6.25 2.5h3.5M6.75 2.5v4L3 12.6a.6.6 0 0 0 .5.9h9a.6.6 0 0 0 .5-.9L9.25 6.5v-4M4.6 10h6.8" /></I>;
export const IconCalendar = (p: SVGProps<SVGSVGElement>) => <I {...p}><rect x="2.5" y="3.5" width="11" height="10" rx="1.5" /><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" /></I>;
export const IconLayout = (p: SVGProps<SVGSVGElement>) => <I {...p}><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path d="M2.5 6h11M6.5 6v7.5" /></I>;
export const IconChat = (p: SVGProps<SVGSVGElement>) => <I {...p}><path d="M3 3.5h10a.5.5 0 0 1 .5.5v6.5a.5.5 0 0 1-.5.5H7l-3 2.5V11H3a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5z" /></I>;
