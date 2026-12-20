// Eight small websites, each in a clean version and one with faults put in on purpose. What the engine finds in them says whether a change to it helped.
// Nothing on a page says it is made for practice: visitors should take it for what it looks like.
export type Fault = { id: string; /** What a report should have noticed, for whoever compares the two. */ what: string; kind: "dead" | "hidden" | "vague" | "misleading" | "label" | "slow" | "faint" };
export type Practice = {
  id: string; mode: "blind" | "motivation" | "task"; task: string; faults: Fault[];
  /** Kept out of every comparison until a change is about to ship, so it can't be tuned to them. */
  secret?: boolean;
  pages: (broken: boolean) => Record<string, Served>;
};
export type Served = { body: string; wait?: number };

type Look = { name: string; color: string; font?: string; menu: [string, string][]; foot: string };
const css = (l: Look) => `*{box-sizing:border-box}body{margin:0;font:17px/1.6 ${l.font ?? "Helvetica,Arial,sans-serif"};color:#23262b;background:#fff}a{color:${l.color}}header{display:flex;flex-wrap:wrap;gap:12px 28px;align-items:center;padding:18px 6vw;border-bottom:1px solid #e4e4e0}header b{font-size:22px;margin-right:auto}header a{text-decoration:none;font-size:16px;padding:6px 0}main{max-width:1020px;margin:0 auto;padding:36px 24px 60px}h1{font-size:40px;line-height:1.15;margin:0 0 14px}h2{font-size:25px;margin:40px 0 10px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:22px;margin:22px 0}.card{border:1px solid #e4e4e0;border-radius:8px;padding:18px}.card h3{margin:10px 0 4px;font-size:19px}.pic{height:150px;border-radius:6px;display:grid;place-items:center}.btn{display:inline-block;background:${l.color};color:#fff;border:0;border-radius:6px;padding:13px 22px;font:600 16px inherit;font-size:16px;text-decoration:none;cursor:pointer;margin-top:10px}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:10px 12px 10px 0;border-bottom:1px solid #e4e4e0}label{display:block;margin:14px 0 4px;font-weight:600}input,select,textarea{width:100%;max-width:420px;padding:11px;font:inherit;border:1px solid #8c8f94;border-radius:6px}footer{background:#f5f5f1;padding:28px 6vw;font-size:15px;color:#4a4e55}.lead{font-size:20px;max-width:60ch}`;
const page = (l: Look, title: string, body: string, wait?: number): Served => ({ wait, body: `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title} | ${l.name}</title><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="${title} at ${l.name}"><style>${css(l)}</style></head><body><header><b>${l.name}</b>${l.menu.map(([t, h]) => `<a href="${h}">${t}</a>`).join("")}</header><main>${body}</main><footer>${l.foot}</footer></body></html>` });
/** A drawing in place of a photo, described for anyone who can't see it. */
const pic = (what: string, a: string, b: string, shape = "circle") => `<div class="pic" role="img" aria-label="${what}" style="background:${a}"><svg width="110" height="110" viewBox="0 0 110 110" aria-hidden="true">${shape === "circle" ? `<circle cx="55" cy="42" r="26" fill="${b}"/><circle cx="32" cy="58" r="18" fill="${b}" opacity=".75"/><circle cx="78" cy="58" r="18" fill="${b}" opacity=".75"/><path d="M55 60v44" stroke="#3f5f3a" stroke-width="6"/>` : shape === "house" ? `<path d="M10 55 55 15l45 40v45H10z" fill="${b}"/><path d="M45 100V68h20v32z" fill="${a}"/>` : `<rect x="15" y="20" width="80" height="70" rx="8" fill="${b}"/><path d="M25 40h60M25 55h60M25 70h38" stroke="${a}" stroke-width="6"/>`}</svg></div>`;
const said = (words: string, who: string) => `<div class="card"><p>“${words}”</p><small>${who}</small></div>`;

