import { TECH_RULES } from "../tech-rules";

// Tools and technologies a job post can name, each with the area an
// investment in it points to. climbOS's own detection list (tech-rules.ts)
// plus the business and engineering tools job posts name most. Names that
// are also ordinary words ("Front", "Square", "Kit", "Render", "Drift") are
// left out: in a job post they're usually the word.

export type TechArea = "crm" | "erp" | "cloud" | "data" | "devops" | "security" | "marketing" | "ecommerce" | "finance" | "hr" | "collaboration" | "design" | "language" | "ai" | "support" | "web" | "other";

export const AREA_NEED: Record<TechArea, { need: string; category: "technology" | "operations" | "hiring" }> = {
  crm: { need: "CRM investment likely", category: "technology" },
  erp: { need: "ERP project likely", category: "technology" },
  cloud: { need: "Cloud investment likely", category: "technology" },
  data: { need: "Data platform investment likely", category: "technology" },
  devops: { need: "Engineering platform investment likely", category: "technology" },
  security: { need: "Security investment likely", category: "technology" },
  marketing: { need: "Marketing technology investment likely", category: "technology" },
  ecommerce: { need: "E-commerce investment likely", category: "technology" },
  finance: { need: "Finance systems investment likely", category: "technology" },
  hr: { need: "HR systems investment likely", category: "technology" },
  collaboration: { need: "Workplace tools in use", category: "technology" },
  design: { need: "Design tools in use", category: "technology" },
  language: { need: "Software development growing", category: "hiring" },
  ai: { need: "AI investment likely", category: "technology" },
  support: { need: "Customer support tooling likely", category: "technology" },
  web: { need: "Web platform work likely", category: "technology" },
  other: { need: "Tooling in use", category: "technology" },
};

/** [canonical name, area, other spellings (regex source), case-sensitive (names that are also words: Excel, Swift, React…)]. */
const JOB_TECH: [string, TechArea, string?, true?][] = [
  ["Salesforce", "crm", "salesforce|sfdc|sales cloud|service cloud"],
  ["HubSpot", "crm"],
  ["Microsoft Dynamics 365", "crm", "dynamics 365|dynamics crm|ms dynamics|microsoft dynamics"],
  ["Pipedrive", "crm"],
  ["Zoho", "crm", "zoho( crm)?"],
  ["SAP", "erp", "sap(?! ariba)(?: s/4 ?hana| s4hana| r/3| ecc| hana| fico| fi/co| mm| sd| bw)?"],
  ["SAP Ariba", "erp", "ariba"],
  ["Oracle NetSuite", "erp", "netsuite"],
  ["Oracle", "erp", "oracle(?! netsuite)( e-business| ebs| fusion| cloud| database)?"],
  ["Workday", "hr", "Workday", true],
  ["SuccessFactors", "hr", "successfactors"],
  ["BambooHR", "hr"],
  ["Personio", "hr"],
  ["ADP", "hr"],
  ["AWS", "cloud", "aws|amazon web services|ec2|s3 buckets?|lambda functions?|cloudformation"],
  ["Microsoft Azure", "cloud", "azure"],
  ["Google Cloud", "cloud", "google cloud( platform)?|gcp"],
  ["BigQuery", "data", "bigquery"],
  ["Kubernetes", "devops", "kubernetes|k8s"],
  ["Docker", "devops"],
  ["Terraform", "devops"],
  ["Ansible", "devops"],
  ["Jenkins", "devops"],
  ["GitHub", "devops", "github( actions)?"],
  ["GitLab", "devops", "gitlab( ci)?"],
  ["Datadog", "devops"],
  ["Prometheus", "devops"],
  ["Grafana", "devops"],
  ["Linux", "devops"],
  ["Snowflake", "data"],
  ["Databricks", "data"],
  ["dbt", "data", "dbt"],
  ["Apache Spark", "data", "Apache Spark|Spark|PySpark", true],
  ["Apache Kafka", "data", "kafka"],
  ["Airflow", "data", "airflow"],
  ["Tableau", "data"],
  ["Power BI", "data", "power ?bi"],
  ["Looker", "data", "Looker", true],
  ["PostgreSQL", "data", "postgres(ql)?"],
  ["MySQL", "data"],
  ["MongoDB", "data", "mongo(db)?"],
  ["Redis", "data"],
  ["Elasticsearch", "data", "elastic(search)?"],
  ["SQL", "data", "sql(?! server)"],
  ["Microsoft SQL Server", "data", "sql server|mssql"],
  ["Excel", "collaboration", "(?:MS |Microsoft )?Excel", true],
  ["Microsoft 365", "collaboration", "microsoft 365|office 365|o365|ms office|microsoft office"],
  ["Google Workspace", "collaboration", "google workspace|g suite"],
  ["Jira", "collaboration"],
  ["Confluence", "collaboration"],
  ["Slack", "collaboration", "Slack", true],
  ["Notion", "collaboration", "Notion", true],
  ["Figma", "design"],
  ["Adobe Creative Cloud", "design", "adobe creative (cloud|suite)|photoshop|illustrator|indesign"],
  ["Python", "language"],
  ["Java", "language", "java(?!script)"],
  ["JavaScript", "language", "javascript"],
  ["TypeScript", "language"],
  ["Go", "language", "golang"],
  ["Rust", "language", "Rust", true],
  ["C#", "language", "c#|\\.net|dotnet"],
  ["C++", "language", "c\\+\\+"],
  ["Ruby on Rails", "language", "ruby on rails|rails|ruby"],
  ["PHP", "language"],
  ["Kotlin", "language"],
  ["Swift", "language", "Swift(?!ly)", true],
  ["Scala", "language"],
  ["React", "web", "React(?:\\.js|JS)?|react\\.js|reactjs", true],
  ["Angular", "web"],
  ["Vue.js", "web", "vue\\.?js|vue [23]"],
  ["Node.js", "web", "node(\\.js|js)"],
  ["Next.js", "web", "next\\.js|nextjs"],
  ["GraphQL", "web"],
  ["Shopify", "ecommerce"],
  ["Magento", "ecommerce", "magento|adobe commerce"],
  ["Salesforce Commerce Cloud", "ecommerce", "commerce cloud|demandware"],
  ["Marketo", "marketing"],
  ["Google Analytics", "marketing", "google analytics|ga4"],
  ["Google Ads", "marketing", "google ads|adwords"],
  ["Meta Ads", "marketing", "meta ads|facebook ads"],
  ["Braze", "marketing"],
  ["Klaviyo", "marketing"],
  ["Zendesk", "support"],
  ["Intercom", "support"],
  ["Freshdesk", "support"],
  ["ServiceNow", "support", "servicenow"],
  ["Splunk", "security"],
  ["CrowdStrike", "security"],
  ["Okta", "security"],
  ["Palo Alto Networks", "security", "palo alto"],
  ["QuickBooks", "finance", "quickbooks"],
  ["Xero", "finance"],
  ["DATEV", "finance", "datev"],
  ["Stripe", "finance"],
  ["OpenAI", "ai", "openai|chatgpt|gpt-4"],
  ["TensorFlow", "ai"],
  ["PyTorch", "ai"],
  ["AutoCAD", "other", "autocad"],
  ["SolidWorks", "other", "solidworks"],
  ["Revit", "other"],
  ["MATLAB", "other", "matlab"],
  ["Epic", "other", "epic (emr|ehr|systems)"],
];

