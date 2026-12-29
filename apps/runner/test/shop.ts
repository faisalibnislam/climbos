// A small shop that needs its scripts, as most do: a menu, slides, lazy pictures, a cart, a search, a cookie notice, a newsletter over the page, and parts that try to reach out. Everything stays on this Mac.
import sharp from "sharp";
import type { Answer } from "./site.ts";

const picture = async (w: number, h: number, color: string, kind: "png" | "jpeg" = "jpeg") => await sharp({ create: { width: w, height: h, channels: 3, background: color } }).composite([{ input: Buffer.from(`<svg width="${w}" height="${h}"><circle cx="${w / 2}" cy="${h / 2}" r="${Math.min(w, h) / 3}" fill="white"/></svg>`) }])[kind]().toBuffer();
export const pictures = async (): Promise<Record<string, Buffer>> => ({ "/img/hero.jpg": await picture(2400, 1200, "#7a3b1d"), "/img/hero-small.jpg": await picture(800, 1200, "#7a3b1d"), "/img/mug.jpg": await picture(1600, 1600, "#1d5f7a"), "/img/cup.jpg": await picture(1600, 1600, "#5f7a1d"), "/img/late.png": await picture(900, 600, "#7a1d5f", "png"), "/img/paper.png": await picture(40, 40, "#f4efe6", "png"), "/img/slide.jpg": await picture(1200, 600, "#333333") });