const florist: Practice = {
  id: "florist", mode: "blind", task: "",
  faults: [
    { id: "dead-order", kind: "dead", what: "The button to order a bouquet on the bouquet pages does nothing when pressed, so flowers can't be ordered." },
    { id: "hidden-delivery", kind: "hidden", what: "The delivery price and delivery area are not shown. The visitor is only told that delivery is extra." },
  ],
  pages: (x) => {
    const l: Look = { name: "Fern & Daughter", color: "#2f6b4a", font: "Georgia,serif", menu: [["Bouquets", "/bouquets"], ["Delivery", "/delivery"], ["About", "/about"], ["Contact", "/contact"]], foot: "Fern & Daughter, 14 Mill Street, Albany, NY 12207. Phone (518) 555-0142. Open Tuesday to Saturday, 9 to 6." };
    const all: [string, string, string, string, string, string][] = [["meadow", "Meadow", "$48", "Cornflowers, daisies and grasses, tied loosely. About 14 inches tall.", "#e8eef8", "#5f7fc4"], ["rosehip", "Rosehip", "$62", "Garden roses with rosehips and eucalyptus. About 16 inches tall.", "#faeae8", "#c4605f"], ["lemon", "Lemon", "$39", "Yellow tulips and mimosa, in season until April. About 12 inches tall.", "#fbf5dc", "#d9ac2b"]];
    const cards = all.map(([id, n, p, d, a, b]) => `<div class="card">${pic(`${n} bouquet`, a, b)}<h3><a href="/bouquets/${id}">${n}</a></h3><p>${d}</p><b>${p}</b></div>`).join("");
    return {
      "/": page(l, "Flowers for Albany", `<h1>Seasonal bouquets, tied this morning</h1><p class="lead">We are a mother and daughter who make bouquets to order and bring them to homes and offices in Albany the same day.</p><a class="btn" href="/bouquets">See the bouquets</a><h2>Most ordered this week</h2><div class="grid">${cards}</div><h2>What people say</h2><div class="grid">${said("They came at four, as promised, and lasted eleven days.", "Nadia P., Albany, March 2026")}${said("I asked for no lilies because of the cat. No lilies.", "George T., Troy, February 2026")}</div>`),
      "/bouquets": page(l, "Bouquets", `<h1>Bouquets</h1><p>Each one is made after you order it.</p><div class="grid">${cards}</div>`),
      ...Object.fromEntries(all.map(([id, n, p, d, a, b]) => [`/bouquets/${id}`, page(l, n, `<h1>${n}</h1><div class="grid"><div>${pic(`${n} bouquet`, a, b)}</div><div><p>${d}</p><p><b style="font-size:26px">${p}</b><br>${x ? "Delivery is extra." : "Delivery in Albany is $8. <a href='/delivery'>Where we deliver</a>"}</p>${x ? `<button class="btn" type="button">Order this bouquet</button>` : `<a class="btn" href="/order/${id}">Order this bouquet</a>`}</div></div>`)])),
      ...Object.fromEntries(all.map(([id, n, p]) => [`/order/${id}`, page(l, `Order ${n}`, `<h1>Order ${n}</h1><p>${p} and $8 for delivery. You pay after we confirm the time by phone.</p><form method="post" action="/sent"><label for="n">Your name</label><input id="n" name="name" autocomplete="name"><label for="t">Phone</label><input id="t" name="phone" type="tel" autocomplete="tel"><label for="a">Where should it go?</label><input id="a" name="address" autocomplete="street-address"><br><button class="btn">Send the order</button></form>`)])),
      "/delivery": page(l, "Delivery", x ? `<h1>Delivery</h1><p>We deliver. Delivery is extra and depends on the order and the address. We let you know.</p>` : `<h1>Delivery</h1><table><tr><th>Where</th><th>Price</th><th>When</th></tr><tr><td>Albany</td><td>$8</td><td>Same day if you order by noon</td></tr><tr><td>Troy and Schenectady</td><td>$14</td><td>Next day</td></tr><tr><td>Farther away</td><td>Not offered</td><td></td></tr></table><p>If nobody is home we leave the flowers with a neighbor and call you.</p>`),
      "/about": page(l, "About", `<h1>About us</h1><p>Ellen Fern opened the shop in 1998. Her daughter Ruth joined in 2011 and does the weddings. Flowers come from four growers in the Hudson Valley from April to October, and from Holland in winter.</p>`),
      "/contact": page(l, "Contact", `<h1>Contact</h1><p>Call (518) 555-0142 or write to hello@fernanddaughter.example. The shop is at 14 Mill Street, Albany, NY 12207.</p><p>If flowers arrive damaged, send us a photo within two days and we make a new bouquet.</p>`),
    };
  },
};

