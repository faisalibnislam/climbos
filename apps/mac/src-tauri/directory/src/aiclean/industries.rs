//! directory-clean/industries.ts: industry text the import couldn't match to the standard list, once per distinct
//! value: German, French and Spanish names of common industries, then the parts of a combined value ("Software & IT
//! Services") each matched on its own. What these can't place goes to e5 (models.rs).

use std::sync::OnceLock;

use super::text::{distinct, fold, owned, PhraseMatcher};
use crate::clean::industries::standard_industry;
use crate::clean::js::{len16, trim};
use crate::clean::tables::static_re;

// Folded words -> standard industry. German compounds match inside words (stems).
const WORDS: &[(&str, &str)] = &[
    ("maschinenbau", "Industrial Machinery Manufacturing"), ("construction mecanique", "Industrial Machinery Manufacturing"),
    ("maquinaria", "Industrial Machinery Manufacturing"), ("automobilindustrie", "Motor Vehicle Manufacturing"),
    ("automobile", "Motor Vehicle Manufacturing"), ("automocion", "Motor Vehicle Manufacturing"), ("automotriz", "Motor Vehicle Manufacturing"),
    ("automobil", "Motor Vehicle Manufacturing"), ("automobilzulieferer", "Motor Vehicle Parts Manufacturing"),
    ("equipementier automobile", "Motor Vehicle Parts Manufacturing"), ("autopartes", "Motor Vehicle Parts Manufacturing"),
    ("bauwesen", "Construction"), ("bauindustrie", "Construction"), ("baugewerbe", "Construction"), ("batiment", "Construction"),
    ("btp", "Construction"), ("construccion", "Construction"), ("bau", "Construction"), ("einzelhandel", "Retail"), ("commerce de detail", "Retail"),
    ("grande distribution", "Retail"), ("comercio minorista", "Retail"), ("venta al por menor", "Retail"), ("commerce", "Retail"),
    ("grosshandel", "Wholesale"), ("commerce de gros", "Wholesale"), ("negoce", "Wholesale"), ("comercio mayorista", "Wholesale"),
    ("venta al por mayor", "Wholesale"), ("distribucion", "Wholesale"), ("gesundheitswesen", "Hospitals and Health Care"),
    ("krankenhaus", "Hospitals and Health Care"), ("klinik", "Hospitals and Health Care"), ("sante", "Hospitals and Health Care"),
    ("hopital", "Hospitals and Health Care"), ("salud", "Hospitals and Health Care"), ("sanidad", "Hospitals and Health Care"),
    ("hospital", "Hospitals and Health Care"), ("arztpraxis", "Medical Practices"), ("cabinet medical", "Medical Practices"),
    ("clinica", "Medical Practices"), ("zahnarztpraxis", "Dentists"), ("cabinet dentaire", "Dentists"), ("clinica dental", "Dentists"),
    ("finanzdienstleistungen", "Financial Services"), ("finanzdienstleister", "Financial Services"), ("services financiers", "Financial Services"),
    ("servicios financieros", "Financial Services"), ("finanzas", "Financial Services"), ("finance", "Financial Services"), ("bank", "Banking"),
    ("banken", "Banking"), ("banque", "Banking"), ("banca", "Banking"), ("bancos", "Banking"), ("sparkasse", "Banking"),
    ("versicherung", "Insurance"), ("versicherungen", "Insurance"), ("assurance", "Insurance"), ("assurances", "Insurance"), ("seguros", "Insurance"),
    ("aseguradora", "Insurance"), ("immobilien", "Real Estate"), ("immobilier", "Real Estate"), ("inmobiliaria", "Real Estate"),
    ("bienes raices", "Real Estate"), ("inmobiliario", "Real Estate"), ("logistik", "Transportation, Logistics, Supply Chain and Storage"),
    ("logistique", "Transportation, Logistics, Supply Chain and Storage"), ("logistica", "Transportation, Logistics, Supply Chain and Storage"),
    ("spedition", "Truck Transportation"), ("transporte por carretera", "Truck Transportation"), ("transport routier", "Truck Transportation"),
    ("transport", "Transportation, Logistics, Supply Chain and Storage"), ("transporte", "Transportation, Logistics, Supply Chain and Storage"),
    ("transports", "Transportation, Logistics, Supply Chain and Storage"), ("telekommunikation", "Telecommunications"),
    ("telecommunications", "Telecommunications"), ("telecomunicaciones", "Telecommunications"),
    ("unternehmensberatung", "Business Consulting and Services"), ("beratung", "Business Consulting and Services"),
    ("conseil", "Business Consulting and Services"), ("conseil en management", "Business Consulting and Services"),
    ("consultoria", "Business Consulting and Services"), ("asesoria", "Business Consulting and Services"),
    ("consulting", "Business Consulting and Services"), ("rechtsanwaltskanzlei", "Law Practice"), ("kanzlei", "Law Practice"),
    ("cabinet d'avocats", "Law Practice"), ("despacho de abogados", "Law Practice"), ("bufete", "Law Practice"), ("avocats", "Law Practice"),
    ("abogados", "Law Practice"), ("steuerberatung", "Accounting"), ("wirtschaftsprufung", "Accounting"), ("expertise comptable", "Accounting"),
    ("comptabilite", "Accounting"), ("contabilidad", "Accounting"), ("auditoria", "Accounting"), ("bildung", "Education"),
    ("bildungswesen", "Education"), ("education", "Education"), ("enseignement", "Education"), ("educacion", "Education"),
    ("formation", "Professional Training and Coaching"), ("formacion", "Professional Training and Coaching"),
    ("weiterbildung", "Professional Training and Coaching"), ("hochschule", "Higher Education"), ("universitat", "Higher Education"),
    ("universite", "Higher Education"), ("enseignement superieur", "Higher Education"), ("universidad", "Higher Education"),
    ("educacion superior", "Higher Education"), ("schule", "Primary and Secondary Education"), ("ecole", "Primary and Secondary Education"),
    ("colegio", "Primary and Secondary Education"), ("lebensmittel", "Food and Beverage Manufacturing"),
    ("lebensmittelindustrie", "Food and Beverage Manufacturing"), ("nahrungsmittel", "Food and Beverage Manufacturing"),
    ("agroalimentaire", "Food and Beverage Manufacturing"), ("industrie agroalimentaire", "Food and Beverage Manufacturing"),
    ("alimentacion", "Food and Beverage Manufacturing"), ("alimentos", "Food and Beverage Manufacturing"),
    ("alimentaire", "Food and Beverage Manufacturing"), ("gastronomie", "Restaurants"), ("restauration", "Restaurants"),
    ("restaurantes", "Restaurants"), ("restaurant", "Restaurants"), ("hosteleria", "Hospitality"), ("hotellerie", "Hospitality"),
    ("hotellerie-restauration", "Hospitality"), ("hotel", "Hospitality"), ("hoteles", "Hospitality"), ("pharma", "Pharmaceutical Manufacturing"),
    ("pharmazie", "Pharmaceutical Manufacturing"), ("pharmaindustrie", "Pharmaceutical Manufacturing"),
    ("pharmaceutique", "Pharmaceutical Manufacturing"), ("industrie pharmaceutique", "Pharmaceutical Manufacturing"),
    ("farmaceutica", "Pharmaceutical Manufacturing"), ("farmaceutico", "Pharmaceutical Manufacturing"), ("biotechnologie", "Biotechnology Research"),
    ("biotecnologia", "Biotechnology Research"), ("medizintechnik", "Medical Equipment Manufacturing"),
    ("dispositifs medicaux", "Medical Equipment Manufacturing"), ("tecnologia medica", "Medical Equipment Manufacturing"),
    ("dispositivos medicos", "Medical Equipment Manufacturing"), ("energie", "Utilities"), ("energieversorgung", "Utilities"),
    ("energia", "Utilities"), ("stadtwerke", "Utilities"), ("erneuerbare energien", "Renewable Energy Power Generation"),
    ("energies renouvelables", "Renewable Energy Power Generation"), ("energias renovables", "Renewable Energy Power Generation"),
    ("solarenergie", "Renewable Energy Power Generation"), ("photovoltaik", "Renewable Energy Power Generation"),
    ("software", "Software Development"), ("softwareentwicklung", "Software Development"), ("logiciel", "Software Development"),
    ("logiciels", "Software Development"), ("editeur de logiciels", "Software Development"), ("edition de logiciels", "Software Development"),
    ("desarrollo de software", "Software Development"), ("it-dienstleistungen", "IT Services and IT Consulting"),
    ("it-beratung", "IT Services and IT Consulting"), ("edv", "IT Services and IT Consulting"),
    ("services informatiques", "IT Services and IT Consulting"), ("informatique", "IT Services and IT Consulting"),
    ("esn", "IT Services and IT Consulting"), ("ssii", "IT Services and IT Consulting"), ("servicios informaticos", "IT Services and IT Consulting"),
    ("servicios de ti", "IT Services and IT Consulting"), ("informatica", "IT Services and IT Consulting"),
    ("tecnologias de la informacion", "IT Services and IT Consulting"), ("informationstechnologie", "IT Services and IT Consulting"),
    ("werbung", "Advertising Services"), ("werbeagentur", "Advertising Services"), ("publicite", "Advertising Services"),
    ("agence de publicite", "Advertising Services"), ("publicidad", "Advertising Services"), ("agencia de publicidad", "Advertising Services"),
    ("landwirtschaft", "Farming"), ("agriculture", "Farming"), ("agricultura", "Farming"), ("agrar", "Farming"), ("chemie", "Chemical Manufacturing"),
    ("chemische industrie", "Chemical Manufacturing"), ("chimie", "Chemical Manufacturing"), ("quimica", "Chemical Manufacturing"),
    ("industria quimica", "Chemical Manufacturing"), ("textil", "Textile Manufacturing"), ("textilindustrie", "Textile Manufacturing"),
    ("textile", "Textile Manufacturing"), ("mode", "Retail Apparel and Fashion"), ("moda", "Retail Apparel and Fashion"),
    ("bekleidung", "Apparel Manufacturing"), ("habillement", "Apparel Manufacturing"), ("confeccion", "Apparel Manufacturing"),
    ("tourismus", "Travel Arrangements"), ("tourisme", "Travel Arrangements"), ("turismo", "Travel Arrangements"),
    ("reiseburo", "Travel Arrangements"), ("agence de voyages", "Travel Arrangements"), ("agencia de viajes", "Travel Arrangements"),
    ("medien", "Media"), ("medias", "Media"), ("medios", "Media"), ("medios de comunicacion", "Media"), ("presse", "Newspaper Publishing"),
    ("verlag", "Book and Periodical Publishing"), ("verlagswesen", "Book and Periodical Publishing"), ("edition", "Book and Periodical Publishing"),
    ("editorial", "Book and Periodical Publishing"), ("offentliche verwaltung", "Government Administration"),
    ("administration publique", "Government Administration"), ("administracion publica", "Government Administration"),
    ("behorde", "Government Administration"), ("sector publico", "Government Administration"), ("secteur public", "Government Administration"),
    ("gemeinnutzig", "Non-profit Organizations"), ("verein", "Non-profit Organizations"), ("association", "Non-profit Organizations"),
    ("ong", "Non-profit Organizations"), ("sin animo de lucro", "Non-profit Organizations"), ("fundacion", "Non-profit Organizations"),
    ("stiftung", "Non-profit Organizations"), ("architektur", "Architecture and Planning"), ("architekturburo", "Architecture and Planning"),
    ("architecture", "Architecture and Planning"), ("arquitectura", "Architecture and Planning"), ("ingenieurburo", "Engineering Services"),
    ("ingenierie", "Engineering Services"), ("bureau d'etudes", "Engineering Services"), ("ingenieria", "Engineering Services"),
    ("personaldienstleistung", "Staffing and Recruiting"), ("personalvermittlung", "Staffing and Recruiting"),
    ("zeitarbeit", "Staffing and Recruiting"), ("recrutement", "Staffing and Recruiting"), ("interim", "Staffing and Recruiting"),
    ("seleccion de personal", "Staffing and Recruiting"), ("empresa de trabajo temporal", "Staffing and Recruiting"),
    ("reclutamiento", "Staffing and Recruiting"), ("luftfahrt", "Airlines and Aviation"),
    ("aeronautique", "Aviation and Aerospace Component Manufacturing"), ("aeroespacial", "Aviation and Aerospace Component Manufacturing"),
    ("aviacion", "Airlines and Aviation"), ("luft- und raumfahrt", "Aviation and Aerospace Component Manufacturing"),
    ("elektrotechnik", "Electrical Equipment Manufacturing"), ("elektronik", "Appliances, Electrical, and Electronics Manufacturing"),
    ("electronique", "Appliances, Electrical, and Electronics Manufacturing"),
    ("electronica", "Appliances, Electrical, and Electronics Manufacturing"), ("kunststoff", "Plastics Manufacturing"),
    ("plasturgie", "Plastics Manufacturing"), ("plasticos", "Plastics Manufacturing"), ("metallindustrie", "Primary Metal Manufacturing"),
    ("metallurgie", "Primary Metal Manufacturing"), ("metalurgia", "Primary Metal Manufacturing"), ("stahl", "Primary Metal Manufacturing"),
    ("verpackung", "Packaging and Containers Manufacturing"), ("emballage", "Packaging and Containers Manufacturing"),
    ("embalaje", "Packaging and Containers Manufacturing"), ("mobel", "Furniture and Home Furnishings Manufacturing"),
    ("ameublement", "Furniture and Home Furnishings Manufacturing"), ("muebles", "Furniture and Home Furnishings Manufacturing"),
    ("industrie", "Manufacturing"), ("industria", "Manufacturing"), ("fertigung", "Manufacturing"), ("produktion", "Manufacturing"),
    ("fabricacion", "Manufacturing"), ("handwerk", "Specialty Trade Contractors"), ("artisanat", "Specialty Trade Contractors"),
    ("sanitar", "Specialty Trade Contractors"), ("heizung", "Specialty Trade Contractors"), ("plomberie", "Specialty Trade Contractors"),
    ("fontaneria", "Specialty Trade Contractors"), ("entsorgung", "Waste Collection"), ("abfallwirtschaft", "Waste Collection"),
    ("gestion des dechets", "Waste Collection"), ("gestion de residuos", "Waste Collection"), ("sicherheitsdienst", "Security and Investigations"),
    ("securite privee", "Security and Investigations"), ("seguridad privada", "Security and Investigations"), ("veranstaltungen", "Events Services"),
    ("evenementiel", "Events Services"), ("eventos", "Events Services"), ("ubersetzung", "Translation and Localization"),
    ("traduction", "Translation and Localization"), ("traduccion", "Translation and Localization"), ("tierarzt", "Veterinary Services"),
    ("veterinaire", "Veterinary Services"), ("veterinaria", "Veterinary Services"), ("apotheke", "Pharmacies"), ("pharmacie", "Pharmacies"),
    ("farmacia", "Pharmacies"), ("bergbau", "Mining"), ("mines", "Mining"), ("mineria", "Mining"), ("ol und gas", "Oil and Gas"),
    ("erdol", "Oil and Gas"), ("petrole et gaz", "Oil and Gas"), ("petroleo y gas", "Oil and Gas"), ("schifffahrt", "Maritime Transportation"),
    ("transport maritime", "Maritime Transportation"), ("transporte maritimo", "Maritime Transportation"),
    ("kfz-werkstatt", "Automotive Repair and Maintenance"), ("garage automobile", "Automotive Repair and Maintenance"),
    ("taller mecanico", "Automotive Repair and Maintenance"), ("autohaus", "Retail Motor Vehicles"),
    ("concessionnaire automobile", "Retail Motor Vehicles"), ("concesionario", "Retail Motor Vehicles"), ("lebensmittelhandel", "Retail Groceries"),
    ("supermarche", "Retail Groceries"), ("supermercado", "Retail Groceries"), ("brauerei", "Breweries"), ("brasserie", "Breweries"),
    ("cerveceria", "Breweries"), ("weingut", "Wineries"), ("domaine viticole", "Wineries"), ("bodega", "Wineries"), ("vin", "Wineries"),
    ("vino", "Wineries"), ("fitness", "Wellness and Fitness Services"), ("gimnasio", "Wellness and Fitness Services"),
    ("salle de sport", "Wellness and Fitness Services"), ("kosmetik", "Personal Care Product Manufacturing"),
    ("cosmetique", "Personal Care Product Manufacturing"), ("cosmetica", "Personal Care Product Manufacturing"),
    ("cosmeticos", "Personal Care Product Manufacturing"),
];
const STEMS: &[(&str, &str)] = &[
    ("maschinenbau", "Industrial Machinery Manufacturing"), ("versicherung", "Insurance"), ("immobilien", "Real Estate"),
    ("logistik", "Transportation, Logistics, Supply Chain and Storage"), ("beratung", "Business Consulting and Services"),
    ("kanzlei", "Law Practice"), ("software", "Software Development"), ("werbeagentur", "Advertising Services"),
    ("lebensmittel", "Food and Beverage Manufacturing"), ("gesundheit", "Hospitals and Health Care"), ("einzelhandel", "Retail"),
    ("grosshandel", "Wholesale"), ("bauunternehm", "Construction"), ("elektrotechn", "Electrical Equipment Manufacturing"),
    ("medizintechn", "Medical Equipment Manufacturing"), ("personalvermittl", "Staffing and Recruiting"),
];

