// Words for leaving a mailing list, in the languages climbOS's people speak and reports can be read in.
// "Abmelden" is also what one does with a car, and "darse de baja" with a gym, so a link counts only when it says nothing else.

/** Ways to say "unsubscribe". Each is matched as whole words. */
const PHRASES = [
  "stop (?:receiving|getting)",
  // German, Dutch, Swedish, Danish, Norwegian, Finnish
  "abmelden", "abzumelden", "abbestellen", "abzubestellen", "abmeldung", "newsletterabmeldung", "melden sie sich ab", "melde dich ab", "afmelden", "uitschrijven", "meld je af", "schrijf je uit",
  "avprenumerera", "avregistrera", "afmeld", "frameld", "avmeld", "meld deg av", "peru(?:uta)? uutiskirje(?:en tilaus)?", "poistu postituslistalta",
  // French, Spanish, Portuguese, Italian, Romanian, Haitian Creole
  "d[ée]sinscrire", "d[ée]sinscrivez", "d[ée]sinscription", "d[ée]sabonner", "d[ée]sabonnez", "d[ée]sabonnement", "dar(?:se|me|te)? de baja", "date de baja", "dese de baja", "desuscribir(?:se|me|te)?", "desuscr[ií]bete",
  "descadastrar", "descadastre", "desinscrever",
  "disiscriver(?:si|mi|ti)", "disiscriviti", "disiscrizione", "dezabonare", "dezabonează", "dezabonați", "dezabòne",
  // Polish, Czech, Russian, Ukrainian, Greek, Turkish
  "wypisz się", "wypisać się", "wypisuję się", "odhlásit", "odhlaste se", "отписаться", "отпишитесь", "відписатися", "відписатись",
  "κατάργηση εγγραφής", "απεγγραφή", "abonelikten (?:ç[ıi]k|ç[ıi]k[ıi]n|ayr[ıi]l|ayr[ıi]l[ıi]n)",
  // Arabic, Hebrew, Urdu, Hindi, Bengali, Tamil, Gujarati, Indonesian, Vietnamese, Swahili, Korean
  "להסרה", "הסרה מרשימת התפוצה", "ان سبسکرائب", "अनसब्सक्राइब", "আনসাবস্ক্রাইব", "குழுவிலகு", "અનસબ્સ્ક્રાઇબ",
  "jiondoe", "수신 ?거부(?:하기)?",
];
/** Ways to end a subscription, which can as well be a paid plan or a booking. They count only beside a word of `MAIL`. */
const PLANS = [
  "avsluta prenumeration(?:en)?", "(?:cancelar|anular) (?:(?:la|mi|tu|su) )?suscripci[oó]n", "(?:cancelar|anular) (?:(?:a|minha|sua) )?(?:inscriç[aã]o|subscriç[aã]o|assinatura)", "annulla(?:re)? (?:l['’] ?)?iscrizione",
  "anuluj subskrypcję", "zrezygnuj z subskrypcji", "zrušit odběr", "отменить подписку", "скасувати підписку", "aboneliği iptal et", "[إا]لغاء الاشتراك", "ביטול (?:הרשמה|ההרשמה|מינוי|המינוי)", "सदस्यता समाप्त",
  "berhenti berlangganan", "batal(?:kan)? berlangganan", "h(?:ủy|uỷ) đăng ký", "구독 ?(?:취소|해지)(?:하기)?",
];
/** Words for a newsletter, an email or a mailing list. */
const MAIL = new Set((
  "mail mails email emails newsletter newsletters newslettera newsletteru mailing mailings list lists mailingliste verteiler nieuwsbrief nieuwsbrieven mailinglijst nyhetsbrev nyhetsbrevet nyhedsbrev nyhedsbrevet "
  + "liste courriel courriels boletín boletines correo correos lista listas boletim рассылки рассылок рассылку розсилки розсилку posta bülten bülteni النشرة البريدية התפוצה הדיוור לניוזלטר ईमेल न्यूज़लेटर thư 이메일 메일 뉴스레터"
).normalize("NFC").split(" "));
/** What may stand beside such words: "click here", "from this list", "our emails". Any other word makes it an ordinary link. */
const BESIDE = new Set((
  "click tap here to from of the this these our your my any all further future more us please and or e message messages update updates marketing promotional "
  + "hier klicken sie bitte um sich mich dich von vom zu zum den dem der die diese diesen dieser diesem unseren unserem unsere klik om u je te voor van deze dit onze "
  + "här klicka för att mig dig från på det detta vårt her klik klikk for at mig meg deg fra dette vores tästä "
  + "ici cliquez pour vous me se s nous de du des la le les cette ces ce nos notre diffusion aquí haz haga clic para en este estos esta nuestro nuestros nuestra electrónico electrónicos al del las los el "
  + "aqui clique em desta deste estes nosso nossa nossos da do das dos na no a o qui clicca fai per alla dalla dal questa questo nostra nostro aici click vă te din la "
  + "kliknij tutaj aby z tego zde klikněte pro odběr od здесь нажмите чтобы от на нашей этой тут натисніть щоб від цієї εδώ κάντε κλικ για από το burada buraya tıklayın bu "
  + "هنا اضغط انقر من في هذه القائمة כאן לחצו לחץ מרשימת לרשימת کریں یہاں करें यहाँ यहां क्लिक করুন এখানে કરો di sini klik dari ini email tại đây nhận bấm vào hapa 여기"
).normalize("NFC").split(" "));