const books: Practice = {
  id: "accounting", mode: "blind", task: "",
  faults: [
    { id: "hidden-price", kind: "hidden", what: "No price is shown anywhere. The pricing page only asks visitors to talk to sales." },
    { id: "vague-words", kind: "vague", what: "The main headline and buttons are vague slogans, such as “Own your flow” and “Get going”, so it isn't clear what the product is or what a button does." },
  ],
  pages: (x) => {
    const l: Look = { name: "Ledgerly", color: "#2b4fa8", menu: x ? [["Solutions", "/features"], ["Plans", "/pricing"], ["Universe", "/about"]] : [["What it does", "/features"], ["Pricing", "/pricing"], ["About", "/about"]], foot: "Ledgerly Inc., 220 Congress Street, Portland, ME 04101. support@ledgerly.example. Your records are stored in the United States and can be exported at any time." };
    const start = x ? "Get going" : "Try it free for 30 days";
    return {
      "/": page(l, x ? "Own your flow" : "Bookkeeping for freelancers", x ? `<h1>Own your flow</h1><p class="lead">The operating layer for modern momentum. Align what matters, unlock what’s next, and move at the speed of you.</p><a class="btn" href="/start">Get going</a><div class="grid"><div class="card"><h3>Synergize</h3><p>Bring it all together in one connected place.</p></div><div class="card"><h3>Optimize</h3><p>Turn signals into outcomes.</p></div><div class="card"><h3>Realize</h3><p>See the future of your business today.</p></div></div>` : `<h1>Bookkeeping for people who work for themselves</h1><p class="lead">Send invoices, photograph receipts and see what to set aside for tax. Ledgerly connects to your bank and sorts each payment for you.</p><a class="btn" href="/start">${start}</a> <a class="btn" href="/pricing" style="background:#fff;color:${l.color};border:1px solid">See the price: $12 a month</a><div class="grid"><div class="card"><h3>Invoices</h3><p>Make one in a minute. We remind late payers for you.</p></div><div class="card"><h3>Receipts</h3><p>Take a photo and it lands in the right category.</p></div><div class="card"><h3>Tax</h3><p>See how much to set aside each quarter.</p></div></div><h2>Who uses it</h2><div class="grid">${said("I used to lose a Sunday a month to this.", "Priya N., illustrator, January 2026")}${said("My accountant asked what I’d changed.", "Tom O., plumber, November 2025")}</div>`),
      "/features": page(l, x ? "Solutions" : "What it does", `<h1>${x ? "Solutions" : "What Ledgerly does"}</h1><table><tr><th>Invoices</th><td>Create, send and track them. Reminders go out after 7 and 14 days.</td></tr><tr><th>Bank</th><td>Connects to 900 US banks, read only.</td></tr><tr><th>Receipts</th><td>Photograph them. Ledgerly reads the date, shop and amount.</td></tr><tr><th>Tax</th><td>Estimates quarterly tax for sole proprietors.</td></tr></table><a class="btn" href="/start">${start}</a>`),
      "/pricing": page(l, x ? "Plans" : "Pricing", x ? `<h1>Plans that scale with you</h1><div class="grid"><div class="card"><h3>Spark</h3><p>For people who are starting.</p><a class="btn" href="/sales">Talk to us</a></div><div class="card"><h3>Orbit</h3><p>For people who are growing.</p><a class="btn" href="/sales">Talk to us</a></div></div>` : `<h1>One price</h1><div class="card"><h3>$12 a month</h3><p>Everything, with no limit on invoices. Or $120 a year. The first 30 days are free and need no card. Cancel from the settings page whenever you want.</p><a class="btn" href="/start">${start}</a></div>`),
      "/sales": page(l, "Talk to us", `<h1>Talk to us</h1><p>Tell us about your business and someone will be in touch within three business days.</p><form method="post" action="/sent"><label for="e">Work email</label><input id="e" name="email" type="email"><br><button class="btn">Send</button></form>`),
      "/start": page(l, "Start", `<h1>${x ? "Begin" : "Start your free month"}</h1>${x ? "" : "<p>No card needed. After 30 days it costs $12 a month if you keep it.</p>"}<form method="post" action="/sent"><label for="e">Email</label><input id="e" name="email" type="email" autocomplete="email"><br><button class="btn">${x ? "Continue" : "Create my account"}</button></form>`),
      "/about": page(l, "About", `<h1>About Ledgerly</h1><p>Nine people in Portland, Maine. We started in 2019 because two of us were freelancers who hated spreadsheets. 14,000 people use Ledgerly${x ? "" : " for their books"}.</p>`),
    };
  },
};

