// Lists of domains and names, from MailSure. Deliberately short: a domain is here only when it is well known for that role.
const words = (s: string) => new Set(s.trim().split(/\s+/));

/** Throwaway email services. */
export const disposable = words(`
  10minutemail.com 10minutemail.net 20minutemail.com 33mail.com anonbox.net burnermail.io byom.de deadaddress.com discard.email discardmail.com discardmail.de
  dispostable.com dropmail.me emailondeck.com emailfake.com emailtemporanea.com emailtemporanea.net fakeinbox.com fakemail.net filzmail.com getairmail.com getnada.com
  guerrillamail.biz guerrillamail.com guerrillamail.de guerrillamail.info guerrillamail.net guerrillamail.org guerrillamailblock.com harakirimail.com incognitomail.org
  inboxbear.com inboxkitten.com jetable.org mail-temp.com mailcatch.com maildrop.cc mailexpire.com mailinator.com mailinator.net mailinator2.com mailnesia.com
  mailnull.com mailpoof.com mailsac.com mailtemp.info meltmail.com mintemail.com moakt.com mohmal.com mt2015.com mytemp.email mytrashmail.com nada.email nowmymail.com
  nwytg.net sharklasers.com sogetthis.com spam4.me spamavert.com spambog.com spambox.us spamex.com spamfree24.org spamgourmet.com spamherelots.com spamhole.com
  spaml.com spammotel.com tempail.com tempinbox.com tempmail.com tempmail.net tempmail.plus tempmailo.com tempmail.dev tempmailaddress.com tempomail.fr
  temporarymail.com temp-mail.io temp-mail.org tempr.email throwam.com throwawaymail.com tmail.ws tmailinator.com tmpmail.net tmpmail.org trash-mail.com trashmail.com
  trashmail.de trashmail.io trashmail.me trashmail.net trbvm.com wegwerfmail.de wegwerfmail.net wegwerfmail.org yopmail.com yopmail.fr yopmail.net zetmail.com
  zippymail.info grr.la pokemail.net spamthisplease.com emltmp.com mailto.plus fexpost.com fexbox.org rover.info cs.email 1secmail.com 1secmail.net 1secmail.org
  esiix.com wwjmp.com xojxe.com yoggm.com mailforspam.com tempmailer.com fakemailgenerator.com armyspy.com cuvox.de dayrep.com einrot.com fleckens.hu gustr.com
  jourrapide.com rhyta.com superrito.com teleworm.us
`);
/** Names in front of the @ that belong to a team, not to one person. */
export const roles = words(`
  abuse account accounts admin administrator billing booking bookings careers contact contactus customerservice dev devnull dns enquiries enquiry feedback finance ftp
  hello help helpdesk hostmaster hr info information inquiries inquiry it jobs legal list mail mailer-daemon marketing media news newsletter no-reply noc noreply
  do-not-reply donotreply office orders postmaster press privacy recruitment reservations root sales security service services shop staff subscribe support sysadmin
  team tech unsubscribe webmaster welcome
`);
/** Free email for consumers. */
export const free = words(`
  gmail.com googlemail.com yahoo.com yahoo.co.uk yahoo.co.in yahoo.fr yahoo.de yahoo.es yahoo.it yahoo.ca yahoo.com.au yahoo.co.jp ymail.com rocketmail.com outlook.com
  hotmail.com hotmail.co.uk hotmail.fr hotmail.de hotmail.it hotmail.es live.com live.co.uk msn.com aol.com aim.com icloud.com me.com mac.com proton.me protonmail.com
  pm.me gmx.com gmx.de gmx.net web.de mail.com zoho.com zohomail.com yandex.com yandex.ru mail.ru inbox.ru list.ru bk.ru tutanota.com tuta.io fastmail.com hey.com
  qq.com 163.com 126.com sina.com naver.com daum.net orange.fr free.fr laposte.net libero.it virgilio.it t-online.de seznam.cz wp.pl o2.pl interia.pl rediffmail.com
  comcast.net verizon.net att.net sbcglobal.net bellsouth.net cox.net charter.net btinternet.com sky.com shaw.ca rogers.com bigpond.com optusnet.com.au
`);
/** Providers that say yes to every address and only bounce the mail later. */
export const hiding = words(`
  yahoo.com yahoo.co.uk yahoo.co.in yahoo.fr yahoo.de yahoo.es yahoo.it yahoo.ca yahoo.com.au yahoo.co.jp ymail.com rocketmail.com aol.com aim.com
`);
/** The providers a typing mistake is compared with. */
export const common = words(`
  gmail.com googlemail.com yahoo.com hotmail.com outlook.com live.com aol.com icloud.com me.com mac.com msn.com proton.me protonmail.com gmx.com gmx.de web.de
  yandex.com mail.ru zoho.com fastmail.com comcast.net verizon.net att.net sbcglobal.net hotmail.co.uk yahoo.co.uk btinternet.com orange.fr free.fr qq.com 163.com
  naver.com
`);
/** Common slips in the ending. */
export const endings: Record<string, string> = { con: "com", cmo: "com", ocm: "com", comm: "com", cm: "com", om: "com", vom: "com", xom: "com", coom: "com", c0m: "com", cpm: "com", nett: "net", ner: "net", nte: "net", met: "net", ogr: "org", orgg: "org", rog: "org" };