fn matcher() -> &'static PhraseMatcher<&'static str> {
    static M: OnceLock<PhraseMatcher<&'static str>> = OnceLock::new();
    M.get_or_init(|| PhraseMatcher::new(owned(WORDS), owned(STEMS)))
}

/// The standard industry the rules give an industry text the import couldn't match.
#[derive(Clone, Debug, PartialEq)]
pub struct IndustryRuling {
    pub industry: String,
    pub confidence: f64,
    pub reason: String,
}

/// industryByRules(): None when the rules can't place it.
pub fn industry_by_rules(raw: &str) -> Option<IndustryRuling> {
    let r = |industry: &str, confidence: f64, reason: String| Some(IndustryRuling { industry: industry.to_string(), confidence, reason });
    if let Some((name, _)) = standard_industry(Some(raw)) {
        if name != trim(raw) {
            return r(name, 0.97, "standard name".into());
        }
    }
    // The parts of a combined value, each matched on its own.
    let parts: Vec<&str> = static_re!(r"(?i)\s*(?:[&+,;/|]|\band\b|\bund\b|\bet\b|\by\b)\s*").split(raw).map(trim).filter(|p| len16(p) >= 2).collect();
    let by_part: Vec<&str> = if parts.len() > 1 { distinct(&parts.iter().filter_map(|p| standard_industry(Some(p)).map(|(n, _)| n)).collect::<Vec<_>>()) } else { vec![] };
    if by_part.len() == 1 {
        return r(by_part[0], 0.92, "every part means the same industry".into());
    }
    let hits = distinct(&matcher().hits(&fold(raw)).into_iter().map(|h| h.value).collect::<Vec<_>>());
    if hits.len() == 1 {
        return r(hits[0], 0.9, "industry name in another language".into());
    }
    if by_part.len() > 1 {
        return r(by_part[0], 0.7, format!("parts mean {}", by_part.join(" and ")));
    }
    if hits.len() > 1 {
        return r(hits[0], 0.7, format!("words for {}", hits.join(" and ")));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_word_is_a_standard_industry() {
        let names: Vec<&str> = crate::clean::tables::tables().industries.iter().map(|(n, _)| n.as_str()).collect();
        for (_, n) in WORDS.iter().chain(STEMS) {
            assert!(names.contains(n), "{n} isn't a standard industry");
        }
    }
}