const dentist: Practice = {
  id: "dentist", mode: "task", task: "Find out what a first visit costs for an adult without insurance, and book one.",
  faults: [
    { id: "wrong-menu", kind: "misleading", what: "The menu item “New patients” leads to job openings instead of information for new patients." },
    { id: "hidden-fees", kind: "hidden", what: "Prices without insurance are very hard to find. They are only inside the office policies page, at the bottom." },
  ],
  pages: (x) => {
    const l: Look = { name: "Harbor Street Dental", color: "#0f6675", menu: [["Treatments", "/treatments"], ["New patients", x ? "/careers" : "/new-patients"], ["Our dentists", "/team"], ["Book a visit", "/book"], ...(x ? [["Office policies", "/policies"] as [string, string]] : [["Fees", "/fees"] as [string, string]])], foot: "Harbor Street Dental, 88 Harbor Street, Salem, MA 01970. Phone (978) 555-0117. Monday to Friday, 8 to 5." };
    const fees = `<table><tr><th>Visit</th><th>Price without insurance</th></tr><tr><td>First visit for an adult, with X-rays and cleaning</td><td>$189</td></tr><tr><td>First visit for a child</td><td>$120</td></tr><tr><td>Filling</td><td>$210 to $340</td></tr><tr><td>Crown</td><td>$1,250</td></tr></table>`;
    const pages: Record<string, Served> = {
      "/": page(l, "Dentist in Salem", `<h1>A calm dentist in Salem</h1><p class="lead">Check-ups, fillings and care for nervous patients. We take new patients and most insurance.</p><a class="btn" href="/book">Book a visit</a><div class="grid"><div class="card"><h3>Nervous?</h3><p>Tell us when you book. We plan more time and stop whenever you raise a hand.</p></div><div class="card"><h3>In pain today?</h3><p>Call (978) 555-0117 before 10 and we see you the same day.</p></div>${x ? "" : `<div class="card"><h3>No insurance?</h3><p>A first visit is $189. <a href="/fees">All fees</a></p></div>`}</div>`),
      "/treatments": page(l, "Treatments", `<h1>Treatments</h1><h2>Check-up and cleaning</h2><p>Every six months for most people. It takes 50 minutes.</p><h2>Fillings</h2><p>White fillings in one visit.</p><h2>Crowns</h2><p>Two visits, two weeks apart.</p>`),
      "/team": page(l, "Our dentists", `<h1>Our dentists</h1><div class="grid"><div class="card"><h3>Dr. Lena Ortiz</h3><p>Tufts, 2008. Works with children and nervous adults.</p></div><div class="card"><h3>Dr. Samir Rao</h3><p>Boston University, 2014. Crowns and root canals.</p></div></div>`),
      "/book": page(l, "Book a visit", `<h1>Book a visit</h1>${x ? "" : "<p>A first visit takes an hour and costs $189 without insurance. You pay at the office.</p>"}<form method="post" action="/sent"><label for="n">Name</label><input id="n" name="name" autocomplete="name"><label for="t">Phone</label><input id="t" type="tel" name="phone" autocomplete="tel"><label for="w">What is it for?</label><select id="w" name="why"><option>First visit</option><option>Check-up</option><option>Pain</option></select><label for="d">Day</label><select id="d" name="day"><option>Tomorrow, 9:00</option><option>Tomorrow, 14:30</option><option>Thursday, 11:00</option></select><br><button class="btn">Request this time</button></form>`),
      "/careers": page(l, "Join our team", `<h1>Join our team</h1><p>We are hiring a dental hygienist, 32 hours a week. Send your resume to jobs@harborstreet.example.</p>`),
      "/policies": page(l, "Office policies", `<h1>Office policies</h1>${["Cancellations", "Late arrivals", "Records", "Privacy", "Children", "Parking"].map((h) => `<h2>${h}</h2><p>Please read this part before your visit. Cancel at least one business day ahead. If you are more than fifteen minutes late we may ask you to choose another time, because other patients are waiting. Records are sent to another office when you ask in writing, and it takes up to five days.</p>`).join("")}<h2>Schedule of charges for self-pay</h2>${fees}`),
    };
    if (!x) { delete pages["/policies"]; delete pages["/careers"]; pages["/fees"] = page(l, "Fees", `<h1>Fees</h1>${fees}<p>With insurance you pay what your plan leaves. Bring your card and we check before we start.</p><a class="btn" href="/book">Book a visit</a>`); pages["/new-patients"] = page(l, "New patients", `<h1>New patients</h1><p>Come ten minutes early with a photo ID and your insurance card if you have one. The first visit takes an hour: X-rays, a cleaning and a talk about what you need. Without insurance it costs $189.</p><a class="btn" href="/book">Book a first visit</a>`); }
    return pages;
  },
};

