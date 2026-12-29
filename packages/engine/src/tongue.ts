// Which language a text is in, by its small words. For checks that know the words of one language, or how it writes names. It says nothing rather than guess: a text without small words has no language here.

export type Tongue = "en" | "de" | "fr" | "es" | "it" | "nl" | "pt" | "no" | "sv" | "fi" | "pl" | "cs" | "ro" | "hu" | "tr" | "id" | /** In letters that aren't Latin. */ "other";
/** Danish and Norwegian write nearly the same small words, so they are one here. */
const SMALL: Record<Exclude<Tongue, "other">, string> = {
  en: "the and of for with you is are we to our from my your at i this will be it that have has was were by on in a an or as not they their he she his her its us me when where who what how can all more if do does please let join come get see but so than then there here been would should could out up about into over after before every",
  de: "der die das den dem des ein eine einen einem einer und oder ist sind war wir ich du ihr sie er es mit für von zu zum zur im in an am auf aus bei nach über unter nicht kein keine auch als wie wenn dass jetzt hier da dir dich euch uns unser unsere unseren unserer ihnen ihre ihr mein meine dein deine wird werden hat haben kann sich noch nur mehr sehr so bis um vor durch gern bitte alle heute schon wieder jeden jede jeder",
  fr: "le la les un une des du de et ou est sont nous vous je tu il elle ils elles avec pour par sur dans en au aux ce cette ces que qui ne pas plus votre vos notre nos mon ma mes sans mais comme si très tout tous toute chez être avez avons sera à d l c qu n s j",
  es: "el la los las un una unos y o es son nosotros usted ustedes yo tú él ella con para por en de del al que no más su sus nuestro nuestra nuestros mi mis tu tus sin pero como si muy todo todos está están aquí ya se le lo cuando donde hay ser te",
  it: "il lo la i gli le un uno una e o è sono noi voi io tu lui lei con per da di del della dei delle nel nella al alla che non più il nostro nostra nostri mio mia tuo tua vostro senza ma come se molto tutto tutti ci vi si anche questo questa ed ai dal sul",
  nl: "de het een en of is zijn wij we ik jij je u hij zij ze met voor van naar in op aan bij uit om te dat die deze dit niet geen ook als maar er onze ons mijn jouw uw jullie wordt worden heeft hebben kan nog meer zeer tot door over laat weten alle allemaal",
  pt: "o a os as um uma uns e ou é são nós você vocês eu ele ela com para por em de do da dos das no na nos nas que não mais seu sua seus nosso nossa meu minha sem mas como se muito tudo todos está ao à também já pelo pela",
  no: "og i jeg det er en et den til på vi du de som for av med har ikke at om om vår vårt våre din ditt min mitt oss deg meg dere kan vil skal fra men eller når hvor denne dette af på jer jeres vores mig dig til blir bliver kommer hos alle",
  sv: "och i jag det är en ett den till på vi du de som för av med har inte att om vår vårt våra din ditt min mitt oss dig mig ni kan vill ska från men eller när var denna detta hos alla er era så blir kommer",
  fi: "ja on ei se hän me te he että kun niin tai mutta myös kuin jos ovat oli olen olet meidän teidän sinun minun tämä nyt vain kanssa",
  pl: "i w na z do się nie to że jest o od po za jak dla co ale przez tak są czy lub oraz być nasz nasza nasze twój ty my wy jego jej już",
  cs: "a v na se je to že do s z o pro jak by jsou byl nebo ale také už jsme vás nás náš naše váš vaše který co když od po při",
  ro: "și în la de cu pe un o este sunt pentru nu să din care mai ce sau dar noi voi nostru noastră tău ta că ne vă",
  hu: "a az és hogy nem is egy van de ez meg mint vagy már még csak ha mi ti ön mert volt lesz minden nagyon itt ott",
  tr: "ve bir bu da de için ile çok ne o ama daha gibi en var mi mı kadar olarak sonra her ya siz biz bizim sizin değil olan şimdi",
  id: "dan yang di ke dari untuk dengan ini itu kami kita anda saya tidak ada pada adalah akan atau juga bisa lebih oleh sudah",
};
const NAMES: Record<Exclude<Tongue, "other">, string> = { en: "English", de: "German", fr: "French", es: "Spanish", it: "Italian", nl: "Dutch", pt: "Portuguese", no: "Danish or Norwegian", sv: "Swedish", fi: "Finnish", pl: "Polish", cs: "Czech", ro: "Romanian", hu: "Hungarian", tr: "Turkish", id: "Indonesian" };
const HELD = new Map<string, Tongue[]>();
for (const [id, all] of Object.entries(SMALL) as [Tongue, string][]) for (const w of new Set(all.split(" "))) HELD.set(w, [...(HELD.get(w) ?? []), id]);
const MOST_READ = 20_000;

/** The language a text is written in, or null when its small words don't show one: too few of them, or as many of two languages. A word that several languages have counts less for each. */
export function tongueOf(text: string): Tongue | null {
  const some = text.slice(0, MOST_READ).normalize("NFC").replace(/\u00ad/g, ""), letters = some.match(/\p{L}/gu)?.length ?? 0, latin = some.match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (!letters) return null;
  if (latin < letters / 2) return "other";
  const sums = new Map<Tongue, { sum: number; met: Set<string> }>();
  for (const w of some.toLowerCase().match(/\p{L}+/gu) ?? []) for (const id of HELD.get(w) ?? []) { const s = sums.get(id) ?? { sum: 0, met: new Set<string>() }; s.sum += 1 / HELD.get(w)!.length; s.met.add(w); sums.set(id, s); }
  const [first, second] = [...sums].sort((a, b) => b[1].sum - a[1].sum);
  return first && first[1].met.size > 1 && first[1].sum > (second?.[1].sum ?? 0) * 1.15 ? first[0] : null;
}
/** The language a text is in when it isn't the one that is named for it, such as a page's lang="en" over German words: "German". Null when they fit, when the named one isn't known here, and when the text doesn't show its own. */
export function otherTongue(text: string, named: string): string | null {
  const base = named.trim().toLowerCase().split(/[-_]/)[0]!, own = /^(?:da|nb|nn|no)$/.test(base) ? "no" : base, is = tongueOf(text);
  return is === null || is === "other" || !Object.hasOwn(NAMES, own) || is === own ? null : NAMES[is];
}
