-- climbOS 1.1.02: sharper keywords for the built-in intent topics.
--
-- The intelligence quality gate (packages/leads/quality/run.mjs --gate intel, 273 real headlines
-- labelled by hand) found the keyword rules placed only about a quarter of headlines under the right
-- topic: "launches in" read as every launch, "awarded" as every prize, "grant" as a school's funding,
-- "fuel" as a fleet's. The matching itself changed in packages/leads/src/intel/topics.ts (phrases
-- with a linking word match in order, single words under an industry need the industry,
-- per-topic weak and ruled-out words); these are the keyword lists it reads. Multi-word phrases
-- where a single word was ambiguous, the vocabulary each topic was missing, and a few French,
-- German and Spanish words for the commonest topics. The first twelve keywords also describe the
-- topic to e5, so they stay the most typical.
--
-- Words taken out because they placed more wrong than right: "opening" (growth; job openings),
-- "efficiency" (operations), "risk" (security), "enters" (entering a new market; "enters into an
-- agreement"), "building" (construction; "presentation building tool"), "patients" (patient scheduling;
-- now healthcare's). Words added after the seed's keep the seed's order first.
--
-- Only built-in topics (workspace_id is null) change; slugs, names and workspaces' own topics stay.
-- Signals already placed keep their topic; new and changed signals use these lists.

update public.intent_topics t
set keywords = v.keywords
from (values
  ('growth', array['expansion', 'expanding', 'new office', 'new location', 'new market', 'new site', 'relocation', 'expands', 'opens new', 'growth plans', 'expansión', 'agrandissement']),
  ('hiring', array['hiring', 'recruiting', 'recruitment', 'headcount', 'job opening', 'vacancy', 'vacancies', 'talent', 'we are hiring', 'join our team', 'recrutement', 'stellenangebot', 'contratación']),
  ('funding', array['raised', 'funding', 'investment', 'series a', 'series b', 'seed round', 'grant', 'acquisition', 'acquired', 'acquires', 'raises', 'funding round', 'financement', 'finanzierung', 'financiación']),
  ('technology', array['migration', 'migrating', 'implementation', 'new system', 'erp', 'crm', 'cloud', 'software', 'platform', 'goes live', 'rollout']),
  ('compliance', array['compliance', 'regulation', 'regulatory', 'audit', 'gdpr', 'iso', 'certification', 'licence', 'license', 'accreditation', 'conformité', 'cumplimiento']),
  ('operations', array['supply chain', 'logistics', 'inventory', 'procurement', 'warehouse', 'operations', 'process', 'operational efficiency']),
  ('cost', array['cost cutting', 'cost reduction', 'layoffs', 'redundancies', 'restructuring', 'savings', 'margin', 'job cuts', 'cost savings']),
  ('security', array['cyber', 'security', 'breach', 'ransomware', 'fraud', 'incident', 'cybersecurity', 'cyber security', 'data breach']),
  ('sustainability', array['net zero', 'carbon', 'sustainability', 'esg', 'emissions', 'renewable', 'energy efficiency', 'climate', 'durabilité', 'nachhaltigkeit', 'sostenibilidad']),

  ('scaling-new-site', array['new office', 'new location', 'opening', 'new site', 'new branch', 'new store', 'new headquarters', 'new facility', 'new factory', 'new plant', 'new warehouse', 'new depot', 'new centre', 'new center', 'new clinic', 'new campus', 'opens new', 'grand opening', 'nouveau site', 'nouvelle usine', 'neuer standort', 'nueva sede', 'nueva tienda', 'nueva clínica']),
  ('entering-new-market', array['new market', 'new markets', 'international', 'expands into', 'expanding into', 'expansion into', 'launches in', 'launched in', 'enters market', 'entering market', 'market entry', 'international expansion', 'new country', 'new countries', 'expands footprint', 'expands presence', 'first office in', 'nouveau marché', 'nouveaux marchés', 'neuer markt', 'neue märkte', 'nuevo mercado', 'nuevos mercados']),
  ('recruiting-at-volume', array['hiring', 'open roles', 'recruiting', 'vacancies', 'headcount', 'new jobs', 'create jobs', 'creating jobs', 'jobs created', 'expand workforce', 'grow workforce', 'recruitment drive', 'hiring spree', 'neue stellen', 'nuevos empleos', 'recrute']),
  ('skills-gap', array['skills shortage', 'skills gap', 'hard to fill', 'apprenticeship', 'apprenticeships', 'upskilling', 'reskilling', 'talent shortage', 'skills shortages', 'fachkräftemangel', 'pénurie de compétences']),
  ('replacing-legacy-system', array['legacy', 'replace', 'replacing', 'migration', 'migrating', 'switch', 'removed', 'legacy system', 'legacy systems', 'modernisation', 'modernization', 'end of life', 'decommission', 'outdated systems']),
  ('data-reporting-gaps', array['data', 'reporting', 'analytics', 'dashboard', 'business intelligence', 'data platform', 'data warehouse', 'data strategy', 'data quality', 'data governance', 'semantic layer', 'single source of truth', 'power bi']),
  ('tool-integration', array['integration', 'integrate', 'api', 'automation', 'workflow', 'integrates with', 'integrations', 'native integration', 'connects with', 'zapier']),
  ('new-regulation', array['regulation', 'new rules', 'legislation', 'compliance deadline', 'regulator', 'regulations', 'new rule', 'final rule', 'finalizes rule', 'finalises rule', 'rulemaking', 'directive', 'comes into force', 'enters into force', 'takes effect', 'regulatory change', 'regulatory requirements', 'enforcement', 'disciplinary', 'penalties', 'nis2', 'cyber resilience act', 'ai act', 'réglementation', 'verordnung', 'gesetz', 'normativa', 'regulación']),
  ('audit-certification', array['audit', 'certification', 'iso 27001', 'iso 9001', 'soc 2', 'accreditation', 'certified', 'iso 14001', 'iso 45001', 'cyber essentials', 'zertifizierung', 'certificación']),
  ('more-leads', array['lead generation', 'advertising', 'campaign', 'google ads', 'meta ads', 'paid search', 'demand generation', 'new customers', 'ad campaign', 'marketing campaign']),
  ('rebrand-website', array['rebrand', 'new website', 'redesign', 'brand refresh', 'relaunch', 'rebranding', 'rebrands', 'new brand', 'new logo', 'brand identity', 'new look', 'website launch', 'nouveau site web', 'neue website', 'nueva web']),
  ('supply-disruption', array['supply chain', 'shortage', 'delays', 'supplier', 'disruption', 'supply chain disruption', 'supply shortages', 'component shortage', 'port congestion', 'lieferengpässe']),
  ('manual-processes', array['manual', 'spreadsheet', 'paper', 'process improvement', 'efficiency', 'spreadsheets', 'paperwork', 'manual work', 'manual processes', 're-keying', 'digitisation', 'digitization', 'digitalisation', 'digitalization']),
  ('customer-support', array['customer support', 'customer service', 'help desk', 'contact centre', 'complaints', 'contact center', 'call centre', 'call center', 'response times', 'service desk', 'live chat']),
  ('reduce-costs', array['cost reduction', 'cost cutting', 'savings', 'restructuring', 'efficiency', 'cost savings', 'cut costs', 'cuts costs', 'layoffs', 'redundancies', 'job cuts', 'job losses', 'cuts jobs', 'workforce reduction', 'reduces headcount', 'licenciements', 'stellenabbau', 'despidos']),
  ('cyber-threats', array['cyber', 'breach', 'ransomware', 'phishing', 'security', 'cyber attack', 'cyberattack', 'cybersecurity', 'cyber security', 'data breach', 'hacked', 'hackers', 'malware', 'ddos', 'zero-day', 'vulnerability', 'vulnerabilities', 'threats', 'ciso', 'chief information security officer', 'security incident', 'cybersécurité', 'cyberangriff', 'ciberataque', 'ciberseguridad']),
  ('energy-emissions', array['net zero', 'carbon', 'emissions', 'energy', 'solar', 'co2', 'co₂', 'carbon footprint', 'carbon capture', 'decarbonisation', 'decarbonization', 'climate', 'fossil fuels', 'fossil fuel', 'renewables', 'renewable energy', 'heat pump', 'heat pumps', 'science based targets', 'sbti', 'scope 3', 'émissions', 'carbone', 'bilan carbone', 'emissionen', 'klimaneutral', 'emisiones', 'huella de carbono']),
  ('winning-contracts', array['contract awarded', 'awarded', 'won a contract', 'framework', 'tender', 'awarded contract', 'awarded a contract', 'wins contract', 'won contract', 'secures contract', 'contract win', 'framework agreement', 'preferred supplier', 'selected as supplier', 'appointed to framework', 'g-cloud']),

  ('it-support', array['it support', 'managed services', 'help desk', 'it services', 'managed service provider', 'msp', 'service desk', 'it outsourcing']),
  ('cloud-migration', array['cloud', 'aws', 'azure', 'google cloud', 'migration', 'cloud migration', 'move to the cloud', 'moving to the cloud', 'cloud-first', 'gcp', 'amazon web services']),
  ('paid-advertising', array['google ads', 'meta ads', 'linkedin ads', 'ppc', 'paid search', 'paid social', 'pay-per-click', 'ad spend', 'adwords']),
  ('seo-content', array['seo', 'search engine', 'content marketing', 'blog', 'search engine optimisation', 'search engine optimization', 'organic traffic', 'organic search', 'search traffic', 'search rankings', 'ai search', 'ai overviews', 'zero-click']),
  ('recruitment-services', array['recruitment agency', 'recruiter', 'staffing', 'executive search', 'recruitment partner', 'staffing agency', 'headhunter', 'talent acquisition']),
  ('training-services', array['training', 'learning', 'courses', 'development programme', 'lifelong learning', 'upskilling', 'reskilling', 'training programme', 'training program', 'e-learning', 'professional development', 'weiterbildung', 'formación']),
  ('accounting-services', array['accounting', 'bookkeeping', 'payroll', 'tax', 'finance team', 'finance teams', 'expense management', 'spend management', 'accounts payable', 'invoicing', 'month-end close', 'bookkeeper', 'comptabilité', 'buchhaltung', 'contabilidad']),

  ('manufacturing', array['manufacturing', 'manufacturer', 'factory', 'production', 'engineering', 'plant', 'manufactures', 'factories', 'production line', 'industrial', 'fabrication', 'fertigung', 'usine', 'fábrica']),
  ('retail', array['retail', 'retailer', 'store', 'shop', 'e-commerce', 'ecommerce', 'online store', 'retailers', 'shoppers', 'stores', 'einzelhandel', 'commerce de détail', 'tienda']),
  ('professional-services', array['law firm', 'solicitors', 'accountants', 'consulting', 'consultancy', 'agency', 'advisory', 'accounting firm', 'professional services', 'consultants', 'cabinet', 'kanzlei', 'despacho']),
  ('healthcare', array['healthcare', 'clinic', 'practice', 'hospital', 'care home', 'dental', 'medical', 'pharmacy', 'patients', 'clinical', 'clinical trial', 'therapy', 'therapeutic', 'treatment', 'disease', 'diseases', 'cancer', 'oncology', 'pharmaceutical', 'biotech', 'life sciences', 'nhs', 'fda', 'clinique', 'klinik', 'clínica', 'santé', 'salud', 'gesundheit']),
  ('finance', array['bank', 'banking', 'lender', 'insurance', 'insurer', 'fintech', 'wealth management', 'financial services', 'asset management', 'asset manager', 'payments', 'stablecoin', 'stablecoins', 'crypto', 'crypto assets', 'capital markets', 'mortgage', 'lending', 'banque', 'versicherung', 'banco', 'seguros']),
  ('logistics', array['logistics', 'freight', 'haulage', 'courier', 'delivery', 'warehousing', 'transport', 'fleet', 'shipping', 'parcel', 'parcels', 'last mile', 'last-mile', 'logistik', 'logística', 'logistique']),
  ('construction', array['construction', 'contractor', 'builder', 'property', 'civil engineering', 'housing', 'housebuilder', 'housebuilding', 'planning permission', 'planning application', 'groundbreaking', 'breaks ground', 'regeneration', 'residential development', 'construction project', 'bau', 'bauprojekt', 'construcción', 'chantier', 'bâtiment']),
  ('hospitality', array['hotel', 'restaurant', 'hospitality', 'cafe', 'bar', 'venue', 'leisure', 'travel', 'hotels', 'restaurants', 'resort', 'hôtel', 'gastronomie', 'hostelería']),
  ('education', array['school', 'college', 'university', 'academy', 'education', 'training provider', 'nursery', 'schools', 'students', 'pupils', 'learners', 'curriculum', 'école', 'schule', 'universität', 'universidad', 'educación']),

  ('mfg-downtime', array['downtime', 'maintenance', 'breakdown', 'production line', 'capacity', 'unplanned downtime', 'predictive maintenance', 'line stoppage']),
  ('mfg-quality', array['quality', 'defects', 'recall', 'inspection', 'iso 9001', 'quality control', 'product recall', 'quality assurance']),
  ('mfg-automation', array['automation', 'robotics', 'iot', 'industry 4.0', 'plc', 'factory automation', 'smart factory', 'industrial automation', 'cobots']),
  ('retail-stock', array['inventory', 'stock', 'stock control', 'replenishment', 'warehouse', 'stock levels', 'out of stock', 'overstock', 'inventory management']),
  ('retail-online', array['online store', 'e-commerce', 'shopify', 'marketplace', 'conversion', 'ecommerce', 'online sales', 'online shop', 'webshop', 'direct-to-consumer', 'conversion rate']),
  ('retail-staffing', array['store staff', 'seasonal', 'rota', 'shift', 'sales assistant', 'seasonal staff', 'store colleagues', 'retail assistant']),
  ('ps-utilisation', array['billable', 'time tracking', 'utilisation', 'billing', 'practice management', 'utilization', 'billable hours', 'timesheets']),
  ('ps-client-onboarding', array['client onboarding', 'kyc', 'aml', 'engagement letter', 'intake', 'client due diligence', 'customer due diligence']),
  ('health-scheduling', array['appointments', 'booking', 'waiting list', 'scheduling', 'no-shows', 'waiting lists', 'waiting times', 'wait times', 'online booking', 'patient access']),
  ('health-compliance', array['cqc', 'inspection', 'clinical governance', 'patient records', 'hipaa', 'cqc rating', 'care quality commission', 'medical records']),
  ('health-staffing', array['nurse', 'carer', 'clinician', 'locum', 'staff shortage', 'nurses', 'carers', 'nursing shortage', 'care workers']),
  ('fin-reporting', array['regulatory reporting', 'fca', 'sec filing', 'basel', 'solvency', 'sec', 'regulatory returns', 'prudential', 'capital requirements']),
  ('fin-fraud', array['fraud', 'risk', 'aml', 'anti-money laundering', 'kyc', 'financial crime', 'fraud prevention', 'scams']),
  ('fin-digital-onboarding', array['onboarding', 'digital account', 'identity verification', 'mobile app', 'account opening', 'digital onboarding', 'e-kyc']),
  ('log-fleet', array['fleet', 'routes', 'route planning', 'fuel', 'telematics', 'drivers', 'route optimisation', 'route optimization', 'fleet management', 'electric vans']),
  ('log-warehouse', array['warehouse', 'fulfilment', 'picking', 'distribution centre', 'capacity', 'fulfillment', 'distribution center', 'warehouse automation']),
  ('log-visibility', array['tracking', 'visibility', 'shipment', 'proof of delivery', 'shipment tracking', 'real-time tracking', 'supply chain visibility']),
  ('con-delays', array['delays', 'overrun', 'project management', 'programme', 'scheduling', 'overruns', 'cost overruns', 'over budget', 'behind schedule']),
  ('con-safety', array['health and safety', 'site safety', 'hse', 'accident', 'cscs', 'safety record', 'site accident']),
  ('con-tendering', array['tender', 'bid', 'framework', 'estimating', 'pre-qualification', 'design competition', 'tender submission', 'bid writing']),
  ('hosp-bookings', array['bookings', 'reservations', 'occupancy', 'covers', 'direct booking', 'direct bookings', 'room nights', 'occupancy rate']),
  ('hosp-staffing', array['seasonal', 'chef', 'front of house', 'kitchen staff', 'housekeeping', 'seasonal staff', 'chefs', 'waiting staff']),
  ('hosp-reviews', array['reviews', 'tripadvisor', 'google reviews', 'reputation', 'guest experience', 'guest reviews', 'online reviews', 'star rating']),
  ('tech-scaling', array['scaling', 'infrastructure', 'kubernetes', 'devops', 'performance', 'gpu cluster', 'compute capacity', 'cloud infrastructure', 'site reliability']),
  ('tech-security-compliance', array['soc 2', 'iso 27001', 'penetration test', 'security review', 'compliance', 'soc 2 type ii', 'pen test', 'fedramp', 'security certification', 'trust center']),
  ('tech-dev-hiring', array['software engineer', 'developer', 'engineering team', 'frontend', 'backend', 'software engineers', 'developers', 'full stack', 'hiring engineers']),
  ('edu-enrolment', array['enrolment', 'enrollment', 'admissions', 'open day', 'applications', 'open days', 'student recruitment', 'applications open']),
  ('edu-learning-platforms', array['learning platform', 'lms', 'online learning', 'virtual classroom', 'edtech', 'learning management system', 'blended learning', 'digital learning']),
  ('edu-funding', array['funding', 'grant', 'budget', 'trust', 'academy trust', 'school funding', 'education funding', 'research grant'])
) as v(slug, keywords)
where t.slug = v.slug and t.workspace_id is null;
