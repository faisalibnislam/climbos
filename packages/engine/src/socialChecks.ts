// The free checks on a social ad, a post, a set of banners, a profile and a prototype.
// A check fails only on a limit confirmed on the network's own page, or on something no one would do on purpose. The rest warn.
import { landingChecks, phrase, shouted } from "./adChecks.ts";
import { AD_ACTIONS, AD_ENGLISH } from "./adWords.ts";
import { BANNER_SIZES, BUTTONS, cutText, graphemes, isPicture, POST_LIMITS, readBanner, readPost, readProfile, readScreens, shapeOf, slotOf, tagsOf, type FeedStyle, type Post } from "./post.ts";
import { BAIT } from "./socialWords.ts";
import { webAddress, type Check, type CheckArea, type CheckResult, type Subject } from "./types.ts";

type Verdict = [result: CheckResult, detail: string, examples?: string[]];
function check(id: string, area: CheckArea, weight: number, title: string, [result, detail, examples = []]: Verdict): Check {
  return { id, area, title, result, detail, examples: [...new Set(examples)].slice(0, 5), weight };
}
const quoted = (s: string) => `“${s}”`;
type Size = [number, number];
/** A size the server wrote, such as "1080x1920". */
const sizeOf = (typed = ""): Size | null => {
  const s = /^\s*([1-9]\d*)x([1-9]\d*)\s*$/.exec(typed);
  return s ? [Number(s[1]), Number(s[2])] : null;
};
type Picture = { name: string; size: Size | null };
const named = ({ name, size }: Picture) => `${name} is ${size![0]} × ${size![1]}`;
/** Fails or warns on the pictures that are wrong. Without them, a picture of unknown size means it can't be said that all are right. */
function every(pictures: Picture[], bad: (size: Size) => boolean, ok: string, wrong: string, result: CheckResult): Verdict {
  const found = pictures.filter((p) => p.size && bad(p.size)).map(named);
  if (found.length) return [result, wrong, found];
  return pictures.length && pictures.every((p) => p.size) ? ["pass", ok] : ["notChecked", "We don’t know the size of every picture."];
}