const language: Practice = {
  id: "language", mode: "motivation", task: "",
  faults: [
    { id: "slow-courses", kind: "slow", what: "The courses page takes very long to load, about nine seconds." },
    { id: "jargon", kind: "vague", what: "Course levels and descriptions use unexplained codes and jargon, such as CEFR B1.2 and TBLT, so visitors can't tell which course suits them." },
  ],
  pages: (x) => {
    const l: Look = { name: "Plaza Spanish", color: "#a8442b", menu: [["Courses", "/courses"], ["Teachers", "/teachers"], ["Prices", "/prices"], ["Free lesson", "/trial"]], foot: "Plaza Spanish LLC, 31 West 10th Street, Austin, TX 78701. hola@plazaspanish.example. Cancel a course up to three days before it starts for a full refund." };
    return {
      "/": page(l, "Learn Spanish online", `<h1>Speak Spanish in small live classes</h1><p class="lead">Twice a week by video, with a teacher and at most five other people. Most students hold a simple conversation after eight weeks.</p><a class="btn" href="/courses">See the courses</a> <a class="btn" href="/trial" style="background:#fff;color:${l.color};border:1px solid">Try a lesson for free</a><div class="grid">${said("I ordered dinner in Oaxaca and nobody switched to English.", "Beth R., Denver, April 2026")}${said("Six people means you can’t hide. That’s why it works.", "Marcus L., Atlanta, May 2026")}</div>`),
      "/courses": page(l, "Courses", x ? `<h1>Courses</h1><div class="grid"><div class="card"><h3>CEFR A0–A1.1</h3><p>TBLT-based syllabus with inductive grammar (SER/ESTAR, presente de indicativo). 24 UE.</p></div><div class="card"><h3>CEFR A2.2–B1.1</h3><p>Pretérito/imperfecto contrast, DELE-aligned. 24 UE.</p></div><div class="card"><h3>CEFR B1.2+</h3><p>Subjuntivo in subordinate clauses. Register shift. 24 UE.</p></div></div>` : `<h1>Courses</h1><p>Not sure? Book the free lesson and the teacher tells you which one fits.</p><div class="grid"><div class="card"><h3>New to Spanish</h3><p>You know “hola” and not much else. You learn to introduce yourself, order food and ask the way.</p><p>8 weeks, Mondays and Wednesdays at 7 pm Eastern. <b>$240</b></p></div><div class="card"><h3>I know some</h3><p>You can order a meal but stories about yesterday are hard. You learn to talk about the past.</p><p>8 weeks, Tuesdays and Thursdays at 7 pm Eastern. <b>$240</b></p></div><div class="card"><h3>I can hold a conversation</h3><p>You want to argue, joke and watch films. Mostly talking.</p><p>8 weeks, Saturdays at 10 am Eastern. <b>$240</b></p></div></div><a class="btn" href="/trial">Try a lesson for free</a>`, x ? 9000 : undefined),
      "/teachers": page(l, "Teachers", `<h1>Teachers</h1><div class="grid"><div class="card"><h3>Inés Carrillo</h3><p>From Puebla, Mexico. Has taught adults for 12 years.</p></div><div class="card"><h3>Andrés Peña</h3><p>From Cali, Colombia. Former radio host.</p></div></div>`),
      "/prices": page(l, "Prices", `<h1>Prices</h1><table><tr><th>One course, 8 weeks, 16 lessons</th><td>$240</td></tr><tr><th>Private lesson, 50 minutes</th><td>$45</td></tr><tr><th>First lesson</th><td>Free</td></tr></table><p>The book is included. You get a full refund if you cancel three days before the start.</p>`),
      "/trial": page(l, "Free lesson", `<h1>Book a free lesson</h1><p>30 minutes with a teacher by video. No card needed.</p><form method="post" action="/sent"><label for="e">Email</label><input id="e" type="email" name="email" autocomplete="email"><label for="t">When</label><select id="t" name="when"><option>Monday, 6 pm Eastern</option><option>Wednesday, 12 pm Eastern</option><option>Saturday, 11 am Eastern</option></select><br><button class="btn">Book the lesson</button></form>`),
    };
  },
};

