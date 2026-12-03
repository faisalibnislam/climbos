//! The words the profile rules look for (packages/leads/src/profile/words.ts), as the TypeScript's regular
//! expressions: each compiled with JavaScript's rules (tasks::outreach::js::regex). Generated from words.ts.

use std::sync::OnceLock;

use fancy_regex::Regex;

use crate::tasks::outreach::js;

/// A JavaScript regex, compiled once.
macro_rules! jre {
    ($src:expr, $flags:expr) => {{
        static R: std::sync::OnceLock<fancy_regex::Regex> = std::sync::OnceLock::new();
        R.get_or_init(|| $crate::tasks::outreach::js::regex($src, $flags))
    }};
}
pub(crate) use jre;

fn compile(list: &[(&'static str, &'static str, &'static str)]) -> Vec<(&'static str, Regex)> {
    list.iter().map(|(name, src, flags)| (*name, js::regex(src, flags))).collect()
}

/// Cues for each business model: (model, strong, weak).
pub fn model_cues() -> &'static Vec<(&'static str, Regex, Option<Regex>)> {
    static V: OnceLock<Vec<(&'static str, Regex, Option<Regex>)>> = OnceLock::new();
    V.get_or_init(|| {
        vec![
            ("manufacturer", js::regex(r#"\b(manufacturer|we manufacture|manufacturing (plant|facility|site)|our (factory|factories|plant)|hersteller|wir (produzieren|fertigen)|fabricant|fabricante|produttore|fabrikant|producent)\b"#, "i"), Some(js::regex(r#"\b(production|produktion|fabrication|fertigung|made in|in-house production|engineered and built)\b"#, "i"))),
            ("distributor_wholesaler", js::regex(r#"\b(distributor|wholesaler|wholesale|großhandel|grosshandel|distributeur|grossiste|distribuidor|mayorista|groothandel|distributore)\b"#, "i"), None),
            ("retailer", js::regex(r#"\b(our (stores|shops|showroom)|visit (our|a) store|store locator|find a store|filialen|nos magasins|nuestras tiendas|onze winkels|i nostri negozi|retailer|einzelhandel)\b"#, "i"), None),
            ("ecommerce", js::regex(r#"\b(add to (cart|basket|bag)|in den warenkorb|ajouter au panier|añadir al carrito|in winkelwagen|free (shipping|delivery) on|online (shop|store)|onlineshop|webshop|tienda online|boutique en ligne)\b"#, "i"), Some(js::regex(r#"\b(shop now|jetzt kaufen|acheter|comprar|order online)\b"#, "i"))),
            ("saas", js::regex(r#"\b(saas|software[- ]as[- ]a[- ]service|cloud[- ]based (platform|software)|start (your )?free trial|try (it )?(for )?free|kostenlos testen|essai gratuit|prueba gratis)\b"#, "i"), Some(js::regex(r#"\b(platform|book a demo|request a demo|get a demo|demo anfragen|sign up|log ?in|integrations|per (user|seat|month))\b"#, "i"))),
            ("software_vendor", js::regex(r#"\b(software (company|vendor|developer|house)|softwarehersteller|éditeur de logiciels?|we (build|develop) software|softwareentwicklung)\b"#, "i"), None),
            ("agency", js::regex(r#"\b(agency|agentur|agence|agencia|agenzia|bureau voor)\b"#, "i"), Some(js::regex(r#"\b(branding|campaigns?|creative|web design|seo)\b"#, "i"))),
            ("consultancy", js::regex(r#"\b(consultancy|consulting (firm|company)|unternehmensberatung|cabinet de conseil|consultora|consulenza|adviesbureau)\b"#, "i"), Some(js::regex(r#"\b(consulting|beratung|conseil|consultoría|advisory)\b"#, "i"))),
            ("professional_firm", js::regex(r#"\b(law firm|attorneys?( at law)?|solicitors|lawyers|kanzlei|rechtsanw[äa]lte|cabinet d'avocats|avocats|abogados|bufete|advocaten|studio legale|accountants|accounting firm|chartered accountants|steuerberat(er|ung)|expert-comptable|cpa firm|architects?|architekten|notaire|notar)\b"#, "i"), None),
            ("it_services_msp", js::regex(r#"\b(managed (it )?services|managed service provider|msp|it support|it-dienstleister|it services|infogérance|servicios it|it-beheer)\b"#, "i"), None),
            ("contractor_trades", js::regex(r#"\b(roofing|roofers?|plumbing|plumbers?|electricians?|hvac|contractors?|general contractor|bauunternehmen|handwerk|installateur|dakdekker|fontanero|electricista|couvreur|plombier|landscaping|builders?)\b"#, "i"), None),
            ("clinic_practice", js::regex(r#"\b(clinic|dental practice|dentist(ry)?|medical practice|our (doctors|dentists|physicians|practitioners)|patients|praxis|zahnarzt|cabinet (dentaire|médical)|clínica|consultorio|tandarts|studio dentistico)\b"#, "i"), Some(js::regex(r#"\b(appointments?|treatments?|termin|rendez-vous|cita)\b"#, "i"))),
            ("hospitality_venue", js::regex(r#"\b(hotel|resort|our rooms|book (a|your) (room|stay|table)|restaurant|winery|bodega|weingut|cantina|spa|guest ?house|zimmer buchen|réserver une table|reservar mesa)\b"#, "i"), None),
            ("logistics_provider", js::regex(r#"\b(freight|logistics provider|forwarding|spedition|logistik|transitaire|transporte de mercancías|expediteur|3pl|supply chain solutions|shipping services)\b"#, "i"), Some(js::regex(r#"\b(logistics|warehousing|transport)\b"#, "i"))),
            ("marketplace", js::regex(r#"\b(marketplace|marktplatz|place de marché|mercado en línea|buyers and sellers)\b"#, "i"), None),
            ("financial_services", js::regex(r#"\b(bank|banking|insurance|insurer|versicherung|assurance|seguros|verzekering|lending|loans|mortgages?|asset management|investment (fund|firm)|fintech|payments? (company|platform)|wealth management|vermögensverwaltung)\b"#, "i"), None),
            ("education_provider", js::regex(r#"\b(school|university|college|academy|courses|our students|schule|hochschule|école|université|escuela|universidad|cursos|opleidingen|training (courses|provider))\b"#, "i"), None),
            ("nonprofit", js::regex(r#"\b(charity|nonprofit|non-profit|not-for-profit|registered charity|donate|donation|gemeinnützig|spenden|association loi 1901|faire un don|fundación|ong|stichting|onlus)\b"#, "i"), None),
        ]
    })
}

/// Cues that an industry is served (only in a serving context).
pub fn served_cues() -> &'static Vec<(&'static str, Regex)> {
    static V: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    V.get_or_init(|| compile(&[
        ("manufacturing", r#"\b(manufactur\w*|industrial|industrie|fertigung|produktion|usines?|fabricación|maakindustrie|automation)\b"#, "i"),
        ("retail_ecommerce", r#"\b(retail(ers)?|e-?commerce|online (shops|stores|retailers)|einzelhandel|handel|commerce|comercio|detailhandel|retail brands)\b"#, "i"),
        ("professional_services", r#"\b(professional services|law firms|accountants|accounting firms|consultanc(y|ies)|agencies|kanzleien|steuerberater|cabinets|despachos|advocatenkantoren)\b"#, "i"),
        ("healthcare", r#"\b(healthcare|health care|hospitals?|clinics|medical|life sciences|pharma\w*|gesundheitswesen|krankenh[äa]user|santé|sanidad|salud|zorg|sanità|dental practices|care homes)\b"#, "i"),
        ("finance_insurance", r#"\b(financial services|banks|banking|insurance|insurers|fintech|asset managers|finanzdienstleister|banken|versicherungen|banques|assurances|banca|seguros|verzekeraars)\b"#, "i"),
        ("logistics_transport", r#"\b(logistics|transport(ation)?|shipping|freight|supply chain|aviation|maritime|logistik|verkehr|transporte|logistique|vervoer)\b"#, "i"),
        ("construction_property", r#"\b(construction|real estate|property|architecture|facilities management|bau(gewerbe|wesen|branche)?|immobilien|bâtiment|immobilier|construcción|inmobiliari[oa]|bouw|vastgoed|edilizia)\b"#, "i"),
        ("hospitality_leisure", r#"\b(hospitality|hotels|restaurants|travel|tourism|leisure|gastronomie|hotellerie|tourismus|hôtellerie|restauration|turismo|horeca|hostelería)\b"#, "i"),
        ("technology_software", r#"\b(technology companies|tech companies|software companies|saas|startups|telecom\w*|it companies|technologieunternehmen|high-tech|tecnología)\b"#, "i"),
        ("education", r#"\b(education|schools|universities|higher education|e-?learning|bildung|hochschulen|schulen|éducation|enseignement|educación|onderwijs|istruzione)\b"#, "i"),
        ("public_sector", r#"\b(public sector|government|local authorities|councils|municipalities|federal agencies|öffentliche (hand|verwaltung|sektor)|kommunen|behörden|secteur public|collectivités|sector público|administraciones públicas|overheid|gemeenten|pubblica amministrazione)\b"#, "i"),
        ("energy_utilities", r#"\b(energy|utilities|oil and gas|renewables?|power generation|energie(wirtschaft|versorger)?|stadtwerke|énergie|energía|utilities sector|nutsbedrijven)\b"#, "i"),
        ("nonprofit", r#"\b(non-?profits?|not-for-profits?|charities|ngos?|associations|vereine|verbände|associations loi|ong|fundaciones|stichtingen|goede doelen)\b"#, "i"),
        ("automotive", r#"\b(automotive|car dealers(hips)?|vehicle manufacturers|oems?|automobil\w*|kfz|automobile|automoción|automotriz)\b"#, "i"),
        ("agriculture_food", r#"\b(agricultur\w*|farming|farms|food (and beverage|producers|industry|manufacturers)|f&b|landwirtschaft|lebensmittel\w*|agroalimentaire|agroalimentari[oa]|alimentación|voedingsmiddelen|agri-?food)\b"#, "i"),
        ("media_entertainment", r#"\b(media|publishers|publishing|entertainment|broadcast\w*|gaming|verlage|medien|médias|éditeurs|medios|editoriales|omroepen)\b"#, "i"),
    ]))
}

/// Customer sizes.
pub fn size_cues() -> &'static Vec<(&'static str, Regex)> {
    static V: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    V.get_or_init(|| compile(&[
        ("small", r#"\b(small (and (medium|mid)[- ]sized )?(business(es)?|companies|firms)|smbs?|smes?|start-?ups?|small teams|kmus?|kleine(n)? (und mittlere(n)? )?unternehmen|pme|tpe|pymes?|mkb|pmi|solopreneurs|independent (shops|practices|businesses))\b"#, "i"),
        ("mid_market", r#"\b(mid-?(sized|size|market)|medium-?sized (businesses|companies)|mittelstand|mittelständische|mittlere(n)? unternehmen|eti|medianas empresas|middelgrote)\b"#, "i"),
        ("enterprise", r#"\b(enterprises?|large (companies|organi[sz]ations|corporations|businesses)|fortune (500|100)|global brands|multinationals?|konzerne?|großunternehmen|grands comptes|grandes (entreprises|empresas)|grote ondernemingen|blue-?chip)\b"#, "i"),
        ("consumers", r#"\b(homeowners|families|individuals|private (clients|customers|individuals)|consumers|patients|guests|travell?ers|shoppers|privatkunden|privatpersonen|particuliers|particulares|privés|particulieren|privati)\b"#, "i"),
        ("public_bodies", r#"\b(public sector|government (agencies|bodies|departments)|local authorities|councils|municipalities|public bodies|öffentliche auftraggeber|kommunen|behörden|collectivités|administraciones públicas|overheden|gemeenten|enti pubblici)\b"#, "i"),
    ]))
}

/// A line that talks about who the company serves.
pub fn serve_context() -> &'static Regex {
    jre!(r#"\b(serv(e|es|ing)|industr(y|ies)|sectors?|clients?|customers?|for (the )?|trusted by|we work with|work(ing)? with|partner(s|ing)? (with|to)|specialists? (in|for)|branchen?|für (die )?|kunden|secteurs?|pour (les )?|clients|sectores|para (el |la |los |las )?|klanten|voor (de )?|settori|per (il |la |le |i )?)\b"#, "i")
}

pub fn audience_b2b() -> &'static Regex {
    jre!(r#"\b(b2b|for (your )?(business(es)?|companies|teams|organi[sz]ations|enterprises)|our (business )?clients|business customers|request a (quote|demo)|book a demo|für unternehmen|geschäftskunden|firmenkunden|pour les (entreprises|professionnels)|para empresas|voor bedrijven|zakelijke klanten|per le aziende|enterprise customers)\b"#, "i")
}

pub fn audience_b2c() -> &'static Regex {
    jre!(r#"\b(b2c|homeowners|for you and your family|families|patients|guests|shop now|add to (cart|basket|bag)|free (shipping|delivery)|privatkunden|für zuhause|particuliers|pour vous|particulares|voor thuis|consumers|book (a|your) (room|table|appointment|stay)|private (clients|customers))\b"#, "i")
}

/// A line that says the company holds a certification.
pub fn hold_cue() -> &'static Regex {
    jre!(r#"\b(certified|certification|certificate|accredited|accreditation|compliant|zertifiziert|zertifikat|zertifizierung|akkreditiert|certifiée?s?|certificat|certificación|certificado|certificaat|gecertificeerd|certificazione|certificata|we (are|hold|have|maintain)|our|nous sommes|wir sind|somos|holds?)\b"#, "i")
}

/// A line that says the company helps others get certified.
pub fn service_cue() -> &'static Regex {
    jre!(r#"\b(help(s|ing)? (you|your|clients|companies|organi[sz]ations)|we (support|guide|prepare)|consult(ing|ancy)? (for|on)|readiness|gap analysis|audit preparation|get (you )?certified|achieve (your )?(iso|certification|soc)|implement(ing|ation of)? (iso|soc)|beratung zur|accompagnement|consultoría|unterstützen sie|training courses?)\b"#, "i")
}

/// Words that say where they sell.
pub fn market_cue() -> &'static Regex {
    jre!(r#"\b(across|throughout|nationwide|worldwide|globally|global|international(ly)?|in (over|more than) \d+ countries|serv(e|es|ing)|deliver(ing|y)? (to|in|across)|ship(ping)? to|clients in|customers in|markets?|bundesweit|deutschlandweit|europaweit|weltweit|in ganz|international tätig|dans toute la|partout en|en toda|en todo el|in heel|in tutta|in tutto il|landesweit|à l'international|a nivel (nacional|internacional))\b"#, "i")
}

/// Headings that never name a product or service.
pub fn generic_heading() -> &'static Regex {
    jre!(r#"^(home|menu|contact( us)?|about( us)?|our (services|products|solutions|team|story|clients|mission|values)|services|products|solutions|news|blog|latest news|follow us|get in touch|why (choose )?us|testimonials?|faqs?|careers|jobs|login|sign ?in|sign ?up|search|cart|newsletter|subscribe|privacy|cookies?|legal|impressum|kontakt|leistungen|produkte|lösungen|über uns|nos services|produits|servicios|productos|diensten|read more|learn more|more|mehr|en savoir plus|leer más|meer|what we do|how it works|our approach|overview|features|pricing|resources|support|help|share|related.*|categories|quick links|explore|discover|welcome.*|hello.*|.*\?)$"#, "i")
}

/// Certifications a company can hold: (name, pattern).
pub fn certifications() -> &'static Vec<(String, Regex)> {
    static V: OnceLock<Vec<(String, Regex)>> = OnceLock::new();
    V.get_or_init(|| {
        let mut v: Vec<(String, Regex)> = ["9001", "14001", "27001", "45001", "13485", "22000", "50001", "27701", "20000-1", "22301", "17025", "37001", "27017", "27018", "3834", "15189", "22716"]
            .iter()
            .map(|n| (format!("ISO {}", n.replacen("-1", "", 1)), js::regex(&format!(r"\b(?:DIN\s+)?(?:EN\s+)?ISO(?:\s*/\s*IEC)?[\s-]*{}\b", n.replacen("-1", "(?:-1)?", 1)), "i")))
            .collect();
        for (name, src, flags) in [
            ("SOC 2", r#"\bSOC[\s-]?2\b"#, "i"),
            ("SOC 1", r#"\bSOC[\s-]?1\b"#, "i"),
            ("PCI DSS", r#"\bPCI[\s-]?DSS\b"#, "i"),
            ("HITRUST", r#"\bHITRUST\b"#, "i"),
            ("Cyber Essentials Plus", r#"\bCyber Essentials Plus\b"#, "i"),
            ("Cyber Essentials", r#"\bCyber Essentials\b(?! Plus)"#, "i"),
            ("B Corp", r#"\b(certified B ?Corp(oration)?|B ?Corp(oration)? certified|B Corp™?|B Corporation)\b"#, "i"),
            ("IATF 16949", r#"\bIATF\s*16949\b"#, "i"),
            ("AS9100", r#"\bAS\s*9100\b"#, "i"),
            ("TISAX", r#"\bTISAX\b"#, "i"),
            ("ISAE 3402", r#"\bISAE\s*3402\b"#, "i"),
            ("FSC", r#"\bFSC®?\s*(certified|zertifiziert|certifié|C\d{5,6})\b|\bFSC[- ]certified\b"#, "i"),
            ("PEFC", r#"\bPEFC\b"#, "i"),
            ("BRCGS", r#"\bBRC(GS)?\b"#, ""),
            ("IFS", r#"\bIFS (Food|Logistics|Broker|HPC)\b"#, "i"),
            ("GMP", r#"\b(c?GMP[- ](certified|compliant|zertifiziert)|GMP certification)\b"#, "i"),
            ("CMMI", r#"\bCMMI\b"#, ""),
            ("Investors in People", r#"\bInvestors in People\b"#, "i"),
            ("CHAS", r#"\bCHAS\b"#, ""),
            ("SafeContractor", r#"\bSafe ?Contractor\b"#, "i"),
            ("Constructionline", r#"\bConstructionline\b"#, "i"),
            ("Fairtrade", r#"\bFair ?trade\b(?= (certified|zertifiziert|certifié|labell?ed))"#, "i"),
            ("EMAS", r#"\bEMAS\b"#, ""),
            ("UKAS accredited", r#"\bUKAS[- ]accredited\b"#, "i"),
            ("Joint Commission", r#"\bJoint Commission (accredited|accreditation)\b"#, "i"),
            ("HACCP", r#"\bHACCP\b"#, ""),
            ("Great Place to Work", r#"\bGreat Place to Work®?\s*(certified|zertifiziert)\b"#, "i"),
        ] {
            v.push((name.to_string(), js::regex(src, flags)));
        }
        v
    })
}

/// Regions: (name, pattern).
pub fn regions() -> &'static Vec<(&'static str, Regex)> {
    static V: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    V.get_or_init(|| compile(&[
        ("Worldwide", r#"\b(worldwide|globally|weltweit|dans le monde entier|en todo el mundo|wereldwijd|in tutto il mondo|in (over|more than) \d+ countries|in über \d+ ländern|dans plus de \d+ pays|en más de \d+ países)\b"#, "i"),
        ("Europe", r#"\b(europe|european|europa|europaweit|européen|europeo)\b"#, "i"),
        ("North America", r#"\bnorth america\b"#, "i"),
        ("EMEA", r#"\bEMEA\b"#, ""),
        ("DACH", r#"\bDACH\b"#, ""),
        ("Nordics", r#"\b(nordics|nordic countries|scandinavia|norden)\b"#, "i"),
        ("Asia Pacific", r#"\b(asia[- ]pacific|apac)\b"#, "i"),
        ("Latin America", r#"\b(latin america|latam|latinoamérica|américa latina)\b"#, "i"),
        ("Middle East", r#"\bmiddle east\b"#, "i"),
        ("Africa", r#"\bafrica\b"#, "i"),
    ]))
}

/// Countries by English and own names; the value is the English name.
pub fn countries() -> &'static Vec<(&'static str, Regex)> {
    static V: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    V.get_or_init(|| {
        [
            ("United States", r#"united states|usa|u\.s\.a?\.|america(?! latina)|nationwide in the us"#),
            ("United Kingdom", r#"united kingdom|\buk\b|great britain|britain|uk-wide|england|scotland|wales"#),
            ("Ireland", r#"ireland|irland|irlande|irlanda|ierland"#),
            ("Germany", r#"germany|deutschland|allemagne|alemania|duitsland|germania|bundesweit|deutschlandweit"#),
            ("Austria", r#"austria|österreich|autriche|oostenrijk"#),
            ("Switzerland", r#"switzerland|schweiz|suisse|suiza|zwitserland|svizzera"#),
            ("France", r#"france|frankreich|francia|frankrijk"#),
            ("Spain", r#"spain|spanien|espagne|españa|spanje|spagna"#),
            ("Portugal", r#"portugal|portogallo"#),
            ("Italy", r#"italy|italien|italie|italia|italië"#),
            ("Netherlands", r#"netherlands|niederlande|pays-bas|países bajos|nederland|paesi bassi|holland"#),
            ("Belgium", r#"belgium|belgien|belgique|bélgica|belgië|belgio"#),
            ("Luxembourg", r#"luxembourg|luxemburg"#),
            ("Denmark", r#"denmark|dänemark|danemark|dinamarca|denemarken|danmark"#),
            ("Sweden", r#"sweden|schweden|suède|suecia|zweden|sverige"#),
            ("Norway", r#"norway|norwegen|norvège|noruega|noorwegen|norge"#),
            ("Finland", r#"finland|finnland|finlande|finlandia|suomi"#),
            ("Poland", r#"poland|polen|pologne|polonia"#),
            ("Czech Republic", r#"czech republic|czechia|tschechien"#),
            ("Greece", r#"greece|griechenland|grèce|grecia"#),
            ("Turkey", r#"turkey|türkei|turquie|turquía"#),
            ("Canada", r#"canada|kanada"#),
            ("Mexico", r#"mexico|méxico|mexiko|mexique"#),
            ("Brazil", r#"brazil|brasil|brasilien|brésil"#),
            ("Argentina", r#"argentina|argentinien"#),
            ("Chile", r#"chile"#),
            ("Colombia", r#"colombia|kolumbien"#),
            ("Peru", r#"peru|perú"#),
            ("Australia", r#"australia|australien|australie"#),
            ("New Zealand", r#"new zealand|neuseeland"#),
            ("Japan", r#"japan|japon|japón|giappone|日本"#),
            ("China", r#"china|chine|中国"#),
            ("India", r#"india|indien|inde"#),
            ("Singapore", r#"singapore|singapur|singapour"#),
            ("South Africa", r#"south africa|südafrika|afrique du sud|sudáfrica"#),
            ("Kenya", r#"kenya|kenia"#),
            ("Nigeria", r#"nigeria"#),
            ("United Arab Emirates", r#"united arab emirates|uae|dubai|abu dhabi"#),
            ("Saudi Arabia", r#"saudi arabia|saudi-arabien|arabie saoudite"#),
            ("Israel", r#"israel"#),
            ("Philippines", r#"philippines|philippinen|filipinas"#),
            ("Malaysia", r#"malaysia"#),
            ("Indonesia", r#"indonesia|indonesien"#),
            ("South Korea", r#"south korea|korea|südkorea|corée du sud"#),
        ]
        .iter()
        .map(|(n, s)| (*n, js::regex(&format!(r"(^|[^\p{{L}}])({s})(?=$|[^\p{{L}}])"), "iu")))
        .collect()
    })
}