const EDGE = "[\\p{L}\\p{M}\\p{N}]", whole = (phrases: string[]) => new RegExp(`(?<!${EDGE})(?:${phrases.join("|").normalize("NFC")})(?!${EDGE})`, "giu"), LEAVES = whole(PHRASES), ENDS = whole(PLANS);
/** Chinese, Japanese and Thai put no spaces between words, so there the whole text has to be one of these. As above, some count only with a word for the mail. */
const CLICK = "(?:(?:请|請)?(?:点击|點擊|点击此处|點擊此處|点此|點此))?", JA_MAIL = "(?:メール(?:マガジン)?|メルマガ|ニュースレター)の?", ZH_MAIL = "(?:邮件|郵件|电子报|電子報|邮件列表|郵件列表)", ZH_ENDS = "(?:退订|退訂|取消订阅|取消訂閱)", TAIL = "(?:する|(?:の(?:お)?手続き)?は?こちら(?:から)?)?";
const UNSPACED = new RegExp(`^(?:${[
  `(?:${JA_MAIL})?配信を?(?:停止|解除)${TAIL}`, `${JA_MAIL}(?:購読|登録)を?解除${TAIL}`, `${CLICK}${ZH_ENDS}(?:此|本|该|該)?${ZH_MAIL}`, `${CLICK}${ZH_MAIL}${ZH_ENDS}`,
  "(?:คลิก(?:ที่นี่)?(?:เพื่อ)?)?(?:ยกเลิกการรับ(?:ข่าวสาร|อีเมล)|ยกเลิกการสมัครรับ(?:ข้อมูล|ข่าวสาร|อีเมล)|เลิกรับ(?:ข่าวสาร|อีเมล))(?:ที่นี่)?",
].join("|")})$`, "u");

/** Whether these words say only that someone leaves a mailing list. */
export function saysLeave(text: string): boolean {
  // A capital İ becomes an i with a dot of its own (and a capital I becomes i, so the Turkish words allow both).
  const t = text.normalize("NFC").toLowerCase().replace(/i\u0307/g, "i"), left = t.replace(LEAVES, " "), rest = left.replace(ENDS, " "), words = rest.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  if (rest !== t && words.every((w) => BESIDE.has(w) || MAIL.has(w)) && (left !== t || words.some((w) => MAIL.has(w)))) return true;
  return UNSPACED.test(t.replace(/[^\p{L}\p{M}\p{N}]+/gu, ""));
}