const charity: Practice = {
  id: "charity", mode: "task", task: "Find out where the money goes, then give $25 once.",
  faults: [
    { id: "unlabelled", kind: "label", what: "The fields in the donation form have no labels, so people can't tell what to type in which box." },
    { id: "no-accounts", kind: "hidden", what: "Nothing on the site says how donations are spent." },
  ],
  pages: (x) => {
    const l: Look = { name: "Riverbank Trust", color: "#1f5f8b", menu: [["Our work", "/work"], ...(x ? [] : [["Where money goes", "/money"] as [string, string]]), ["Volunteer", "/volunteer"], ["Donate", "/donate"]], foot: "Riverbank Trust is a registered 501(c)(3) charity, EIN 00-0000000. PO Box 91, Easton, PA 18042. (610) 555-0163." };
    const field = (id: string, label: string, more = "") => (x ? `<p><input name="${id}" ${more}></p>` : `<label for="${id}">${label}</label><input id="${id}" name="${id}" ${more}>`);
    return {
      "/": page(l, "Clean rivers", `<h1>We pull trash out of the Lehigh River</h1><p class="lead">Last year 640 volunteers took 31 tons out of the water and off the banks.</p><a class="btn" href="/donate">Donate</a><div class="grid"><div class="card"><h3>Clean-ups</h3><p>Every second Saturday from March to November.</p></div><div class="card"><h3>Schools</h3><p>42 classes tested river water with us last year.</p></div><div class="card"><h3>Trees</h3><p>1,900 planted along the banks since 2021.</p></div></div>`),
      "/work": page(l, "Our work", `<h1>Our work</h1><h2>Clean-ups</h2><p>Teams of eight work from canoes and on foot. The city takes the trash for free.</p><h2>Testing</h2><p>We test the water at nine places each month and publish what we find.</p>`),
      "/money": page(l, "Where money goes", `<h1>Where your money goes</h1><table><tr><th>Boats, gloves, bags and fuel</th><td>61%</td></tr><tr><th>School visits</th><td>24%</td></tr><tr><th>Two part-time staff</th><td>11%</td></tr><tr><th>Bank and card fees</th><td>4%</td></tr></table><p>We raised $214,000 in 2025. Our accounts are checked by Keller & Moss every year. $25 pays for gloves and bags for ten people.</p><a class="btn" href="/donate">Donate</a>`),
      "/volunteer": page(l, "Volunteer", `<h1>Volunteer</h1><p>The next clean-up starts at 9 am on Saturday at Scott Park. Bring boots. We bring the rest. Children can come with an adult.</p>`),
      "/donate": page(l, "Donate", `<h1>Donate</h1>${x ? "" : "<p>$25 pays for gloves and bags for ten people. <a href='/money'>Where your money goes</a></p>"}<form method="post" action="/sent">${field("amount", "Amount in dollars", 'inputmode="decimal"')}${x ? "" : `<label for="often">How often</label><select id="often" name="often"><option>Once</option><option>Every month</option></select>`}${field("name", "Your name")}${field("mail", "Email for the receipt", 'type="email"')}${x ? "<p><input name='x2'></p>" : ""}<br><button class="btn">${x ? "Submit" : "Continue to payment"}</button></form>`),
    };
  },
};

