import { FREE_MAIL_DOMAINS, THROWAWAY_DOMAINS } from "./emails";

// Mailbox providers that are never a person's company (owner, 2026-12-03): the
// Directory's duplicate finder doesn't treat two people as "at the same
// company" because both have an address at gmail.com or telus.net. The free
// webmail list (FREE_MAIL_DOMAINS) and the throwaway inboxes are joined by
// the mail domains of internet providers below. The providers' own corporate
// domains (bt.com, vodafone.com, o2.co.uk...) are left out: their staff use
// them as work addresses. The Rust Directory bakes MAIL_HOST_DOMAINS into
// src-tauri/directory/src/local/mail_hosts_data.rs (mail-hosts-data.test.ts).

/** Internet providers' mailbox domains, by country. */
export const ISP_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  // United States
  "comcast.net", "xfinity.com", "verizon.net", "att.net", "sbcglobal.net", "bellsouth.net", "ameritech.net", "pacbell.net", "prodigy.net", "swbell.net",
  "flash.net", "nvbell.net", "snet.net", "wans.net", "cox.net", "charter.net", "spectrum.net", "rr.com", "roadrunner.com", "twc.com", "earthlink.net",
  "mindspring.com", "optonline.net", "optimum.net", "frontier.com", "frontiernet.net", "windstream.net", "centurylink.net", "centurytel.net", "embarqmail.com",
  "q.com", "qwest.net", "juno.com", "netzero.net", "netzero.com", "peoplepc.com", "suddenlink.net", "mediacombb.net", "wowway.com", "rcn.com",
  "cableone.net", "sparklight.net", "hughes.net", "insightbb.com", "adelphia.net", "aim.com", "compuserve.com", "cs.com", "bresnan.net", "knology.net",
  "atlanticbb.net", "metrocast.net", "ptd.net", "tds.net", "ix.netcom.com", "netcom.com",
  // Canada
  "telus.net", "telusplanet.net", "shaw.ca", "rogers.com", "sympatico.ca", "bell.net", "videotron.ca", "cogeco.ca", "eastlink.ca", "sasktel.net",
  "mts.net", "tbaytel.net", "xplornet.com", "xplornet.ca", "primus.ca", "nb.sympatico.ca", "nf.sympatico.ca", "ns.sympatico.ca", "on.aibn.com", "persona.ca",
  // United Kingdom and Ireland
  "btinternet.com", "btopenworld.com", "sky.com", "virginmedia.com", "virgin.net", "ntlworld.com", "blueyonder.co.uk", "talktalk.net", "tiscali.co.uk",
  "plus.com", "plusnet.com", "freeserve.co.uk", "orange.net", "wanadoo.co.uk", "ukonline.co.uk", "eclipse.co.uk", "zen.co.uk", "supanet.com",
  "eircom.net", "iol.ie", "indigo.ie", "esatclear.ie",
  // Australia and New Zealand
  "bigpond.com", "bigpond.net.au", "telstra.com", "optusnet.com.au", "iinet.net.au", "tpg.com.au", "internode.on.net", "westnet.com.au", "adam.com.au",
  "dodo.com.au", "ozemail.com.au", "aapt.net.au", "xtra.co.nz", "clear.net.nz", "slingshot.co.nz", "paradise.net.nz", "orcon.net.nz", "ihug.co.nz",
  // Europe
  "t-online.de", "arcor.de", "freenet.de", "kabelbw.de", "unitybox.de", "online.de", "orange.fr", "wanadoo.fr", "free.fr", "sfr.fr", "neuf.fr",
  "club-internet.fr", "bbox.fr", "numericable.fr", "aliceadsl.fr", "noos.fr", "libero.it", "virgilio.it", "alice.it", "tin.it", "tiscali.it",
  "fastwebnet.it", "telefonica.net", "terra.es", "ono.com", "ya.com", "ziggo.nl", "kpnmail.nl", "planet.nl", "home.nl", "hetnet.nl", "chello.nl",
  "xs4all.nl", "zonnet.nl", "skynet.be", "telenet.be", "scarlet.be", "bluewin.ch", "sunrise.ch", "aon.at", "chello.at", "online.no", "wp.pl",
  "o2.pl", "onet.pl", "interia.pl", "seznam.cz", "centrum.cz", "sapo.pt", "netcabo.pt",
  // Asia, Latin America and Africa
  "nifty.com", "biglobe.ne.jp", "ocn.ne.jp", "so-net.ne.jp", "vsnl.net", "uol.com.br", "bol.com.br", "terra.com.br", "ig.com.br", "prodigy.net.mx",
  "telkomsa.net", "mweb.co.za", "pacific.net.sg", "singnet.com.sg", "netvigator.com",
]);

/** Every mailbox provider: free webmail, internet providers and throwaway inboxes. Never a company. */
export const MAIL_HOST_DOMAINS: ReadonlySet<string> = new Set([...FREE_MAIL_DOMAINS, ...ISP_MAIL_DOMAINS, ...THROWAWAY_DOMAINS]);

/** Whether a domain is a mailbox provider's (webmail, an internet provider or a throwaway inbox), so never a company. */
export function isMailHostDomain(domain: string | null | undefined): boolean {
  return MAIL_HOST_DOMAINS.has((domain ?? "").trim().toLowerCase().replace(/^www\./, ""));
}
