// Which portraits a ready-made person may get. The first language settles it for most; names settle it for the rest. Only the picture uses this, never a prompt.
const BY_LANGUAGE = {
  south_asian: "Hindi Bengali Sylheti Chittagonian Rangpuri Urdu Punjabi Gujarati Tamil Telugu Malayalam Kannada Marathi Marwari Rajasthani Haryanvi Nepali Sinhala Odia Assamese Maithili Magahi Bhojpuri Khortha Chhattisgarhi Garhwali Braj Gondi Santali",
  southeast_asian: "Malay Tagalog Cebuano Ilocano Vietnamese Thai Indonesian Burmese Khmer Chakma",
  east_asian: "Mandarin Cantonese Hokkien Teochew Chinese Japanese Korean",
  middle_eastern: "Arabic Persian Dari Pashto Turkish Kurdish Armenian", latino: "Spanish Zapotec Mixtec", mixed: "Samoan Tongan",
  black: "Twi Igbo Somali Yoruba Hausa Amharic Swahili", white: "Polish Ukrainian Russian Romanian Serbian Greek Italian",
};
const BY_NAME = {
  us: { black: "1-07 1-14 1-20 1-23 1-33 1-48 1-49 1-50 2-07 2-14 2-17 2-21 2-26 2-27 2-32 2-50", latino: "1-11 1-13 2-08 2-37 2-44 2-47", mixed: "1-04 2-15", south_asian: "1-09 1-37 1-39", middle_eastern: "1-30 2-42", east_asian: "2-18", southeast_asian: "2-46" },
  ca: { south_asian: "1-15 1-21 1-26 1-30 2-15 2-24 2-31 2-43 2-46", black: "1-27", mixed: "1-16 2-05 2-29", east_asian: "2-08 2-25", middle_eastern: "2-39 2-47" },
  gb: { south_asian: "1-15 1-19 2-12 2-31 2-39 2-41 2-49", black: "1-24 1-26 1-48 2-04 2-46" },
  au: { mixed: "1-10 1-28 2-12 2-16 2-34", south_asian: "1-11 1-32 2-38 2-47", middle_eastern: "1-48 2-06" },
  de: { middle_eastern: "1-07 1-19 1-33 1-42 2-30 2-39 2-40" },
  br: { east_asian: "1-06 1-27 1-44 1-49 2-16 2-26 2-42", white: "1-05 1-16 1-17 1-18 1-28 1-31 1-32 2-03 2-12 2-13 2-23 2-24 2-27 2-35 2-44", middle_eastern: "2-07 2-40", latino: "1-45 1-50 2-30" },
  sg: { southeast_asian: "1-15 1-40 1-42 2-12 2-21 2-33", south_asian: "1-29 1-30 2-09 2-11 2-22 2-31", mixed: "1-10 1-25 1-41" },
};
const REST = { us: "white", ca: "white", gb: "white", au: "white", de: "white", sg: "east_asian", ae: "white", jp: "east_asian", in: "south_asian", bd: "south_asian", ng: "black" };
const has = (list, x) => list.split(" ").includes(x);
/** Undefined where the country's own odds should decide. */
export const lookFor = (code, p) => Object.entries(BY_NAME[code] ?? {}).find(([, l]) => has(l, p.id.slice(3)))?.[0] ?? (code === "ng" ? "black" : Object.entries(BY_LANGUAGE).find(([, l]) => has(l, p.language))?.[0]) ?? REST[code];