const AMBIGUOUS = new Set(["Front", "Kit", "Square", "Render", "Express", "Drift", "Heap", "Lever", "Greenhouse", "Apache", "Ghost", "Framer", "Astro", "Duda", "Sanity", "Prismic", "Algolia", "Wix", "Weebly", "Crisp", "Olark", "Pantheon", "Kinsta", "Fathom", "Segment", "Pendo", "Matomo", "PHP", "Plausible", "Brevo", "Termly", "Osano", "Complianz", "accessiBe", "UserWay", "Optimizely", "VWO", "AB Tasty", "Typeform", "Jotform", "Vimeo", "Wistia", "Vidyard", "Yotpo", "Trustpilot", "Calendly", "Fresha", "OpenTable", "Gravity Forms", "Google Fonts", "reCAPTCHA", "jQuery", "Nginx", "Cloudflare Turnstile", "hCaptcha", "Sucuri", "Imperva", "Fly.io", "Heroku", "GitHub Pages", "Netlify", "Vercel", "WP Engine", "Elementor", "Next.js"]);

const GROUP_AREA: Record<string, TechArea> = { crm: "crm", ecommerce: "ecommerce", analytics: "data", ads: "marketing", email: "marketing", chat: "support", support: "support", hosting: "cloud", cms: "web", payments: "finance", cdn: "cloud", security: "security", consent: "other", booking: "other" };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export type TechEntry = { name: string; area: TechArea; re: RegExp };

let built: TechEntry[] | null = null;

/** The tech list (built once): curated job-post tools first, then climbOS's detection names not already there. */
export function jobTechList(): TechEntry[] {
  if (built) return built;
  const out: TechEntry[] = JOB_TECH.map(([name, area, alt, cs]) => ({ name, area, re: new RegExp(`(?<![\\p{L}\\p{N}])(?:${alt ?? esc(name)})(?![\\p{L}\\p{N}+#])`, cs ? "u" : "iu") }));
  const have = new Set(out.map((t) => t.name.toLowerCase()));
  for (const r of TECH_RULES as readonly { name: string; category?: string; group?: string }[]) {
    if (have.has(r.name.toLowerCase()) || AMBIGUOUS.has(r.name) || r.name.length < 4) continue;
    have.add(r.name.toLowerCase());
    const area = GROUP_AREA[String(r.group ?? r.category ?? "")] ?? "other";
    out.push({ name: r.name, area, re: new RegExp(`(?<![\\p{L}\\p{N}])${esc(r.name)}(?![\\p{L}\\p{N}])`, "u") });
  }
  built = out;
  return out;
}
