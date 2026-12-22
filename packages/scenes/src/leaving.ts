// Words for leaving a mailing list, in the languages climbOS's people speak and reports can be read in.
// "Abmelden" is also what one does with a car, and "darse de baja" with a gym, so a link counts only when it says nothing else.

/** Ways to say "unsubscribe". Each is matched as whole words. */
const PHRASES = [
  "stop (?:receiving|getting)",
  // German, Dutch, Swedish, Danish, Norwegian, Finnish
  "abmelden", "abzumelden", "abbestellen", "abzubestellen", "abmeldung", "newsletterabmeldung", "melden sie sich ab", "melde dich ab", "afmelden", "uitschrijven", "meld je af", "schrijf je uit",
  "avprenumerera", "avregistrera", "avsluta prenumeration(?:en)?", "afmeld", "frameld", "avmeld", "meld deg av", "peru(?:uta)? uutiskirje(?:en tilaus)?", "poistu postituslistalta",
  // French, Spanish, Portuguese, Italian, Romanian, Haitian Creole
  "d[ée]sinscrire", "d[ée]sinscrivez", "d[ée]sinscription", "d[ée]sabonner", "d[ée]sabonnez", "d[ée]sabonnement", "dar(?:se|me|te)? de baja", "date de baja", "dese de baja", "desuscribir(?:se|me|te)?", "desuscr[ií]bete",
  "(?:cancelar|anular) (?:(?:la|mi|tu|su) )?suscripci[oó]n", "(?:cancelar|anular) (?:(?:a|minha|sua) )?(?:inscriç[aã]o|subscriç[aã]o|assinatura)", "descadastrar", "descadastre", "desinscrever",
  "disiscriver(?:si|mi|ti)", "disiscriviti", "disiscrizione", "annulla(?:re)? (?:l['’] ?)?iscrizione", "dezabonare", "dezabonează", "dezabonați", "dezabòne",
  // Polish, Czech, Russian, Ukrainian, Greek, Turkish
  "wypisz się", "wypisać się", "wypisuję się", "anuluj subskrypcję", "zrezygnuj z subskrypcji", "odhlásit", "odhlaste se", "zrušit odběr", "отписаться", "отпишитесь", "отменить подписку", "відписатися", "відписатись", "скасувати підписку",
  "κατάργηση εγγραφής", "απεγγραφή", "abonelikten (?:çık|çıkın|ayrıl|ayrılın)", "aboneliği iptal et",
  // Arabic, Hebrew, Urdu, Hindi, Bengali, Tamil, Gujarati, Indonesian, Vietnamese, Swahili, Korean
  "[إا]لغاء الاشتراك", "להסרה", "הסרה מרשימת התפוצה", "ביטול (?:הרשמה|ההרשמה|מינוי|המינוי)", "ان سبسکرائب", "सदस्यता समाप्त", "अनसब्सक्राइब", "আনসাবস্ক্রাইব", "குழுவிலகு", "અનસબ્સ્ક્રાઇબ",
  "berhenti berlangganan", "batal(?:kan)? berlangganan", "h(?:ủy|uỷ) đăng ký", "jiondoe", "수신 ?거부(?:하기)?", "구독 ?(?:취소|해지)(?:하기)?",
];
/** What may stand beside such words: "click here", "from this list", "our emails". Any other word makes it an ordinary link. */
const BESIDE = new Set((
  "click tap here to from of the this these our your my any all further future more us please and or e mail email mails emails newsletter newsletters mailing mailings list lists message messages update updates marketing promotional "
  + "hier klicken sie bitte um sich mich dich von vom zu zum den dem der die diese diesen dieser diesem unseren unserem unsere e-mails mailingliste verteiler klik om u je te voor van deze dit onze nieuwsbrief nieuwsbrieven mailinglijst "
  + "här klicka för att mig dig från det detta vårt nyhetsbrev nyhetsbrevet her klik klikk for at mig meg deg fra dette vores vårt nyhedsbrev nyhedsbrevet tästä "
  + "ici cliquez pour vous me se s nous de du des la le les cette ces ce nos notre liste diffusion courriel courriels e-mail aquí haz haga clic para en este estos esta nuestro nuestros nuestra boletín boletines correo correos electrónico electrónicos lista del las los el "
  + "aqui clique em desta deste estes nosso nossa nossos boletim da do das dos a o qui clicca fai per dalla dal questa questo nostra nostro aici click vă te din la "
  + "kliknij tutaj aby z tego newslettera zde klikněte pro odběr newsletteru od здесь нажмите чтобы от нашей рассылки этой рассылок тут натисніть щоб від розсилки цієї εδώ κάντε κλικ για από το burada buraya tıklayın bu e-posta "
  + "هنا اضغط انقر من هذه القائمة البريدية النشرة כאן לחצו לחץ מרשימת התפוצה הדיוור کریں یہاں करें यहाँ यहां क्लिक করুন এখানে કરો di sini klik dari ini email tại đây nhận thư bấm vào hapa 여기 이메일 메일 뉴스레터"
).split(/[\s-]+/));

const EDGE = "[\\p{L}\\p{M}\\p{N}]", ANY = new RegExp(`(?<!${EDGE})(?:${PHRASES.join("|")})(?!${EDGE})`, "giu");
/** Chinese, Japanese and Thai put no spaces between words, so there the whole text has to be one of these. */
const UNSPACED = new RegExp(`^(?:(?:メール(?:マガジン)?|メルマガ|ニュースレター)の?|(?:请|請)?(?:点击|點擊|点击此处|點擊此處|点此|點此)|คลิก(?:ที่นี่)?(?:เพื่อ)?)?(?:${[
  "配信(?:を)?(?:停止|解除)", "(?:購読|登録)(?:を)?解除", "退订", "退訂", "取消订阅", "取消訂閱", "ยกเลิกการรับ(?:ข่าวสาร|อีเมล)", "ยกเลิกการสมัครรับ(?:ข้อมูล|ข่าวสาร|อีเมล)", "เลิกรับ(?:ข่าวสาร|อีเมล)",
].join("|")})(?:する|(?:の(?:お)?手続き)?は?こちら(?:から)?|(?:此|本)?(?:邮件|郵件|电子报|電子報)|ที่นี่)?$`, "u");

/** Whether these words say only that someone leaves a mailing list. */
export function saysLeave(text: string): boolean {
  const t = text.normalize("NFC").toLowerCase(), rest = t.replace(ANY, " ");
  if (rest !== t && rest.split(/[^\p{L}\p{M}\p{N}]+/u).every((w) => !w || BESIDE.has(w))) return true;
  return UNSPACED.test(t.replace(/[^\p{L}\p{M}\p{N}]+/gu, ""));
}
