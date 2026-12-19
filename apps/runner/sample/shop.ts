// Larkmoor Tea, an invented shop for the example report on climbos.app. Its faults are real: the visitors run into them.
import type { Answer } from "../test/site.ts";

const tin = (lid: string, body: string, w = 150) => `<svg width="${w}" viewBox="0 0 150 190" aria-hidden="true"><rect x="18" y="26" width="114" height="156" rx="10" fill="${body}"/><rect x="12" y="10" width="126" height="28" rx="8" fill="${lid}"/><rect x="34" y="78" width="82" height="62" rx="4" fill="#fffaf0"/><path d="M75 128c-18-8-22-24-12-38 14 6 20 20 12 38zm0 0c2-16 10-26 24-30 2 16-8 28-24 30z" fill="${body}"/></svg>`;
const css = `*{box-sizing:border-box}body{margin:0;font:17px/1.55 "Avenir Next",Avenir,sans-serif;color:#2b2a26;background:#fffaf0}a{color:inherit}
header{display:flex;gap:26px;align-items:center;padding:18px 44px;border-bottom:1px solid #e9dfca}header b{font:600 23px Georgia,serif;margin-right:auto}header a{text-decoration:none;padding:6px 0}
main{max-width:1120px;margin:0 auto;padding:44px}h1{font:500 50px/1.1 Georgia,serif;margin:0 0 18px;max-width:560px}h2{font:500 30px/1.2 Georgia,serif;margin:0 0 12px}p{margin:0 0 16px;max-width:560px}
.hero{display:flex;gap:40px;align-items:center;padding:22px 0 40px}.hero>div{flex:1}.art{display:flex;justify-content:center;gap:14px;background:#e7ecd8;border-radius:18px;padding:40px 20px}
.btn{display:inline-block;border:0;font:inherit;font-weight:600;background:#31543d;color:#fff;border-radius:999px;padding:13px 26px;text-decoration:none;cursor:pointer;margin:0 8px 10px 0}.ghost{background:transparent;color:#31543d;box-shadow:inset 0 0 0 1.5px #31543d}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:22px}.card{background:#fff;border:1px solid #eee3cd;border-radius:16px;padding:22px}.card svg{display:block;margin:0 auto 14px}.card b{display:block;font:600 20px Georgia,serif}.price{font-weight:600;margin:6px 0 14px}
.faint{font-size:12px;color:#d3c7ae}.total{display:flex;justify-content:space-between;max-width:440px;border-top:1px solid #eadfc8;padding:11px 0}input{display:block;font:inherit;width:100%;max-width:440px;height:46px;border:1px solid #cfc3a8;border-radius:10px;padding:0 12px;margin:6px 0 16px;background:#fff}
@media(max-width:640px){header{padding:14px 18px;gap:16px;font-size:15px;flex-wrap:wrap}header b{width:100%;font-size:21px}main{padding:22px 18px}h1{font-size:36px}.hero{flex-direction:column;align-items:stretch;gap:24px;padding-top:6px}.grid{grid-template-columns:1fr}}`;
const page = (title: string, body: string): Answer => ({ body: `<!DOCTYPE html><html lang="en"><head><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body>
<header><b>Larkmoor Tea</b><a href="/teas">Teas</a><a href="/subscribe">Subscribe</a><a href="/about">About</a><a href="/basket">Basket</a></header><main>${body}</main></body></html>` });
const card = (name: string, note: string, price: string, art: string) => `<div class=card>${art}<b>${name}</b><span>${note}</span><div class=price>${price}</div><a class="btn" style="margin:0" href="/basket">Add ${name}</a></div>`;

export function shop(path: string): Answer {
  switch (path) {
    case "/": return page("Larkmoor Tea: loose tea, posted in tins", `<div class=hero><div><h1>Loose tea, posted to you in tins</h1><p>Twelve teas from four family farms. Order one tin, or have a new one arrive each month.</p>
<button class=btn>Find my tea</button><a class="btn ghost" href="/teas">See all teas</a></div><div class=art>${tin("#31543d", "#7d9a5b")}${tin("#8a4b2a", "#d08c4e")}</div></div>
<h2>Where it comes from</h2><p>We buy straight from four farms in Assam, Darjeeling, Uji and Nuwara Eliya, and pack every tin in Larkmoor the week it ships.</p>`);
    case "/teas": return page("All teas", `<h1>All teas</h1><div class=grid>${card("Morning Lark", "Strong black tea, good with milk", "$14", tin("#8a4b2a", "#d08c4e", 110))}${card("Green Hollow", "Second flush kabusecha, umami-forward", "$19", tin("#31543d", "#7d9a5b", 110))}${card("Late Ember", "Caffeine-free, with orange and clove", "$13", tin("#5b2c3c", "#b3586a", 110))}</div>`);
    case "/subscribe": return page("Subscribe", `<h1>A new tin every month</h1><p>We choose a tea, you tell us what you liked. $16 a month.</p><a class=btn href="/basket">Start a subscription</a><p class=faint>Renews for 12 months. Cancel by post up to 30 days before your renewal date.</p>`);
    case "/about": return page("About", `<h1>Four farms, one packing table</h1><p>Larkmoor Tea is run by two sisters. We visit each farm every year and print the picking date on every tin.</p>`);
    case "/basket": return page("Basket", `<h1>Your basket</h1><div class=total><span>1 tin</span><span>$14.00</span></div><div class=total><span>Delivery and handling</span><span>$9.50</span></div><div class=total><b>Total</b><b>$23.50</b></div>
<form method=post action="/order" style="margin-top:22px"><label>Email<input name=email type=email></label><label>Address<input name=address></label><button class=btn>Place order</button></form>`);
    default: return { status: 404, body: "Not found" };
  }
}
