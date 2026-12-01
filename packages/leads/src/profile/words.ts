import type { BusinessModel, CustomerSize, ServedIndustry } from "./types";

// The words the profile rules look for, in English, German, French, Spanish,
// Dutch, Italian and a little Nordic and Portuguese. Each list is a regular
// expression source matched case-insensitively on one line of a page.

/** Cues for each business model. `strong` names the model outright; `weak` hints at it. */
export const MODEL_CUES: Record<BusinessModel, { strong: RegExp; weak?: RegExp }> = {
  manufacturer: {
    strong: /\b(manufacturer|we manufacture|manufacturing (plant|facility|site)|our (factory|factories|plant)|hersteller|wir (produzieren|fertigen)|fabricant|fabricante|produttore|fabrikant|producent)\b/i,
    weak: /\b(production|produktion|fabrication|fertigung|made in|in-house production|engineered and built)\b/i,
  },
  distributor_wholesaler: { strong: /\b(distributor|wholesaler|wholesale|großhandel|grosshandel|distributeur|grossiste|distribuidor|mayorista|groothandel|distributore)\b/i },
  retailer: { strong: /\b(our (stores|shops|showroom)|visit (our|a) store|store locator|find a store|filialen|nos magasins|nuestras tiendas|onze winkels|i nostri negozi|retailer|einzelhandel)\b/i },
  ecommerce: { strong: /\b(add to (cart|basket|bag)|in den warenkorb|ajouter au panier|añadir al carrito|in winkelwagen|free (shipping|delivery) on|online (shop|store)|onlineshop|webshop|tienda online|boutique en ligne)\b/i, weak: /\b(shop now|jetzt kaufen|acheter|comprar|order online)\b/i },
  saas: {
    strong: /\b(saas|software[- ]as[- ]a[- ]service|cloud[- ]based (platform|software)|start (your )?free trial|try (it )?(for )?free|kostenlos testen|essai gratuit|prueba gratis)\b/i,
    weak: /\b(platform|book a demo|request a demo|get a demo|demo anfragen|sign up|log ?in|integrations|per (user|seat|month))\b/i,
  },
  software_vendor: { strong: /\b(software (company|vendor|developer|house)|softwarehersteller|éditeur de logiciels?|we (build|develop) software|softwareentwicklung)\b/i },
  agency: { strong: /\b(agency|agentur|agence|agencia|agenzia|bureau voor)\b/i, weak: /\b(branding|campaigns?|creative|web design|seo)\b/i },
  consultancy: { strong: /\b(consultancy|consulting (firm|company)|unternehmensberatung|cabinet de conseil|consultora|consulenza|adviesbureau)\b/i, weak: /\b(consulting|beratung|conseil|consultoría|advisory)\b/i },
  professional_firm: {
    strong: /\b(law firm|attorneys?( at law)?|solicitors|lawyers|kanzlei|rechtsanw[äa]lte|cabinet d'avocats|avocats|abogados|bufete|advocaten|studio legale|accountants|accounting firm|chartered accountants|steuerberat(er|ung)|expert-comptable|cpa firm|architects?|architekten|notaire|notar)\b/i,
  },
  it_services_msp: { strong: /\b(managed (it )?services|managed service provider|msp|it support|it-dienstleister|it services|infogérance|servicios it|it-beheer)\b/i },
  contractor_trades: {
    strong: /\b(roofing|roofers?|plumbing|plumbers?|electricians?|hvac|contractors?|general contractor|bauunternehmen|handwerk|installateur|dakdekker|fontanero|electricista|couvreur|plombier|landscaping|builders?)\b/i,
  },
  clinic_practice: {
    strong: /\b(clinic|dental practice|dentist(ry)?|medical practice|our (doctors|dentists|physicians|practitioners)|patients|praxis|zahnarzt|cabinet (dentaire|médical)|clínica|consultorio|tandarts|studio dentistico)\b/i,
    weak: /\b(appointments?|treatments?|termin|rendez-vous|cita)\b/i,
  },
  hospitality_venue: {
    strong: /\b(hotel|resort|our rooms|book (a|your) (room|stay|table)|restaurant|winery|bodega|weingut|cantina|spa|guest ?house|zimmer buchen|réserver une table|reservar mesa)\b/i,
  },
  logistics_provider: { strong: /\b(freight|logistics provider|forwarding|spedition|logistik|transitaire|transporte de mercancías|expediteur|3pl|supply chain solutions|shipping services)\b/i, weak: /\b(logistics|warehousing|transport)\b/i },
  marketplace: { strong: /\b(marketplace|marktplatz|place de marché|mercado en línea|buyers and sellers)\b/i },
  financial_services: {
    strong: /\b(bank|banking|insurance|insurer|versicherung|assurance|seguros|verzekering|lending|loans|mortgages?|asset management|investment (fund|firm)|fintech|payments? (company|platform)|wealth management|vermögensverwaltung)\b/i,
  },
  education_provider: { strong: /\b(school|university|college|academy|courses|our students|schule|hochschule|école|université|escuela|universidad|cursos|opleidingen|training (courses|provider))\b/i },
  nonprofit: { strong: /\b(charity|nonprofit|non-profit|not-for-profit|registered charity|donate|donation|gemeinnützig|spenden|association loi 1901|faire un don|fundación|ong|stichting|onlus)\b/i },
};

/** Cues that an industry is served: words per industry. Only counted in a serving context (see rules.ts). */
export const SERVED_CUES: Record<ServedIndustry, RegExp> = {
  manufacturing: /\b(manufactur\w*|industrial|industrie|fertigung|produktion|usines?|fabricación|maakindustrie|automation)\b/i,
  retail_ecommerce: /\b(retail(ers)?|e-?commerce|online (shops|stores|retailers)|einzelhandel|handel|commerce|comercio|detailhandel|retail brands)\b/i,
  professional_services: /\b(professional services|law firms|accountants|accounting firms|consultanc(y|ies)|agencies|kanzleien|steuerberater|cabinets|despachos|advocatenkantoren)\b/i,
  healthcare: /\b(healthcare|health care|hospitals?|clinics|medical|life sciences|pharma\w*|gesundheitswesen|krankenh[äa]user|santé|sanidad|salud|zorg|sanità|dental practices|care homes)\b/i,
  finance_insurance: /\b(financial services|banks|banking|insurance|insurers|fintech|asset managers|finanzdienstleister|banken|versicherungen|banques|assurances|banca|seguros|verzekeraars)\b/i,
  logistics_transport: /\b(logistics|transport(ation)?|shipping|freight|supply chain|aviation|maritime|logistik|verkehr|transporte|logistique|vervoer)\b/i,
  construction_property: /\b(construction|real estate|property|architecture|facilities management|bau(gewerbe|wesen|branche)?|immobilien|bâtiment|immobilier|construcción|inmobiliari[oa]|bouw|vastgoed|edilizia)\b/i,
  hospitality_leisure: /\b(hospitality|hotels|restaurants|travel|tourism|leisure|gastronomie|hotellerie|tourismus|hôtellerie|restauration|turismo|horeca|hostelería)\b/i,
  technology_software: /\b(technology companies|tech companies|software companies|saas|startups|telecom\w*|it companies|technologieunternehmen|high-tech|tecnología)\b/i,
  education: /\b(education|schools|universities|higher education|e-?learning|bildung|hochschulen|schulen|éducation|enseignement|educación|onderwijs|istruzione)\b/i,
  public_sector: /\b(public sector|government|local authorities|councils|municipalities|federal agencies|öffentliche (hand|verwaltung|sektor)|kommunen|behörden|secteur public|collectivités|sector público|administraciones públicas|overheid|gemeenten|pubblica amministrazione)\b/i,
  energy_utilities: /\b(energy|utilities|oil and gas|renewables?|power generation|energie(wirtschaft|versorger)?|stadtwerke|énergie|energía|utilities sector|nutsbedrijven)\b/i,
  nonprofit: /\b(non-?profits?|not-for-profits?|charities|ngos?|associations|vereine|verbände|associations loi|ong|fundaciones|stichtingen|goede doelen)\b/i,
  automotive: /\b(automotive|car dealers(hips)?|vehicle manufacturers|oems?|automobil\w*|kfz|automobile|automoción|automotriz)\b/i,
  agriculture_food: /\b(agricultur\w*|farming|farms|food (and beverage|producers|industry|manufacturers)|f&b|landwirtschaft|lebensmittel\w*|agroalimentaire|agroalimentari[oa]|alimentación|voedingsmiddelen|agri-?food)\b/i,
  media_entertainment: /\b(media|publishers|publishing|entertainment|broadcast\w*|gaming|verlage|medien|médias|éditeurs|medios|editoriales|omroepen)\b/i,
};

/** A line that talks about who the company serves. */
export const SERVE_CONTEXT =
  /\b(serv(e|es|ing)|industr(y|ies)|sectors?|clients?|customers?|for (the )?|trusted by|we work with|work(ing)? with|partner(s|ing)? (with|to)|specialists? (in|for)|branchen?|für (die )?|kunden|secteurs?|pour (les )?|clients|sectores|para (el |la |los |las )?|klanten|voor (de )?|settori|per (il |la |le |i )?)\b/i;

export const SIZE_CUES: Record<CustomerSize, RegExp> = {
  small: /\b(small (and (medium|mid)[- ]sized )?(business(es)?|companies|firms)|smbs?|smes?|start-?ups?|small teams|kmus?|kleine(n)? (und mittlere(n)? )?unternehmen|pme|tpe|pymes?|mkb|pmi|solopreneurs|independent (shops|practices|businesses))\b/i,
  mid_market: /\b(mid-?(sized|size|market)|medium-?sized (businesses|companies)|mittelstand|mittelständische|mittlere(n)? unternehmen|eti|medianas empresas|middelgrote)\b/i,
  enterprise: /\b(enterprises?|large (companies|organi[sz]ations|corporations|businesses)|fortune (500|100)|global brands|multinationals?|konzerne?|großunternehmen|grands comptes|grandes (entreprises|empresas)|grote ondernemingen|blue-?chip)\b/i,
  consumers: /\b(homeowners|families|individuals|private (clients|customers|individuals)|consumers|patients|guests|travell?ers|shoppers|privatkunden|privatpersonen|particuliers|particulares|privés|particulieren|privati)\b/i,
  public_bodies: /\b(public sector|government (agencies|bodies|departments)|local authorities|councils|municipalities|public bodies|öffentliche auftraggeber|kommunen|behörden|collectivités|administraciones públicas|overheden|gemeenten|enti pubblici)\b/i,
};

/** Selling to businesses or to consumers. */
export const AUDIENCE_CUES = {
  b2b: /\b(b2b|for (your )?(business(es)?|companies|teams|organi[sz]ations|enterprises)|our (business )?clients|business customers|request a (quote|demo)|book a demo|für unternehmen|geschäftskunden|firmenkunden|pour les (entreprises|professionnels)|para empresas|voor bedrijven|zakelijke klanten|per le aziende|enterprise customers)\b/i,
  b2c: /\b(b2c|homeowners|for you and your family|families|patients|guests|shop now|add to (cart|basket|bag)|free (shipping|delivery)|privatkunden|für zuhause|particuliers|pour vous|particulares|voor thuis|consumers|book (a|your) (room|table|appointment|stay)|private (clients|customers))\b/i,
};

/** Certifications a company can hold. The name is what's stored. */
export const CERTIFICATIONS: { name: string; re: RegExp }[] = [
  ...["9001", "14001", "27001", "45001", "13485", "22000", "50001", "27701", "20000-1", "22301", "17025", "37001", "27017", "27018", "3834", "15189", "22716"].map((n) => ({
    name: `ISO ${n.replace("-1", "")}`,
    re: new RegExp(`\\b(?:DIN\\s+)?(?:EN\\s+)?ISO(?:\\s*/\\s*IEC)?[\\s-]*${n.replace("-1", "(?:-1)?")}\\b`, "i"),
  })),
  { name: "SOC 2", re: /\bSOC[\s-]?2\b/i },
  { name: "SOC 1", re: /\bSOC[\s-]?1\b/i },
  { name: "PCI DSS", re: /\bPCI[\s-]?DSS\b/i },
  { name: "HITRUST", re: /\bHITRUST\b/i },
  { name: "Cyber Essentials Plus", re: /\bCyber Essentials Plus\b/i },
  { name: "Cyber Essentials", re: /\bCyber Essentials\b(?! Plus)/i },
  { name: "B Corp", re: /\b(certified B ?Corp(oration)?|B ?Corp(oration)? certified|B Corp™?|B Corporation)\b/i },
  { name: "IATF 16949", re: /\bIATF\s*16949\b/i },
  { name: "AS9100", re: /\bAS\s*9100\b/i },
  { name: "TISAX", re: /\bTISAX\b/i },
  { name: "ISAE 3402", re: /\bISAE\s*3402\b/i },
  { name: "FSC", re: /\bFSC®?\s*(certified|zertifiziert|certifié|C\d{5,6})\b|\bFSC[- ]certified\b/i },
  { name: "PEFC", re: /\bPEFC\b/i },
  { name: "BRCGS", re: /\bBRC(GS)?\b/ },
  { name: "IFS", re: /\bIFS (Food|Logistics|Broker|HPC)\b/i },
  { name: "GMP", re: /\b(c?GMP[- ](certified|compliant|zertifiziert)|GMP certification)\b/i },
  { name: "CMMI", re: /\bCMMI\b/ },
  { name: "Investors in People", re: /\bInvestors in People\b/i },
  { name: "CHAS", re: /\bCHAS\b/ },
  { name: "SafeContractor", re: /\bSafe ?Contractor\b/i },
  { name: "Constructionline", re: /\bConstructionline\b/i },
  { name: "Fairtrade", re: /\bFair ?trade\b(?= (certified|zertifiziert|certifié|labell?ed))/i },
  { name: "EMAS", re: /\bEMAS\b/ },
  { name: "UKAS accredited", re: /\bUKAS[- ]accredited\b/i },
  { name: "Joint Commission", re: /\bJoint Commission (accredited|accreditation)\b/i },
  { name: "HACCP", re: /\bHACCP\b/ },
  { name: "Great Place to Work", re: /\bGreat Place to Work®?\s*(certified|zertifiziert)\b/i },
];

/** A line that says the company holds a certification. */
export const HOLD_CUE =
  /\b(certified|certification|certificate|accredited|accreditation|compliant|zertifiziert|zertifikat|zertifizierung|akkreditiert|certifiée?s?|certificat|certificación|certificado|certificaat|gecertificeerd|certificazione|certificata|we (are|hold|have|maintain)|our|nous sommes|wir sind|somos|holds?)\b/i;
/** A line that says the company helps others get certified (a service, not a certificate it holds). */
export const SERVICE_CUE =
  /\b(help(s|ing)? (you|your|clients|companies|organi[sz]ations)|we (support|guide|prepare)|consult(ing|ancy)? (for|on)|readiness|gap analysis|audit preparation|get (you )?certified|achieve (your )?(iso|certification|soc)|implement(ing|ation of)? (iso|soc)|beratung zur|accompagnement|consultoría|unterstützen sie|training courses?)\b/i;

/** Markets: words that say where they sell, and the places themselves. */
export const MARKET_CUE =
  /\b(across|throughout|nationwide|worldwide|globally|global|international(ly)?|in (over|more than) \d+ countries|serv(e|es|ing)|deliver(ing|y)? (to|in|across)|ship(ping)? to|clients in|customers in|markets?|bundesweit|deutschlandweit|europaweit|weltweit|in ganz|international tätig|dans toute la|partout en|en toda|en todo el|in heel|in tutta|in tutto il|landesweit|à l'international|a nivel (nacional|internacional))\b/i;

export const REGIONS: { name: string; re: RegExp }[] = [
  { name: "Worldwide", re: /\b(worldwide|globally|weltweit|dans le monde entier|en todo el mundo|wereldwijd|in tutto il mondo|in (over|more than) \d+ countries|in über \d+ ländern|dans plus de \d+ pays|en más de \d+ países)\b/i },
  { name: "Europe", re: /\b(europe|european|europa|europaweit|européen|europeo)\b/i },
  { name: "North America", re: /\bnorth america\b/i },
  { name: "EMEA", re: /\bEMEA\b/ },
  { name: "DACH", re: /\bDACH\b/ },
  { name: "Nordics", re: /\b(nordics|nordic countries|scandinavia|norden)\b/i },
  { name: "Asia Pacific", re: /\b(asia[- ]pacific|apac)\b/i },
  { name: "Latin America", re: /\b(latin america|latam|latinoamérica|américa latina)\b/i },
  { name: "Middle East", re: /\bmiddle east\b/i },
  { name: "Africa", re: /\bafrica\b/i },
];

/** Countries by English and own names; value is the English name. */
export const COUNTRIES: [string, RegExp][] = (
  [
    ["United States", "united states|usa|u\\.s\\.a?\\.|america(?! latina)|nationwide in the us"],
    ["United Kingdom", "united kingdom|\\buk\\b|great britain|britain|uk-wide|england|scotland|wales"],
    ["Ireland", "ireland|irland|irlande|irlanda|ierland"],
    ["Germany", "germany|deutschland|allemagne|alemania|duitsland|germania|bundesweit|deutschlandweit"],
    ["Austria", "austria|österreich|autriche|oostenrijk"],
    ["Switzerland", "switzerland|schweiz|suisse|suiza|zwitserland|svizzera"],
    ["France", "france|frankreich|francia|frankrijk"],
    ["Spain", "spain|spanien|espagne|españa|spanje|spagna"],
    ["Portugal", "portugal|portogallo"],
    ["Italy", "italy|italien|italie|italia|italië"],
    ["Netherlands", "netherlands|niederlande|pays-bas|países bajos|nederland|paesi bassi|holland"],
    ["Belgium", "belgium|belgien|belgique|bélgica|belgië|belgio"],
    ["Luxembourg", "luxembourg|luxemburg"],
    ["Denmark", "denmark|dänemark|danemark|dinamarca|denemarken|danmark"],
    ["Sweden", "sweden|schweden|suède|suecia|zweden|sverige"],
    ["Norway", "norway|norwegen|norvège|noruega|noorwegen|norge"],
    ["Finland", "finland|finnland|finlande|finlandia|suomi"],
    ["Poland", "poland|polen|pologne|polonia"],
    ["Czech Republic", "czech republic|czechia|tschechien"],
    ["Greece", "greece|griechenland|grèce|grecia"],
    ["Turkey", "turkey|türkei|turquie|turquía"],
    ["Canada", "canada|kanada"],
    ["Mexico", "mexico|méxico|mexiko|mexique"],
    ["Brazil", "brazil|brasil|brasilien|brésil"],
    ["Argentina", "argentina|argentinien"],
    ["Chile", "chile"],
    ["Colombia", "colombia|kolumbien"],
    ["Peru", "peru|perú"],
    ["Australia", "australia|australien|australie"],
    ["New Zealand", "new zealand|neuseeland"],
    ["Japan", "japan|japon|japón|giappone|日本"],
    ["China", "china|chine|中国"],
    ["India", "india|indien|inde"],
    ["Singapore", "singapore|singapur|singapour"],
    ["South Africa", "south africa|südafrika|afrique du sud|sudáfrica"],
    ["Kenya", "kenya|kenia"],
    ["Nigeria", "nigeria"],
    ["United Arab Emirates", "united arab emirates|uae|dubai|abu dhabi"],
    ["Saudi Arabia", "saudi arabia|saudi-arabien|arabie saoudite"],
    ["Israel", "israel"],
    ["Philippines", "philippines|philippinen|filipinas"],
    ["Malaysia", "malaysia"],
    ["Indonesia", "indonesia|indonesien"],
    ["South Korea", "south korea|korea|südkorea|corée du sud"],
  ] as [string, string][]
).map(([n, s]) => [n, new RegExp(`(^|[^\\p{L}])(${s})(?=$|[^\\p{L}])`, "iu")]);

/** Headings that never name a product or service. */
export const GENERIC_HEADING =
  /^(home|menu|contact( us)?|about( us)?|our (services|products|solutions|team|story|clients|mission|values)|services|products|solutions|news|blog|latest news|follow us|get in touch|why (choose )?us|testimonials?|faqs?|careers|jobs|login|sign ?in|sign ?up|search|cart|newsletter|subscribe|privacy|cookies?|legal|impressum|kontakt|leistungen|produkte|lösungen|über uns|nos services|produits|servicios|productos|diensten|read more|learn more|more|mehr|en savoir plus|leer más|meer|what we do|how it works|our approach|overview|features|pricing|resources|support|help|share|related.*|categories|quick links|explore|discover|welcome.*|hello.*|.*\?)$/i;