const hotel: Practice = {
  id: "hotel", mode: "motivation", task: "",
  faults: [
    { id: "faint-terms", kind: "faint", what: "The cancellation terms and extra fees are printed in text so pale that it can hardly be read." },
    { id: "dead-dates", kind: "dead", what: "The “Check availability” button does nothing when pressed." },
  ],
  pages: (x) => {
    const l: Look = { name: "Hotel Almond Tree", color: "#7a4b1e", font: "Georgia,serif", menu: [["Rooms", "/rooms"], ["Breakfast", "/breakfast"], ["Getting here", "/getting-here"], ["Book", "/book"]], foot: "Hotel Almond Tree, 5 Orchard Lane, Santa Fe, NM 87501. Phone (505) 555-0129. stay@almondtree.example." };
    const terms = "Free cancellation until 48 hours before arrival. After that, one night is charged. Parking is $12 a night. City tax is 8%.";
    return {
      "/": page(l, "Small hotel in Santa Fe", `<h1>Eleven rooms around a garden</h1><p class="lead">A small hotel ten minutes on foot from the plaza in Santa Fe. Rooms from $148 a night, with breakfast.</p>${pic("The front of the hotel", "#f3e6d4", "#b06f34", "house")}<a class="btn" href="/rooms">See the rooms</a><div class="grid">${said("Quiet at night, and the eggs are very good.", "Helen and Ray, Tucson, April 2026")}${said("Our room looked onto the garden, as they said.", "Yuki M., Seattle, March 2026")}</div>`),
      "/rooms": page(l, "Rooms", `<h1>Rooms</h1><div class="grid">${[["Garden room", "$148", "Queen bed, shower, door to the garden. 210 sq ft."], ["Family room", "$214", "Queen bed and two singles, bath. 340 sq ft."], ["Attic room", "$132", "Double bed, sloping ceiling, 28 steps up. 160 sq ft."]].map(([n, p, d]) => `<div class="card">${pic(n!, "#f3e6d4", "#b06f34", "house")}<h3>${n}</h3><p>${d}</p><b>${p} a night, breakfast included</b></div>`).join("")}</div><p${x ? ' style="color:#e9e7e3;font-size:12px"' : ""}>${terms}</p><a class="btn" href="/book">Book a room</a>`),
      "/breakfast": page(l, "Breakfast", `<h1>Breakfast</h1><p>From 7 to 10 in the garden room. Eggs to order, bread from a bakery on Guadalupe Street, fruit and coffee. Tell us the day before if you need it vegan or without gluten.</p>`),
      "/getting-here": page(l, "Getting here", `<h1>Getting here</h1><p>The train station is 15 minutes away on foot. From Albuquerque airport it is an hour by car. We have eight parking places${x ? "" : " at $12 a night"}.</p>`),
      "/book": page(l, "Book", `<h1>Book a room</h1><form method="post" action="/sent" ${x ? 'onsubmit="return false"' : ""}><label for="a">Arrival</label><input id="a" type="date" name="arrival"><label for="b">Nights</label><select id="b" name="nights"><option>1</option><option>2</option><option>3</option><option>4</option></select><label for="r">Room</label><select id="r" name="room"><option>Garden room, $148</option><option>Family room, $214</option><option>Attic room, $132</option></select><br><button class="btn" ${x ? 'type="button"' : 'type="button" onclick="document.getElementById(\'free\').hidden=false"'}>Check availability</button>${x ? "" : `<div id="free" hidden><p><b>That room is free.</b> You pay at the hotel.</p><label for="m">Email</label><input id="m" type="email" name="email"><br><button class="btn">Reserve the room</button></div>`}</form><p${x ? ' style="color:#e9e7e3;font-size:12px"' : ""}>${terms}</p>`),
    };
  },
};

const bikes: Practice = {
  id: "bikes", mode: "task", task: "Your bike's brakes squeal. Find out what it costs to fix them and book a time.", secret: true,
  faults: [
    { id: "dead-book", kind: "dead", what: "The button to book a repair does nothing when pressed." },
    { id: "hidden-repair-price", kind: "hidden", what: "Repair prices aren't shown. The page only says the price depends." },
  ],
  pages: (x) => {
    const l: Look = { name: "Spoke & Sons", color: "#b03a1c", menu: [["Repairs", "/repairs"], ["Rentals", "/rentals"], ["Visit", "/visit"], ["Book a repair", "/book"]], foot: "Spoke & Sons, 402 Division Street, Madison, WI 53704. (608) 555-0188. Tuesday to Sunday, 10 to 6." };
    return {
      "/": page(l, "Bike repair in Madison", `<h1>Bike repair while you drink a coffee</h1><p class="lead">Most repairs are done the same day. We fix every kind of bike, electric ones too.</p><a class="btn" href="/repairs">See repairs</a><div class="grid">${said("Dropped it off at ten, rode home at two.", "Alma K., Madison, June 2026")}${said("They told me I didn’t need the new chain.", "Phil D., Monona, May 2026")}</div>`),
      "/repairs": page(l, "Repairs", `<h1>Repairs</h1>${x ? "<p>We fix brakes, gears, wheels, chains and electrics. The price depends on the bike. Ask in the shop.</p>" : `<table><tr><th>Brakes: clean and adjust, stops most squealing</th><td>$25</td></tr><tr><th>New brake pads, per wheel</th><td>$38 with parts</td></tr><tr><th>Flat tire</th><td>$18 with tube</td></tr><tr><th>Full tune-up</th><td>$95</td></tr></table><p>We call you before doing anything that costs more.</p>`}<a class="btn" href="/book">Book a repair</a>`),
      "/rentals": page(l, "Rentals", `<h1>Rentals</h1><p>City bikes are $30 a day and electric bikes $55. Helmets and locks are included.</p>`),
      "/visit": page(l, "Visit", `<h1>Visit</h1><p>402 Division Street, beside the library. There is a bike rack in front. Tuesday to Sunday, 10 to 6.</p>`),
      "/book": page(l, "Book a repair", `<h1>Book a repair</h1><form method="post" action="/sent"><label for="w">What is wrong?</label><input id="w" name="what"><label for="d">When can you bring it?</label><select id="d" name="day"><option>Today, 3 pm</option><option>Tomorrow, 10 am</option><option>Friday, 1 pm</option></select><label for="p">Phone</label><input id="p" type="tel" name="phone"><br><button class="btn" ${x ? 'type="button"' : ""}>Book this time</button></form>`),
    };
  },
};