/** How many hashtags a photo post may have before it is refused. */
const MOST_PHOTO_TAGS = 30, FEW_PHOTO_TAGS = 5;
const EMOJI = /(?![©®™])[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u;
const ADDRESS = /(?<![@\p{L}\p{N}.-])(?:https?:\/\/\S+|www\.\S+|(?:[\p{L}\p{N}-]+\.)+(?:com|net|org|co|io|app|uk|ie|de|fr|es|it|nl|au|ca|nz|in|shop|store|example)(?![\p{L}\p{N}-])(?:\/\S*)?)/iu;
const clusters = new Intl.Segmenter("en", { granularity: "grapheme" });
const baiting = phrase(BAIT);
/** Asks for likes or tags, once “if you like, share a table” and “a friend’s dog” are set aside: neither asks for anything. */
const bait = (text: string) => baiting(text.replace(/\b(?:you|they|we)(?:['’]d| would| might)? like,/giu, " · ").replace(/\b(?:friend|mate|someone)(?:['’]s|s['’](?=\s+\p{L}))/giu, " · "));
/** Whether the feed shows a picture whole: any shape from its narrowest to its widest, give or take 3 percent. The photo feed also takes a phone's 3:4. */
function showsWhole(style: FeedStyle, [w, h]: Size): boolean {
  const ratios = [...POST_LIMITS[style].shapes, ...(style === "photo" ? ["3:4"] : [])].map((s) => { const [a, b] = s.split(":").map(Number); return a! / b!; });
  return w / h >= Math.min(...ratios) * 0.97 && w / h <= Math.max(...ratios) * 1.03;
}

function creative(post: Post, subject: Subject): Check[] {
  const pictures: Picture[] = post.pictures.map((f, i) => ({ name: f.name, size: post.sizes[i] ?? null }));
  const there = post.pictures.length > 0 || post.video !== null || (!post.sponsored && post.text !== "");
  const out = [check("creativeThere", "creative", 3, "Something to show", there
    ? ["pass", "There is something to show."]
    : ["fail", post.sponsored ? "An ad needs a picture or a video." : "A post needs text, a picture or a video."])];
  if (pictures.length) {
    const tiny = every(pictures, ([w]) => w < 200, "", "Under 200 pixels wide is too small to make out.", "fail"), small = every(pictures, ([w]) => w < 600, "", "Under 600 pixels wide looks blurred on a phone.", "warning");
    out.push(
      check("pictureShape", "creative", 2, "Picture shape", every(pictures, (size) => !showsWhole(post.style, size), "The feed can show every picture whole.", "This feed may crop it or show it small.", "warning")),
      check("pictureSize", "creative", 2, "Picture size", tiny[0] === "fail" ? tiny : small[0] === "warning" ? small : every(pictures, ([w]) => w < 1080, "Every picture is at least 1,080 pixels wide.", "Use at least 1,080 pixels across so it stays sharp.", "warning")),
      check("carousel", "creative", 0, "Several pictures", pictures.length > 1 ? ["warning", "Most people see only the first."] : ["pass", "One picture."]),
    );
  }
  if (post.video) {
    const size = sizeOf(subject.fields.videoSize), shapes = post.style === "video" ? ["9:16"] : post.style === "photo" ? ["1:1", "4:5", "9:16"] : ["16:9", "1:1"];
    const seconds = post.seconds === null ? null : Math.floor(post.seconds);
    out.push(
      check("videoLength", "creative", 2, "Video length", seconds === null ? ["notChecked", "We don’t know how long the video is."]
        : seconds <= 30 ? ["pass", `${seconds} seconds.`] : ["warning", `${seconds} seconds. Most people leave long before the end, so aim for 30 or less.`]),
      check("videoShape", "creative", 2, "Video shape", !size ? ["notChecked", "We don’t know the video’s shape."]
        : shapes.includes(shapeOf(...size) ?? "") ? ["pass", "The shape suits this feed."] : ["warning", `This feed suits ${shapes.join(" or ")}.`, [`${size[0]} × ${size[1]}`]]),
      check("captions", "creative", 2, "Captions", post.captions ? ["pass", "Captions typed."] : ["warning", "Most people watch with the sound off. Add captions, or put the words on screen."]),
    );
  }
  return out;
}

function words(post: Post, subject: Subject): Check[] {
  const { style, text, headline } = post, { cut, most, headline: longest, tags: few } = POST_LIMITS[style];
  const length = graphemes(text), tags = tagsOf(text);
  // Addresses, hashtags and names of accounts are written as their owners write them.
  const plain = [text, headline].map((t) => t.replace(new RegExp(ADDRESS, "giu"), " ").replace(/[#@][\p{L}\p{N}_.]+/gu, " "));
  const business = `${post.name} ${subject.fields.brand ?? ""}`;
  // One word alone is more often a name, such as BOSCH or UNICEF, than shouting.
  const capitals = [...new Set(shouted([], plain, `${business} ${business.toUpperCase()}`).words)];
  const emoji = [...clusters.segment(text)].filter((s) => EMOJI.test(s.segment)).length;
  const asked = [text, headline].flatMap((t) => (bait(t) ? [quoted(bait(t)!)] : []));
  const photo = style === "photo", many = tags.length > (photo ? FEW_PHOTO_TAGS : few);
  const count = `${tags.length} hashtags.`;
  const out = [
    check("textLength", "words", 3, "Text length", length <= most ? ["pass", `${length} of ${most} characters.`]
      // The short feed's limit isn't confirmed on the network's own page.
      : style === "short" ? ["warning", `${length} characters. Short-post apps often stop at ${most}, so it may be cut or refused.`]
        : ["fail", `${length} characters. This feed takes ${most} at most.`]),
    check("textCut", "words", 1, "Text shown at once", length <= cut ? ["pass", "The whole text shows."] : ["warning", `Only this may show before “more”: ${quoted(cutText(text, cut))}`]),
    check("opening", "words", 1, "Opening words", /^(?:https?:\/\/|www\.|#\p{L}|@[\p{L}\p{N}_])/iu.test(text) ? ["warning", "Start with words. The first line has to earn the stop.", [text.split(/\s/)[0]!]] : ["pass", "Nothing stands before the words."]),
    check("hashtags", "words", 1, "Hashtags", photo && tags.length > MOST_PHOTO_TAGS ? ["fail", `${count} A photo post takes ${MOST_PHOTO_TAGS} at most.`]
      : many ? ["warning", photo ? `${count} Fewer usually works better, and some accounts may be limited to ${FEW_PHOTO_TAGS}.` : `${count} Fewer usually works better here, around ${few}.`]
        : ["pass", tags.length ? "Not too many." : "No hashtags."]),
    check("capitals", "words", 1, "Words in capitals", capitals.length > 1 ? ["warning", "Words in capitals can read as shouting.", capitals.map(quoted)] : ["pass", "No words are shouted."]),
    check("emoji", "words", 0, "Emoji", emoji > 4 ? ["warning", `${emoji} emoji. A few are easier to read.`] : ["pass", "Not too many."]),
    check("bait", "words", 2, "Asking for likes or shares", asked.length ? ["warning", "Networks may show posts that ask for likes, tags or shares to fewer people.", asked] : ["pass", "It doesn’t ask for likes, tags or shares."]),
  ];
  if (post.sponsored) {
    out.push(
      check("headlineLength", "words", 2, "Headline length", !headline ? ["pass", "No headline typed."]
        : graphemes(headline) <= longest ? ["pass", "The headline fits."] : ["warning", `${graphemes(headline)} characters. More than ${longest} may be cut off.`, [quoted(headline)]]),
      check("button", "words", 1, "Button", (BUTTONS as readonly string[]).includes(post.button) ? ["pass", `The button says ${quoted(post.button)}.`] : ["warning", "Pick a button, so people know what a tap does."]),
    );
  } else {
    const linked: FeedStyle[] = ["work", "short"];
    const address = ADDRESS.exec(text)?.[0];
    out.push(check("linkInPost", "words", 0, "Link in the post", address && linked.includes(style) ? ["warning", "A post with a link may be shown to fewer people here.", [address]] : ["pass", "No link that could hold it back."]));
  }
  return out;
}

const social = (subject: Subject): Check[] => {
  const post = readPost(subject);
  return [...creative(post, subject), ...words(post, subject), ...(post.sponsored ? landingChecks(subject.fields) : [])];
};

/** Sizes Google Ads also takes, which fewer sites have a place for. Read on 2026-12-22 from its help page on uploaded image ads, as was the 150 KB. */
const RARE_SIZES = ["200x200", "240x400", "250x250", "250x360", "580x400", "120x600", "300x1050", "468x60", "930x180", "970x90", "980x120", "300x50", "750x100", "750x200", "750x300"];
const MOST_BANNER_BYTES = 150 * 1024;
const rare = ([w, h]: Size) => RARE_SIZES.includes(`${w}x${h}`) || RARE_SIZES.includes(`${w / 2}x${h / 2}`);

function banner(subject: Subject): Check[] {
  const { banners } = readBanner(subject);
  const pictures = banners.map((b) => ({ name: b.file.name, size: b.size }));
  const unknown = every(pictures, (s) => !slotOf(s) && !rare(s), "Every banner is a usual size.", "These sizes have no place to go.", "fail");
  const uncommon = every(pictures, (s) => !slotOf(s), "Every banner is a usual size.", "A less common size, so fewer sites have a place for it.", "warning");
  const have = new Set(banners.flatMap((b) => (b.slot ? [b.slot] : []))), any = (...sizes: string[]) => sizes.some((s) => have.has(s));
  const missing = [
    ...(any("300x250") ? [] : [`a 300 × 250 (${BANNER_SIZES["300x250"]!.toLowerCase()})`]),
    ...(any("320x50", "320x100", "300x250") ? [] : ["one for phones (320 × 50 or 320 × 100)"]),
    ...(any("728x90", "970x250") ? [] : ["a wide one (728 × 90 or 970 × 250)"]),
  ];
  const heavy = subject.files.filter((f) => f.size > MOST_BANNER_BYTES).map((f) => `${f.name} is ${Math.ceil(f.size / 1024)} KB`);
  const moving = banners.filter((b) => b.file.mime === "image/gif").map((b) => b.file.name);
  const nothing: Verdict = ["notChecked", "No banner uploaded."];
  return [
    check("bannerSize", "creative", 3, "Banner sizes", unknown[0] === "fail" ? unknown : uncommon),
    check("bannerWeight", "creative", 2, "File size", !subject.files.length ? nothing : heavy.length ? ["fail", "Google Ads takes uploaded banners of up to 150 KB.", heavy] : ["pass", "Every file is 150 KB or less."]),
    check("bannerSet", "creative", 1, "A set of sizes", !banners.length ? nothing
      : !missing.length ? ["pass", "The sizes cover computers and phones."]
        : banners.some((x) => !x.size) ? ["notChecked", "We don’t know the size of every picture."] : ["warning", `Still missing: ${missing.join(", ")}.`]),
    check("bannerMoving", "creative", 0, "Moving banners", !banners.length ? nothing : moving.length ? ["warning", "Animation may run 30 seconds at most, and readers saw its first frame.", moving] : ["pass", "No moving banner."]),
    ...landingChecks(subject.fields),
  ];
}

/** How long a description may be. None of these is confirmed on the network's own page. */
export const BIO_MOST = { photo: 150, short: 160, work: 2000 } as const;
const actions = phrase([...AD_ACTIONS, "follow"]);

function profile(subject: Subject): Check[] {
  const p = readProfile(subject), work = p.style === "work", longest = work ? 100 : 30, address = webAddress(p.link), length = graphemes(p.bio), most = BIO_MOST[p.style], handle = p.handle.replace(/^@/, "");
  // The list of actions is English, so it can't judge a description in another language.
  const english = (p.bio.toLowerCase().match(/\p{L}+/gu) ?? []).some((w) => AD_ENGLISH.includes(w));
  const enough = p.style === "photo" ? p.pictures.length >= 6 : p.posts.length >= 3;
  return [
    check("bioLength", "words", 2, "Description length", length <= most ? ["pass", `${length} of ${most} characters.`] : ["warning", `${length} characters. Apps like this often stop at ${most}.`]),
    check("bioCut", "words", 1, "Description shown at once", p.style === "work" && length > 220 ? ["warning", "Only the first lines show before “more”."] : ["pass", "Nothing important is likely to be hidden."]),
    check("bioAction", "words", 1, "Something to do", actions(p.bio) ? ["pass", "The description says what to do."]
      : !p.bio || english ? ["warning", "Nothing says what to do, such as “Book” or “Follow”."] : ["notChecked", "We only check this in English."]),
    check("profileLink", "landing", 2, "Link", /^https:/i.test(address ?? "") ? ["pass", "The link is a web address."] : p.link ? ["warning", address ? "Use an https:// address." : "The link isn’t a web address.", [p.link]] : ["warning", "No link typed."]),
    check("avatar", "creative", 2, "Profile picture", p.avatar ? ["pass", "There is a profile picture."] : ["warning", "Add a profile picture, so people know it is you."]),
    check("nameLength", "words", 1, "Name length", graphemes(p.name) <= longest ? ["pass", "The name fits."] : ["warning", `A name over ${longest} characters may be cut off.`, [quoted(p.name)]]),
    check("handle", "words", 1, "Handle", !handle ? ["notChecked", "No handle typed."]
      : (work ? /^[\p{L}\p{M}\p{N}._-]{1,100}$/u : /^[\p{L}\p{M}\p{N}._]{1,30}$/u).test(handle) ? ["pass", "The handle is simple."] : ["warning", work ? "Letters, digits and hyphens work here." : "Letters, digits, dots and underscores, up to 30, work in most apps.", [quoted(p.handle)]]),
    check("recentPosts", "creative", 1, "Recent posts", enough ? ["pass", "There is enough to look through."]
      : ["warning", p.style === "photo" ? "A profile with fewer than 6 pictures looks new or unused." : "A profile with fewer than 3 posts looks new or unused."]),
  ];
}

function prototype(subject: Subject): Check[] {
  const { device, link } = readScreens(subject);
  if (link) return [check("shareLink", "creative", 0, "Share link", ["warning", "Played from a share link. climbOS can’t check a design it doesn’t hold."])];
  const { sizes } = readPost(subject), pictures = subject.files.filter((f) => isPicture(f.mime)).map((f, i) => ({ name: f.name, size: sizes[i] ?? null }));
  const pdf = subject.files.some((f) => f.mime === "application/pdf"), least = device === "phone" ? 320 : 1024;
  const widths = [...new Set(pictures.flatMap((p) => (p.size ? [p.size[0]] : [])))];
  return [
    check("screenCount", "creative", 2, "Screens to click through", pdf || pictures.length > 1 ? ["pass", "There is more than one screen."]
      : pictures.length ? ["warning", "One screen can’t be clicked through. A Page test fits it better."] : ["notChecked", "No screens uploaded."]),
    check("screenWidths", "creative", 1, "Screens of one width", widths.length > 1 ? ["warning", "The screens have different widths.", pictures.filter((p) => p.size).map(named)]
      : pictures.length && pictures.every((p) => p.size) ? ["pass", "Every screen has the same width."] : ["notChecked", "We don’t know the width of every screen."]),
    check("screenFits", "creative", 1, "Screen size", every(pictures, ([w]) => w < least, `Every screen is wide enough for a ${device === "phone" ? "phone" : "computer"}.`, `A screen for a ${device === "phone" ? "phone" : "computer"} should be at least ${least} pixels wide.`, "warning")),
  ];
}

const BY_TYPE: Partial<Record<Subject["type"], (subject: Subject) => Check[]>> = { socialAd: social, socialPost: social, banner, profile, prototype };
export const socialChecks = (subject: Subject): Check[] => BY_TYPE[subject.type]?.(subject) ?? [];
