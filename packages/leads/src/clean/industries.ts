// One standard list of industries, modelled on LinkedIn's industry names
// (version 2), with the other ways files write them. Free text in an industry
// column maps to one entry ("SaaS", "Computer Software", "IT services" ->
// "Software Development" / "IT Services and IT Consulting"); the search
// filters use the same list.

/** [standard name, group, other spellings]. Matching ignores case, "&" vs "and", punctuation and plurals. */
const TABLE: [string, string, string[]][] = [
  // Technology and information
  ["Software Development", "Technology", ["software", "computer software", "saas", "software as a service", "software publishers", "enterprise software", "b2b software", "app development", "mobile apps", "apps", "software company", "software engineering", "developer tools", "fintech software", "martech", "adtech", "hr tech", "edtech software"]],
  ["IT Services and IT Consulting", "Technology", ["it services", "information technology and services", "information technology", "it consulting", "managed services", "msp", "managed service provider", "it", "tech services", "systems integration", "it support", "technology consulting", "outsourcing it"]],
  ["Computer and Network Security", "Technology", ["cybersecurity", "cyber security", "computer network security", "information security", "network security", "security software"]],
  ["Internet Publishing", "Technology", ["internet", "online media", "web publishing", "digital publishing"]],
  ["Technology, Information and Internet", "Technology", ["technology", "tech", "internet company", "information services", "high tech", "hi tech", "consumer internet"]],
  ["Computer Hardware Manufacturing", "Technology", ["computer hardware", "hardware", "computers", "electronics hardware"]],
  ["Semiconductor Manufacturing", "Technology", ["semiconductors", "semiconductor", "chips", "microelectronics"]],
  ["Computer Networking Products", "Technology", ["computer networking", "networking", "network equipment"]],
  ["Telecommunications", "Technology", ["telecom", "telecoms", "telecommunication", "wireless", "telecommunications services", "isp", "internet service provider", "mobile network"]],
  ["Data Infrastructure and Analytics", "Technology", ["data analytics", "analytics", "big data", "data", "business intelligence", "data science", "data services"]],
  ["Artificial Intelligence", "Technology", ["ai", "machine learning", "artificial intelligence", "generative ai", "deep learning"]],
  ["Blockchain Services", "Technology", ["blockchain", "crypto", "cryptocurrency", "web3", "defi", "nft"]],
  ["Computer Games", "Technology", ["video games", "gaming", "games", "game development", "computer games", "esports"]],
  ["Online and Mail Order Retail", "Retail", ["ecommerce", "e commerce", "online retail", "internet retail", "dtc", "direct to consumer", "d2c", "mail order", "online store", "online shop"]],
  // Business services
  ["Business Consulting and Services", "Professional Services", ["management consulting", "consulting", "business consulting", "consultancy", "strategy consulting", "business services", "professional services", "advisory"]],
  ["Advertising Services", "Professional Services", ["advertising", "ad agency", "advertising agency", "media buying", "advertising and marketing"]],
  ["Marketing Services", "Professional Services", ["marketing", "marketing and advertising", "digital marketing", "marketing agency", "seo", "seo agency", "social media marketing", "growth marketing", "content marketing", "email marketing", "performance marketing", "branding"]],
  ["Public Relations and Communications Services", "Professional Services", ["public relations", "pr", "pr agency", "communications", "public relations and communications"]],
  ["Market Research", "Professional Services", ["research", "market research", "consumer research", "survey research"]],
  ["Design Services", "Professional Services", ["design", "graphic design", "web design", "ux design", "branding agency", "creative agency", "design agency"]],
  ["Accounting", "Professional Services", ["accounting", "accountants", "cpa", "cpa firm", "bookkeeping", "tax preparation", "tax services", "audit", "auditing", "payroll services"]],
  ["Law Practice", "Professional Services", ["law firm", "law practice", "lawyers", "attorneys", "legal practice", "solicitors", "barristers"]],
  ["Legal Services", "Professional Services", ["legal", "legal services", "legal tech", "paralegal services", "court reporting"]],
  ["Staffing and Recruiting", "Professional Services", ["staffing", "recruiting", "recruitment", "staffing agency", "recruitment agency", "headhunting", "executive search", "talent acquisition", "employment agency", "temp agency"]],
  ["Human Resources Services", "Professional Services", ["human resources", "hr", "hr services", "peo", "employee benefits", "hr consulting"]],
  ["Outsourcing and Offshoring Consulting", "Professional Services", ["outsourcing", "offshoring", "bpo", "business process outsourcing", "call center", "contact center"]],
  ["Translation and Localization", "Professional Services", ["translation", "localization", "localisation", "interpreting"]],
  ["Architecture and Planning", "Professional Services", ["architecture", "architects", "urban planning", "architecture and planning", "architectural services"]],
  ["Engineering Services", "Professional Services", ["engineering", "civil engineering", "engineering services", "engineering consulting", "structural engineering", "mechanical engineering", "electrical engineering services"]],
  ["Environmental Services", "Professional Services", ["environmental", "environmental consulting", "environmental services", "sustainability", "esg consulting"]],
  ["Security and Investigations", "Professional Services", ["security services", "private security", "security guards", "investigations", "private investigation", "security and investigations"]],
  ["Events Services", "Professional Services", ["events", "event planning", "event management", "events services", "conferences", "trade shows", "weddings", "wedding planning"]],
  ["Photography", "Professional Services", ["photography", "photographers", "photo studio", "videography"]],
  ["Printing Services", "Professional Services", ["printing", "print", "commercial printing", "print shop", "signage", "sign shop"]],
  ["Facilities Services", "Professional Services", ["facilities", "facilities services", "facility management", "janitorial", "cleaning", "cleaning services", "commercial cleaning", "pest control", "landscaping", "lawn care"]],
  ["Administrative and Support Services", "Professional Services", ["administrative services", "virtual assistant", "office services", "business support"]],
  // Finance
  ["Financial Services", "Finance", ["financial services", "finance", "fintech", "financial", "payments", "payment processing", "lending", "loans", "credit", "consumer finance", "money transfer"]],
  ["Banking", "Finance", ["banking", "bank", "banks", "commercial banking", "retail banking", "credit union", "credit unions"]],
  ["Investment Banking", "Finance", ["investment banking", "m and a advisory", "mergers and acquisitions"]],
  ["Investment Management", "Finance", ["investment management", "asset management", "wealth management", "financial planning", "financial advisor", "financial advisors", "hedge fund", "hedge funds", "family office", "private wealth"]],
  ["Venture Capital and Private Equity Principals", "Finance", ["venture capital", "vc", "private equity", "pe", "venture capital and private equity", "angel investing", "investors"]],
  ["Capital Markets", "Finance", ["capital markets", "trading", "brokerage", "stock brokerage", "securities", "exchanges"]],
  ["Insurance", "Finance", ["insurance", "insurance agency", "insurance broker", "insurance brokerage", "insurtech", "life insurance", "health insurance", "property and casualty insurance", "reinsurance"]],
  ["Real Estate", "Real Estate", ["real estate", "realty", "realtor", "realtors", "real estate agency", "real estate brokerage", "property management", "commercial real estate", "residential real estate", "property", "properties", "proptech", "real estate investment"]],
  ["Leasing Non-residential Real Estate", "Real Estate", ["commercial leasing", "office leasing", "coworking", "co working", "coworking space"]],
  ["Mortgage Banking", "Finance", ["mortgage", "mortgages", "mortgage lending", "mortgage broker", "home loans"]],
  ["Accounting and Tax Software", "Technology", ["accounting software", "tax software"]],
  // Health
  ["Hospitals and Health Care", "Health", ["hospital and health care", "health care", "healthcare", "hospitals", "hospital", "health", "health system", "healthcare services", "healthtech", "digital health"]],
  ["Medical Practices", "Health", ["medical practice", "medical practices", "physicians", "doctors office", "clinic", "clinics", "primary care", "urgent care", "family medicine", "dermatology", "orthopedics", "pediatrics", "medical clinic"]],
  ["Dentists", "Health", ["dental", "dentist", "dentistry", "dental practice", "orthodontics", "orthodontist", "dental clinic"]],
  ["Mental Health Care", "Health", ["mental health", "mental health care", "behavioral health", "counseling", "counselling", "therapy", "psychology", "psychiatry", "addiction treatment"]],
  ["Physical, Occupational and Speech Therapists", "Health", ["physical therapy", "physiotherapy", "occupational therapy", "speech therapy", "rehabilitation", "chiropractic", "chiropractor"]],
  ["Alternative Medicine", "Health", ["alternative medicine", "acupuncture", "naturopathy", "holistic health", "massage therapy", "massage"]],
  ["Nursing Homes and Residential Care Facilities", "Health", ["nursing homes", "senior living", "assisted living", "elder care", "residential care", "long term care", "retirement homes"]],
  ["Home Health Care Services", "Health", ["home health care", "home care", "home health", "hospice", "in home care"]],
  ["Medical Equipment Manufacturing", "Health", ["medical devices", "medical device", "medical equipment", "medtech", "medical technology", "diagnostics"]],
  ["Pharmaceutical Manufacturing", "Health", ["pharmaceuticals", "pharmaceutical", "pharma", "drug manufacturing", "generic drugs"]],
  ["Biotechnology Research", "Health", ["biotechnology", "biotech", "life sciences", "biopharma", "genomics"]],
  ["Veterinary Services", "Health", ["veterinary", "veterinarian", "vet", "animal hospital", "pet care", "animal health"]],
  ["Optometrists", "Health", ["optometry", "optometrist", "eye care", "opticians", "optical"]],
  ["Pharmacies", "Health", ["pharmacy", "pharmacies", "drugstore", "chemist"]],
  ["Wellness and Fitness Services", "Health", ["health wellness and fitness", "wellness", "fitness", "gym", "gyms", "personal training", "yoga", "pilates", "health and wellness", "spa", "spas", "fitness center"]],
  ["Medical and Diagnostic Laboratories", "Health", ["laboratory", "laboratories", "lab", "diagnostic laboratory", "clinical laboratory"]],
  // Education
  ["Education", "Education", ["education", "educational services", "edtech", "education technology", "learning", "online learning", "e learning", "elearning", "tutoring", "test prep"]],
  ["Higher Education", "Education", ["higher education", "university", "universities", "college", "colleges", "community college"]],
  ["Primary and Secondary Education", "Education", ["primary secondary education", "primary and secondary education", "k 12", "k12", "schools", "school", "high school", "elementary school", "private school", "charter school", "school district"]],
  ["Education Administration Programs", "Education", ["education management", "education administration"]],
  ["Professional Training and Coaching", "Education", ["professional training", "training", "coaching", "professional training and coaching", "corporate training", "leadership development", "life coaching", "business coaching", "executive coaching"]],
  ["Child Day Care Services", "Education", ["child care", "childcare", "daycare", "day care", "preschool", "nursery", "early childhood education"]],
  // Construction, property, trades
  ["Construction", "Construction", ["construction", "general contractor", "general contracting", "contractors", "contractor", "builders", "building", "construction company", "commercial construction"]],
  ["Residential Building Construction", "Construction", ["home building", "home builders", "homebuilders", "residential construction", "custom homes", "remodeling", "home improvement", "renovation", "renovations", "kitchen and bath"]],
  ["Specialty Trade Contractors", "Construction", ["roofing", "roofers", "plumbing", "plumbers", "electrical", "electricians", "electrical contractor", "hvac", "heating and air", "heating and cooling", "air conditioning", "painting", "painters", "flooring", "concrete", "masonry", "drywall", "carpentry", "fencing", "solar installation", "insulation", "windows and doors", "garage doors", "handyman", "trades"]],
  ["Civil Engineering", "Construction", ["infrastructure", "civil construction", "road construction", "heavy civil"]],
  ["Building Materials", "Construction", ["building materials", "lumber", "construction materials", "cement", "concrete products"]],
  ["Interior Design", "Construction", ["interior design", "interior designers", "home staging", "decorating"]],
  // Manufacturing and industry
  ["Manufacturing", "Manufacturing", ["manufacturing", "manufacturer", "industrial manufacturing", "contract manufacturing", "fabrication", "metal fabrication", "machining", "cnc machining", "precision manufacturing"]],
  ["Industrial Machinery Manufacturing", "Manufacturing", ["industrial machinery", "machinery", "industrial automation", "automation", "industrial equipment", "mechanical or industrial engineering", "robotics"]],
  ["Motor Vehicle Manufacturing", "Manufacturing", ["automotive", "auto manufacturing", "car manufacturing", "vehicles", "electric vehicles", "ev"]],
  ["Motor Vehicle Parts Manufacturing", "Manufacturing", ["auto parts", "automotive parts", "car parts"]],
  ["Aviation and Aerospace Component Manufacturing", "Manufacturing", ["aerospace", "aviation and aerospace", "aviation", "aircraft", "space", "drones", "defense and space", "defense"]],
  ["Chemical Manufacturing", "Manufacturing", ["chemicals", "chemical", "specialty chemicals", "plastics", "plastic"]],
  ["Electrical Equipment Manufacturing", "Manufacturing", ["electrical equipment", "electrical manufacturing", "electrical and electronic manufacturing", "electronics", "consumer electronics", "electronic components"]],
  ["Appliances, Electrical, and Electronics Manufacturing", "Manufacturing", ["appliances", "home appliances"]],
  ["Packaging and Containers Manufacturing", "Manufacturing", ["packaging", "packaging and containers", "containers"]],
  ["Paper and Forest Product Manufacturing", "Manufacturing", ["paper", "paper and forest products", "forest products", "pulp and paper"]],
  ["Textile Manufacturing", "Manufacturing", ["textiles", "textile", "fabrics"]],
  ["Furniture and Home Furnishings Manufacturing", "Manufacturing", ["furniture", "home furnishings", "furnishings", "cabinetry", "cabinets", "mattresses"]],
  ["Plastics Manufacturing", "Manufacturing", ["plastics manufacturing", "injection molding", "plastic products"]],
  ["Glass, Ceramics and Concrete Manufacturing", "Manufacturing", ["glass", "ceramics", "glass ceramics and concrete"]],
  ["Primary Metal Manufacturing", "Manufacturing", ["metals", "steel", "aluminum", "aluminium", "mining and metals", "metal", "foundry"]],
  ["Food and Beverage Manufacturing", "Consumer", ["food production", "food and beverages", "food and beverage", "food manufacturing", "beverages", "beverage", "food processing", "food", "snacks", "bakery products", "dairy", "meat processing", "confectionery"]],
  ["Breweries", "Consumer", ["brewery", "breweries", "brewing", "craft beer", "beer"]],
  ["Wineries", "Consumer", ["winery", "wineries", "wine", "wine and spirits", "vineyard", "vineyards"]],
  ["Distilleries", "Consumer", ["distillery", "distilleries", "spirits", "liquor"]],
  ["Tobacco Manufacturing", "Consumer", ["tobacco", "vape", "vaping", "cannabis", "hemp", "cbd", "dispensary"]],
  ["Personal Care Product Manufacturing", "Consumer", ["cosmetics", "beauty products", "skincare", "skin care", "personal care", "beauty", "fragrance"]],
  ["Apparel Manufacturing", "Consumer", ["apparel", "apparel and fashion", "fashion", "clothing", "garments", "footwear", "shoes", "accessories", "jewelry", "jewellery", "luxury goods and jewelry", "luxury goods"]],
  ["Sporting Goods Manufacturing", "Consumer", ["sporting goods", "sports equipment", "outdoor gear", "bicycles"]],
  ["Consumer Goods", "Consumer", ["consumer goods", "consumer products", "cpg", "fmcg", "consumer packaged goods", "household products"]],
  ["Toy Manufacturing", "Consumer", ["toys", "games and toys"]],
  // Retail and wholesale
  ["Retail", "Retail", ["retail", "retailer", "retail store", "stores", "shops", "shop", "boutique", "convenience stores", "department stores", "specialty retail"]],
  ["Retail Groceries", "Retail", ["grocery", "groceries", "supermarket", "supermarkets", "food retail", "grocery store"]],
  ["Retail Apparel and Fashion", "Retail", ["clothing store", "fashion retail", "apparel retail"]],
  ["Retail Motor Vehicles", "Retail", ["car dealership", "auto dealership", "dealership", "car dealer", "auto dealer", "automotive dealers", "motorcycle dealer"]],
  ["Retail Furniture and Home Furnishings", "Retail", ["furniture store", "home decor", "home goods"]],
  ["Retail Health and Personal Care Products", "Retail", ["beauty store", "health store", "supplements", "vitamins", "nutrition"]],
  ["Retail Luxury Goods and Jewelry", "Retail", ["jewelry store", "jewellers", "watches"]],
  ["Retail Office Equipment", "Retail", ["office supplies", "office equipment"]],
  ["Wholesale", "Wholesale", ["wholesale", "wholesaler", "distribution", "distributor", "distributors", "wholesale trade", "import and export", "import export", "trading company"]],
  ["Wholesale Building Materials", "Wholesale", ["building supply", "building supplies"]],
  ["Wholesale Food and Beverage", "Wholesale", ["food distribution", "foodservice distribution", "beverage distribution"]],
  // Hospitality, leisure, media
  ["Restaurants", "Hospitality", ["restaurant", "restaurants", "cafe", "cafes", "coffee shop", "coffee", "bar", "bars", "pub", "pubs", "fast food", "catering", "food service", "food and beverage services", "bakery", "pizzeria", "food truck"]],
  ["Hospitality", "Hospitality", ["hospitality", "hotels", "hotel", "lodging", "motel", "resort", "resorts", "bed and breakfast", "vacation rentals", "hotels and motels"]],
  ["Travel Arrangements", "Hospitality", ["travel", "travel agency", "tourism", "tour operator", "tours", "leisure travel and tourism", "travel and tourism"]],
  ["Entertainment Providers", "Media", ["entertainment", "live entertainment", "amusement parks", "theme parks", "casinos", "gambling", "nightlife", "bowling", "escape room"]],
  ["Recreational Facilities", "Media", ["recreation", "recreational facilities", "recreational facilities and services", "golf", "golf course", "country club", "sports club", "marinas", "camping", "ski resort"]],
  ["Spectator Sports", "Media", ["sports", "sports team", "professional sports", "athletics", "sports and recreation"]],
  ["Performing Arts", "Media", ["performing arts", "theater", "theatre", "dance", "music", "musicians", "orchestra", "arts", "fine art", "art gallery", "galleries", "museums", "museums and institutions"]],
  ["Movies, Videos, and Sound", "Media", ["film", "movies", "motion pictures and film", "film production", "video production", "media production", "animation", "post production", "music production", "recording studio", "record label"]],
  ["Broadcast Media Production and Distribution", "Media", ["broadcast media", "broadcasting", "television", "tv", "radio", "radio station", "tv station", "streaming"]],
  ["Newspaper Publishing", "Media", ["newspapers", "newspaper", "news", "journalism"]],
  ["Book and Periodical Publishing", "Media", ["publishing", "book publishing", "magazines", "periodicals", "books", "publishers"]],
  ["Online Audio and Video Media", "Media", ["online media", "podcasts", "podcast", "youtube", "creators", "creator economy", "influencer", "influencer marketing"]],
  ["Media", "Media", ["media", "media and entertainment", "digital media", "mass media"]],
  // Transport and logistics
  ["Transportation, Logistics, Supply Chain and Storage", "Transportation", ["logistics", "logistics and supply chain", "supply chain", "transportation", "transportation trucking railroad", "freight", "shipping", "3pl", "third party logistics", "freight forwarding", "courier", "delivery", "last mile delivery", "moving", "movers", "moving company"]],
  ["Truck Transportation", "Transportation", ["trucking", "truck transportation", "truckload", "ltl", "haulage", "hauling"]],
  ["Warehousing and Storage", "Transportation", ["warehousing", "warehouse", "storage", "self storage", "cold storage", "fulfillment", "fulfilment"]],
  ["Airlines and Aviation", "Transportation", ["airlines", "airline", "airlines aviation", "charter flights", "private aviation", "airport"]],
  ["Maritime Transportation", "Transportation", ["maritime", "shipping lines", "marine", "ports", "port services"]],
  ["Ground Passenger Transportation", "Transportation", ["taxi", "limousine", "rideshare", "bus", "charter bus", "transit", "public transportation", "ground transportation", "chauffeur"]],
  ["Rail Transportation", "Transportation", ["rail", "railroad", "railway", "railways"]],
  ["Automotive Repair and Maintenance", "Transportation", ["auto repair", "car repair", "auto body", "collision repair", "mechanic", "car wash", "tire shop", "auto services", "automotive services"]],
  // Energy, resources, agriculture
  ["Oil and Gas", "Energy", ["oil and energy", "oil and gas", "oil", "gas", "petroleum", "oilfield services", "upstream", "midstream"]],
  ["Utilities", "Energy", ["utilities", "utility", "electric utility", "water utility", "power", "electric power", "power generation", "gas utility"]],
  ["Renewable Energy Power Generation", "Energy", ["renewables and environment", "renewable energy", "renewables", "solar", "solar energy", "wind", "wind energy", "clean energy", "clean tech", "cleantech", "energy storage", "ev charging"]],
  ["Mining", "Energy", ["mining", "mining and metals", "coal", "quarrying", "minerals"]],
  ["Farming", "Agriculture", ["farming", "farm", "farms", "agriculture", "agricultural", "agribusiness", "ranching", "ranch", "dairy farm", "crop production", "agtech", "horticulture", "nursery and garden"]],
  ["Fisheries", "Agriculture", ["fishing", "fisheries", "aquaculture", "seafood"]],
  ["Forestry and Logging", "Agriculture", ["forestry", "logging", "timber"]],
  ["Waste Collection", "Energy", ["waste management", "waste", "recycling", "junk removal", "sanitation", "environmental services waste"]],
  ["Water, Waste, Steam, and Air Conditioning Services", "Energy", ["water treatment", "water", "wastewater"]],
  // Public sector and non-profit
  ["Government Administration", "Public Sector", ["government", "government administration", "public sector", "local government", "municipality", "city government", "county government", "state government", "federal government", "public administration"]],
  ["Armed Forces", "Public Sector", ["military", "armed forces", "army", "navy", "air force"]],
  ["Law Enforcement", "Public Sector", ["law enforcement", "police", "sheriff", "public safety"]],
  ["Public Policy Offices", "Public Sector", ["public policy", "policy", "think tank", "think tanks", "political organization", "politics", "political"]],
  ["International Affairs", "Public Sector", ["international affairs", "international trade and development", "diplomacy", "embassy"]],
  ["Non-profit Organizations", "Non-profit", ["non profit", "nonprofit", "non profit organization management", "nonprofit organization", "not for profit", "charity", "charities", "ngo", "foundation", "philanthropy", "fundraising", "social services", "individual and family services", "community services", "civic and social organization"]],
  ["Religious Institutions", "Non-profit", ["religious institutions", "church", "churches", "ministry", "religious", "faith based", "synagogue", "mosque", "temple"]],
  ["Civic and Social Organizations", "Non-profit", ["civic", "social organization", "clubs", "associations", "membership organization", "professional association", "trade association", "chamber of commerce"]],
  // Personal and local services
  ["Personal Care Services", "Consumer Services", ["salon", "hair salon", "beauty salon", "barber", "barbershop", "nail salon", "personal care services", "tattoo", "med spa", "medspa", "aesthetics", "cosmetology"]],
  ["Pet Services", "Consumer Services", ["pet services", "pet grooming", "grooming", "dog training", "pet boarding", "kennel", "dog walking"]],
  ["Funeral Services", "Consumer Services", ["funeral home", "funeral services", "funeral", "cemetery", "mortuary"]],
  ["Laundry and Drycleaning", "Consumer Services", ["laundry", "dry cleaning", "drycleaning", "laundromat"]],
  ["Consumer Services", "Consumer Services", ["consumer services", "local services", "home services", "household services"]],
  ["Repair and Maintenance", "Consumer Services", ["repair", "maintenance", "appliance repair", "electronics repair", "phone repair", "computer repair", "locksmith", "locksmiths"]],
  ["Rental and Leasing", "Consumer Services", ["equipment rental", "rental", "rentals", "car rental", "leasing", "party rentals"]],
  ["Libraries", "Education", ["library", "libraries"]],
];