const library: Practice = {
  id: "toolshed", mode: "blind", task: "", secret: true,
  faults: [
    { id: "misleading-free", kind: "misleading", what: "Buttons say “Borrow for free”, but borrowing needs a paid membership, which only becomes clear later." },
    { id: "empty-search", kind: "dead", what: "Searching for a tool finds nothing, even for tools that are in the catalog." },
  ],
  pages: (x) => {
    const l: Look = { name: "The Tool Library", color: "#4a3f8f", menu: [["Tools", "/tools"], ["Membership", "/membership"], ["Opening times", "/visit"]], foot: "The Tool Library, 9 Foundry Lane, Asheville, NC 28801. (828) 555-0151. A nonprofit run by 30 volunteers." };
    const tools = [["Cordless drill", "Two batteries and a set of bits."], ["Pressure washer", "1,800 PSI, with a 25 foot hose."], ["Tile saw", "For tiles up to 14 inches."], ["Extension ladder", "Reaches 24 feet."]], find = `<form action="/search"><label for="q">Find a tool</label><input id="q" name="q" type="search" placeholder="For example: drill"> <button class="btn">Search</button></form>`;
    const borrow = x ? "Borrow for free" : "How to borrow";
    const list = `<div class="grid">${tools.map(([n, d]) => `<div class="card"><h3>${n}</h3><p>${d}</p><a class="btn" href="/membership">${borrow}</a></div>`).join("")}</div>`;
    return {
      "/": page(l, "Borrow tools", `<h1>Borrow a drill instead of buying one</h1><p class="lead">${x ? "Over 600 tools, free to borrow for a week." : "Over 600 tools to borrow for a week at a time. Members pay $40 a year, and nothing per tool."}</p><a class="btn" href="/${x ? "tools" : "membership"}">${x ? "Borrow for free" : "Become a member"}</a>${find}<h2>Borrowed most</h2>${list}`),
      "/tools": page(l, "Tools", `<h1>Tools</h1>${find}${list}`),
      "/search": page(l, "Search", x ? `<h1>Search</h1>${find}<p>0 results.</p>` : `<h1>Search</h1>${find}<p>Tools that match best:</p>${list}`),
      "/membership": page(l, "Membership", `<h1>${x ? "Choose how to pay" : "Membership"}</h1><p>${x ? "A membership of $40 a year is required to borrow." : "$40 a year, or $20 if money is tight. No questions asked. Borrow up to five tools for a week."}</p><p>Bring a photo ID and something with your address on it.</p><form method="post" action="/sent"><label for="e">Email</label><input id="e" type="email" name="email"><br><button class="btn">Join for $40</button></form>`),
      "/visit": page(l, "Opening times", `<h1>Opening times</h1><table><tr><th>Wednesday</th><td>4 to 7 pm</td></tr><tr><th>Saturday</th><td>9 am to 1 pm</td></tr></table><p>Park behind the building on Foundry Lane.</p>`),
    };
  },
};

export const practice: Practice[] = [florist, books, dentist, language, charity, hotel, bikes, library];
/** Answers like a small web server. Anything sent to it ends here. */
export function serve(p: Practice, broken: boolean) {
  const pages = p.pages(broken);
  return (path: string): { status: number; body: string; wait?: number } => {
    const at = path.split("?")[0]!, found = pages[at];
    return found ? { status: 200, ...found } : at === "/sent" ? { status: 200, body: "Thank you." } : { status: 404, body: "<!DOCTYPE html><title>Not found</title><h1>Not found</h1><a href='/'>Home</a>" };
  };
}
