// Starting suggestions for when to post, by network and kind of business.
//
// These are DEFAULTS, not data: rules of thumb drawn from widely published
// industry write-ups (weekday working hours for B2B networks, evenings and
// weekends for consumer ones). They are not measured on this workspace's
// audience. Once a workspace has its own engagement numbers, those should
// replace these. Hours are local to the business's time zone.

import type { Network } from "./rules";

export type BusinessType = "ecommerce" | "local_services" | "agency" | "saas" | "b2b" | "other";

/** 0 = Sunday … 6 = Saturday, as Date#getDay(). */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface PostingWindow {
  days: Weekday[];
  /** Local hours (0-23) at which to post. */
  hours: number[];
}

export interface BestTimes {
  network: Network;
  businessType: BusinessType;
  windows: PostingWindow[];
  /** Always true: these are defaults, not measured on your audience. */
  isDefault: true;
  note: string;
}

const WEEKDAYS: Weekday[] = [1, 2, 3, 4, 5];
const MID_WEEK: Weekday[] = [2, 3, 4];
const WEEKEND: Weekday[] = [0, 6];

type Audience = "business" | "consumer" | "local";

const AUDIENCE: Record<BusinessType, Audience> = {
  ecommerce: "consumer",
  local_services: "local",
  agency: "business",
  saas: "business",
  b2b: "business",
  other: "consumer",
};

const TABLE: Record<Network, Record<Audience, PostingWindow[]>> = {
  linkedin: {
    business: [{ days: MID_WEEK, hours: [8, 12, 17] }],
    consumer: [{ days: MID_WEEK, hours: [9, 12] }],
    local: [{ days: WEEKDAYS, hours: [8, 12] }],
  },
  x: {
    business: [{ days: WEEKDAYS, hours: [9, 12] }],
    consumer: [{ days: WEEKDAYS, hours: [12, 18] }, { days: WEEKEND, hours: [10] }],
    local: [{ days: WEEKDAYS, hours: [8, 12, 17] }],
  },
  facebook: {
    business: [{ days: WEEKDAYS, hours: [9, 13] }],
    consumer: [{ days: WEEKDAYS, hours: [12, 19] }, { days: WEEKEND, hours: [10, 19] }],
    local: [{ days: WEEKDAYS, hours: [9, 18] }, { days: [6], hours: [10] }],
  },
  instagram: {
    business: [{ days: MID_WEEK, hours: [11, 14] }],
    consumer: [{ days: WEEKDAYS, hours: [11, 19] }, { days: WEEKEND, hours: [10, 20] }],
    local: [{ days: WEEKDAYS, hours: [11, 18] }, { days: [6], hours: [10] }],
  },
  threads: {
    business: [{ days: WEEKDAYS, hours: [9, 13] }],
    consumer: [{ days: WEEKDAYS, hours: [12, 20] }, { days: WEEKEND, hours: [11] }],
    local: [{ days: WEEKDAYS, hours: [9, 18] }],
  },
  bluesky: {
    business: [{ days: WEEKDAYS, hours: [9, 13] }],
    consumer: [{ days: WEEKDAYS, hours: [12, 19] }, { days: WEEKEND, hours: [11] }],
    local: [{ days: WEEKDAYS, hours: [9, 17] }],
  },
};

const NOTES: Record<Audience, string> = {
  business: "People read work networks on weekday mornings, at lunch and at the end of the day.",
  consumer: "Shoppers scroll at lunch, in the evening and on weekend mornings.",
  local: "Local customers plan ahead on weekday mornings and evenings and on Saturday mornings.",
};

export function bestTimes(network: Network, businessType: BusinessType = "other"): BestTimes {
  const audience = AUDIENCE[businessType] ?? "consumer";
  return {
    network,
    businessType,
    windows: TABLE[network][audience],
    isDefault: true,
    note: `${NOTES[audience]} A starting point, not measured on your audience.`,
  };
}

/**
 * The next suggested posting time at or after `from`, in local wall-clock terms
 * (year, month, day, hour), searching up to 14 days ahead. The caller turns it
 * into an instant in the business's time zone.
 */
export function nextBestSlot(
  network: Network,
  businessType: BusinessType,
  from: { year: number; month: number; day: number; hour: number },
): { year: number; month: number; day: number; hour: number } | null {
  const { windows } = bestTimes(network, businessType);
  for (let offset = 0; offset < 14; offset++) {
    const d = new Date(Date.UTC(from.year, from.month - 1, from.day + offset));
    const weekday = d.getUTCDay() as Weekday;
    const hours = windows
      .filter((w) => w.days.includes(weekday))
      .flatMap((w) => w.hours)
      .filter((h) => offset > 0 || h > from.hour)
      .sort((a, b) => a - b);
    if (hours.length) return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: hours[0]! };
  }
  return null;
}