export type Industry = { name: string; group: string };
/** The words left out when matching an industry ("Software industry" = "Software"), RE2-compatible. */
export const INDUSTRY_FILLER = String.raw`\b(industry|industries|sector|services? industry|company|companies|business|businesses)\b`;
/** Plural to singular for matching ("Restaurants" = "Restaurant"), RE2-compatible (the replacement is group 1). */
export const INDUSTRY_SINGULAR = String.raw`\b(\w{4,}?)s\b`;
const norm = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(new RegExp(INDUSTRY_FILLER, "g"), " ")
    .replace(/\s+/g, " ")
    .trim();
const singular = (s: string) => s.replace(new RegExp(INDUSTRY_SINGULAR, "g"), "$1");

/** Every standard industry, in list order. */
export const INDUSTRIES: readonly Industry[] = TABLE.map(([name, group]) => ({ name, group }));
/** Normalised spelling -> standard industry name (every name and synonym, and their singular forms). */
export const INDUSTRY_KEYS = new Map<string, string>();
const BY_KEY = INDUSTRY_KEYS;
for (const [name, , syns] of TABLE) {
  const n = name.trim();
  for (const s of [n, ...syns]) {
    for (const k of [norm(s), singular(norm(s))]) if (k && !BY_KEY.has(k)) BY_KEY.set(k, n);
  }
}