const css = `@import "more.css";@import url('/css/print.css') print;
body{margin:0;font:16px/1.5 Georgia,serif;color:#222;background:#fff url("../img/paper.png")}
header{position:sticky;top:0;z-index:5;display:flex;gap:20px;align-items:center;padding:14px 24px;background:#fff;border-bottom:1px solid #ddd}
header nav a{margin-right:16px}.burger{display:none}.hero img{display:block;width:100%;height:360px;object-fit:cover}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:20px;padding:24px}.grid img{width:100%;height:auto}
.slides{position:relative;height:160px;overflow:hidden}.slide{display:none;position:absolute;inset:0;background-size:cover}.slide.on{display:block}
price-tag:not(:defined){visibility:hidden}.reveal{opacity:0}.reveal.in{opacity:1}.pop{position:fixed;inset:0;z-index:50;background:rgba(0,0,0,.6);display:grid;place-items:center}.pop>div{background:#fff;padding:40px}
.cookies{position:fixed;left:0;right:0;bottom:0;z-index:60;background:#222;color:#fff;padding:20px}.faint{color:#ddd;background:#fff}
@media(max-width:600px){header nav{display:none}.burger{display:block}.grid{grid-template-columns:1fr}}`;
const js = `const $ = (s) => document.querySelector(s);
customElements.define('price-tag', class extends HTMLElement { connectedCallback() { const r = this.attachShadow({ mode: 'open' }); r.innerHTML = '<style>b{color:rgb(200, 30, 30)}</style><b>$' + this.getAttribute('amount') + '</b> <slot></slot>'; } });
for (const e of document.querySelectorAll('[data-src]')) new IntersectionObserver((all, me) => { if (all[0].isIntersecting) { e.src = e.dataset.src; me.disconnect(); } }).observe(e);
for (const e of document.querySelectorAll('.reveal')) new IntersectionObserver((all) => { if (all[0].isIntersecting) e.classList.add('in'); }).observe(e);
let n = 0; const turn = () => document.querySelectorAll('.slide').forEach((s, i) => s.classList.toggle('on', i === n % 2)); turn(); document.querySelector('.turn')?.addEventListener('click', () => { n++; turn(); });
document.querySelector('.add')?.addEventListener('click', () => { $('.count').textContent = Number($('.count').textContent) + 1; fetch('/cart/add', { method: 'POST', body: '{}' }); });
const s = document.createElement('style'); document.head.append(s); s.sheet.insertRule('.byscript{color:rgb(10, 120, 40)}');
const c = $('canvas'); if (c) { const x = c.getContext('2d'); x.fillStyle = '#0a0'; x.fillRect(0, 0, 200, 80); }
if (!document.cookie.includes('cookies=no')) { const b = document.createElement('div'); b.className = 'cookies'; b.innerHTML = 'We use cookies. <button class=yes>Accept all</button> <button class=no>Reject all</button>'; document.body.append(b); b.querySelector('.no').onclick = () => { document.cookie = 'cookies=no'; b.remove(); }; }
if (location.pathname === '/') setTimeout(() => { const p = document.createElement('div'); p.className = 'pop'; p.innerHTML = '<div role=dialog><h2>Get 10% off</h2><button onclick="this.closest(\\'.pop\\').remove()">Close</button></div>'; document.body.append(p); document.body.style.overflow = 'hidden'; }, 300);
document.body.insertAdjacentHTML('beforeend', '<img src=x onerror="window.ranAgain=1">');`;
const page = (title: string, body: string): Answer => ({ body: `<!DOCTYPE html><html lang="en"><head><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="Mugs"><meta http-equiv="refresh" content="600;url=/elsewhere"><link rel="stylesheet" href="/css/shop.css"><link rel="icon" href="/favicon.ico"><link rel="preload" href="/other.js" as="script"></head>
<body onload="window.loadedOnce=1"><header><a href="/"><b>Kiln &amp; Co</b></a><nav><a href="/mugs">Mugs</a><a href="/about?utm_source=menu">About</a><a href="/delivery#abroad">Delivery</a><a href="javascript:void(0)" class="more" onclick="alert(1)">More</a><a href="/cart">Cart <span class="count">0</span></a><a href="/login">Log in</a></nav><button class="burger">Menu</button><form action="/search" role="search"><input type="search" name="q" placeholder="Search"><input type="hidden" name="token" value="secret-token"></form></header>${body}
<footer><a href="https://social.example/kiln">Follow us</a> <a href="mailto:hello@kiln.example">Write to us</a> <a href="#">Back to top</a> <a href="/gone-for-good">Old page</a></footer><script src="/shop.js"></script><noscript><p>Turn on scripts</p></noscript></body></html>` });
/** `asks` is from which opened page on the shop wants proof of a person. */
export const shop = (files: Record<string, Buffer>, o: { asks?: number } = {}) => {
  let opened = 0;
  return (r: { path: string }): Answer => {
    const path = r.path.split("?")[0]!, file = files[path];
    if (file) return { type: path.endsWith("png") ? "image/png" : "image/jpeg", body: file as never };
    switch (path) {
      case "/css/shop.css": return { type: "text/css", body: css };
      case "/css/more.css": return { type: "text/css", body: ".fromimport{letter-spacing:3px}.slide.two{background-image:url(/img/slide.jpg)}" };
      case "/css/print.css": return { type: "text/css", body: "body{color:#000}" };
      case "/shop.js": return { type: "text/javascript", body: js };
      case "/sprite.svg": return { type: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg"><symbol id="star" viewBox="0 0 10 10"><circle cx="5" cy="5" r="5"/></symbol></svg>` };
      case "/robots.txt": return { type: "text/plain", body: "User-agent: *\nDisallow: /secret" };
    }
    if (o.asks && !/^\/(map|x|other\.js|favicon\.ico)$/.test(path) && ++opened >= o.asks) return { status: 403, headers: { "cf-mitigated": "challenge" }, body: "<title>Just a moment...</title><p>Verify you are human" };
    switch (path) {
      case "/": return page("Kiln & Co", `<section class="hero"><picture><source media="(max-width:600px)" srcset="/img/hero-small.jpg"><img src="/img/hero.jpg" alt="A kiln"></picture></section><h1>Mugs that keep tea hot</h1><p class="byscript fromimport">Fired twice</p><p class="faint">Delivery takes nine weeks</p>
<div class="slides"><div class="slide one"><h2>Winter sale</h2></div><div class="slide two"><h2>New shapes</h2></div></div><button class="turn">Next slide</button>
<div class="grid"><a href="/mugs/tall"><img src="/img/mug.jpg" srcset="/img/mug.jpg 1600w" sizes="33vw" alt="Tall mug"></a><a href="/mugs/wide?variant=3"><img loading="lazy" src="/img/cup.jpg" alt="Wide mug"></a><svg width="20" height="20"><use href="/sprite.svg#star"/></svg></div>
<div style="height:1500px"></div><p class="reveal">Made in Leeds since 1950</p><img data-src="/img/late.png" alt="The workshop" width="450" height="300"><canvas width="200" height="80"></canvas><iframe src="/map" width="300" height="150" title="Map"></iframe><details><summary>Do they break?</summary><p>Rarely.</p></details>`);
      case "/mugs": return page("All mugs", `<h1>All mugs</h1><div class="grid"><a href="/mugs/tall">Tall mug <price-tag amount="24">each</price-tag></a><a href="/mugs/wide">Wide mug</a><a href="/secret">Secret</a></div>`);
      case "/mugs/tall": return page("Tall mug", `<h1>Tall mug</h1><price-tag amount="24">each</price-tag><p>Holds 350 ml.</p><select><option>Blue</option><option selected>Green</option></select><button class="add">Add to cart</button><a href="#sizes">Sizes</a><h2 id="sizes">Sizes</h2>`);
      case "/mugs/wide": return page("Wide mug", `<h1>Wide mug</h1><p>Ask us for the price.</p><button class="add">Add to cart</button><form action="/ask" method="post"><input name="email" type="email"><button>Send question</button></form>`);
      case "/about": return page("About us", "<h1>About us</h1><p>Two people and a kiln.</p>");
      case "/delivery": return page("Delivery", `<h1>Delivery</h1><p>Two days.</p><h2 id="abroad">Abroad</h2><p>Nine weeks.</p><p><a href="/mugs/tall">Read more</a> <a href="/cart">Read more</a> <a href="/gone-for-good">Read more</a></p><a href="/mugs/wide"><img src="/img/cup.jpg" style="width:300px;height:90px"></a><a href="javascript:void(0)" style="display:inline-block;width:30px;height:30px"></a>`);
      case "/map": return { body: "<body style='background:#cde;margin:0'><h1>A map</h1></body>" };
      default: return { status: 404, body: "<h1>Not found</h1>" };
    }
  };
};