// Words found anywhere in a longer description, in order.
export const INDUSTRY_KEYWORDS: [RegExp, string][] = [
  [/\bsaas\b|\bsoftware\b|\bapp(s)? development\b/, "Software Development"],
  [/\bcyber ?security\b|\binfosec\b/, "Computer and Network Security"],
  [/\bit (services|consulting|support|solutions)\b|\bmanaged (it|services)\b/, "IT Services and IT Consulting"],
  [/\btelecom/, "Telecommunications"],
  [/\bartificial intelligence\b|\bmachine learning\b|\bai\b/, "Artificial Intelligence"],
  [/\bdent(al|ist)/, "Dentists"],
  [/\bveterinar|\banimal hospital\b/, "Veterinary Services"],
  [/\bhospital|\bhealth ?care\b|\bmedical center\b/, "Hospitals and Health Care"],
  [/\bclinic|\bphysician|\bmedical practice/, "Medical Practices"],
  [/\bpharma/, "Pharmaceutical Manufacturing"],
  [/\bbiotech|\blife sciences?\b/, "Biotechnology Research"],
  [/\bmedical (device|equipment)/, "Medical Equipment Manufacturing"],
  [/\binsuranc/, "Insurance"],
  [/\bmortgage/, "Mortgage Banking"],
  [/\bbank/, "Banking"],
  [/\bventure capital\b|\bprivate equity\b/, "Venture Capital and Private Equity Principals"],
  [/\bwealth|\basset management\b|\binvestment/, "Investment Management"],
  [/\baccount(ing|ants?)\b|\bbookkeep|\btax\b|\bcpa\b/, "Accounting"],
  [/\blaw (firm|office|practice)\b|\battorney|\blawyer/, "Law Practice"],
  [/\blegal\b/, "Legal Services"],
  [/\bstaffing\b|\brecruit/, "Staffing and Recruiting"],
  [/\breal estate\b|\brealty\b|\bproperty management\b/, "Real Estate"],
  [/\broof|\bplumb|\belectrical contractor|\belectrician|\bhvac\b|\bheating\b|\bpaint(ing|ers)\b|\bflooring\b|\bconcrete\b|\blandscap/, "Specialty Trade Contractors"],
  [/\bremodel|\brenovat|\bhome build|\bcustom homes?\b/, "Residential Building Construction"],
  [/\bconstruct|\bcontractor/, "Construction"],
  [/\barchitect/, "Architecture and Planning"],
  [/\bengineering\b/, "Engineering Services"],
  [/\bmarketing\b|\bseo\b|\bdigital agency\b/, "Marketing Services"],
  [/\badvertis/, "Advertising Services"],
  [/\bconsult/, "Business Consulting and Services"],
  [/\brestaurant|\bcafe\b|\bcoffee\b|\bcatering\b|\bbar and grill\b|\bpizza/, "Restaurants"],
  [/\bhotel|\bmotel|\bresort|\blodging/, "Hospitality"],
  [/\btravel|\btour(s|ism)\b/, "Travel Arrangements"],
  [/\bbrew/, "Breweries"],
  [/\bwine/, "Wineries"],
  [/\bfood|\bbeverage/, "Food and Beverage Manufacturing"],
  [/\bsalon\b|\bbarber|\bspa\b|\bnail/, "Personal Care Services"],
  [/\bfitness|\bgym\b|\byoga\b|\bwellness/, "Wellness and Fitness Services"],
  [/\bschool|\bacademy\b|\btutor/, "Primary and Secondary Education"],
  [/\buniversit|\bcollege\b/, "Higher Education"],
  [/\beducation|\btraining\b|\blearning\b/, "Education"],
  [/\bnon ?profit\b|\bcharit|\bfoundation\b|\bngo\b/, "Non-profit Organizations"],
  [/\bchurch|\bministr|\bfaith\b/, "Religious Institutions"],
  [/\bgovernment\b|\bmunicipal|\bcity of\b|\bcounty of\b/, "Government Administration"],
  [/\btruck/, "Truck Transportation"],
  [/\blogistic|\bfreight|\bshipping\b|\bsupply chain\b|\bcourier\b|\bmoving\b/, "Transportation, Logistics, Supply Chain and Storage"],
  [/\bwarehous|\bstorage\b/, "Warehousing and Storage"],
  [/\bauto (repair|body)\b|\bcollision\b|\bmechanic/, "Automotive Repair and Maintenance"],
  [/\bdealership|\bdealer\b/, "Retail Motor Vehicles"],
  [/\bautomotive\b/, "Motor Vehicle Manufacturing"],
  [/\bsolar\b|\brenewable|\bwind energy\b|\bclean energy\b/, "Renewable Energy Power Generation"],
  [/\boil\b|\bgas\b|\bpetroleum/, "Oil and Gas"],
  [/\butilit/, "Utilities"],
  [/\bmining\b/, "Mining"],
  [/\bfarm|\bagricultur|\branch\b/, "Farming"],
  [/\bwaste\b|\brecycl/, "Waste Collection"],
  [/\bmanufactur|\bfabricat|\bmachin/, "Manufacturing"],
  [/\bwholesale|\bdistribut/, "Wholesale"],
  [/\be ?commerce\b|\bonline (store|shop|retail)\b/, "Online and Mail Order Retail"],
  [/\bgrocer|\bsupermarket/, "Retail Groceries"],
  [/\bretail|\bstore\b|\bshop\b|\bboutique/, "Retail"],
  [/\bfilm\b|\bvideo production\b|\bstudio\b/, "Movies, Videos, and Sound"],
  [/\bmusic\b|\btheat(er|re)\b|\barts?\b/, "Performing Arts"],
  [/\bpublish/, "Book and Periodical Publishing"],
  [/\bmedia\b/, "Media"],
  [/\bsecurity\b/, "Security and Investigations"],
  [/\bclean(ing)?\b|\bjanitor|\bpest\b/, "Facilities Services"],
  [/\bevent/, "Events Services"],
  [/\bphotograph/, "Photography"],
  [/\bprint/, "Printing Services"],
  [/\bdesign/, "Design Services"],
  [/\bpet\b|\bdog\b|\bgrooming\b/, "Pet Services"],
  [/\bfuneral/, "Funeral Services"],
  [/\bfinanc|\bfintech\b|\bpayment|\blending\b|\bloans?\b/, "Financial Services"],
  [/\btech(nology)?\b|\binternet\b|\bdigital\b/, "Technology, Information and Internet"],
];

/** The standard industry a free-text value means, or null. "SaaS" -> Software Development; "Plumbing & Heating" -> Specialty Trade Contractors. */
export function standardIndustry(raw: string | null | undefined): Industry | null {
  if (!raw) return null;
  const k = norm(raw);
  if (!k) return null;
  const hit = BY_KEY.get(k) ?? BY_KEY.get(singular(k));
  const name = hit ?? INDUSTRY_KEYWORDS.find(([re]) => re.test(k))?.[1];
  if (!name) return null;
  return INDUSTRIES.find((i) => i.name === name) ?? null;
}

/** Short enough to be an industry name ("Dental clinics"), not a description ("Small businesses, products like websites…"). */
export function looksLikeIndustry(raw: string): boolean {
  const s = raw.replace(/\s+/g, " ").trim();
  return !!s && s.length <= 40 && !/[,;.…]/.test(s) && s.split(" ").length <= 4;
}
