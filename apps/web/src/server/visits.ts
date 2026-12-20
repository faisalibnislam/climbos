// The script a team puts on its own website. Under 3 KB, no cookies, and it remembers a visitor only after they agreed. Kept as text, so nothing has to build it.

export type VisitsSite = { key: string; /** climbOS's own address. */ url: string; /** Count only after they agree. */ ask: boolean; /** Null when the website asks in its own way. */ words: { question: string; yes: string; no: string; link?: string } | null };

/*
What a website can use: climbos.agree() and climbos.refuse() from its own banner, climbos.id() for its own server, climbos.state() is off, asking, yes or no, and the event "climbos:ready".
It stays off inside another page, for a browser that asks not to be tracked, and for test visitors. A ticket from an email leaves the address bar in every case, and is used only with a yes.
Names are one letter, so it stays small. l: where a yes or no is kept. I: the visitor. P: the page being read. T: since when it is seen. N: the first view was sent. B: our banner. k: the ticket. R: the website before. U: campaign tags. S: the state.
W: keep the answer. H: listen. X: random. O: may count. Z: send. V: a view. Q: the time on a page ends. M: the page may have changed. Y: yes. F: no. E: an element. A: the banner.
*/
const CODE = `((w,d,n,c)=>{
let l,I,P,T,N,B,k,R,U={},S="off",h=w.location,y=w.history,K="climbos",m=/[?&]cv=([\\w-]+)/.exec(h.search),q=new URLSearchParams(h.search),g,
H=(o,t,f)=>o.addEventListener(t,f,!0),
X=()=>Array.from(w.crypto.getRandomValues(new Uint8Array(16)),b=>(b+256).toString(16).slice(1)).join(""),
O=()=>S!="off"&&S!="no"&&(I||!c.ask),
Z=(t,x)=>{
w.fetch(c.url+"/api/visit",{method:"POST",keepalive:!0,credentials:"omit",body:JSON.stringify({key:c.key,visitor:I,ticket:I&&k,hits:[{id:X(),kind:t,page:P,...x}]})}).catch(()=>{});
if(I)k=void 0},
V=()=>{if(O()){Z("view",N?{from:h.hostname}:{from:R,utm:U});N=1;T=d.hidden?0:Date.now()}},
Q=()=>{let x=T&&Math.round((Date.now()-T)/1e3);T=0;x&&O()&&Z("time",{seconds:x})},
M=()=>{if(h.pathname!=P){Q();P=h.pathname;V()}},
W=v=>{try{l[K]=v}catch{}},
Y=()=>{if(S!="off"){B?.remove();if(!I)W((I=X())+"|"+Date.now());S="yes";N||V()}},
F=()=>{if(S!="off"){B?.remove();I&&Z("bye");I=void 0;W(S="no")}},
E=(t,x,s)=>{let e=d.createElement(t);e.textContent=x;e.style.cssText=s;return e},
A=()=>{
if(!d.body)return H(d,"DOMContentLoaded",A);
if(S!="asking")return;
let o=c.words,b="font:inherit;color:inherit;margin:12px 8px 0 0;padding:8px 14px;border:1px solid #767676;border-radius:8px;background:#fff",u=E("button",o.yes,b),v=E("button",o.no,b),a;
B=E("section",o.question+" ","position:fixed;z-index:2147483647;left:16px;bottom:16px;max-width:min(360px,100vw - 66px);padding:16px;border:1px solid #767676;border-radius:12px;background:#fff;color:#1a1a1a;font:15px/1.45 system-ui");
B.setAttribute("aria-label",o.question);
if(o.link){a=E("a",new URL(o.link).hostname,"color:inherit");a.href=o.link;B.append(a)}
u.onclick=Y;v.onclick=F;B.append(E("br"),u,v);d.body.append(B)};
if(m){k=m[1];try{y.replaceState(y.state,"",h.pathname+h.search.replace(/([?&])cv=[\\w-]+&?/,"$1").replace(/[?&]$/,"")+h.hash)}catch{}}
for(let x of["source","medium","campaign"])U[x]=q.get("utm_"+x)?.slice(0,80);
try{R=new URL(d.referrer).hostname}catch{}
w[K]={agree:Y,refuse:F,id:()=>I||null,state:()=>S};
if(!(w.top!=w||n.webdriver||w.webkit?.messageHandlers?.wg||n.globalPrivacyControl||n.doNotTrack==1||w.doNotTrack==1)){
S="asking";
try{l=w.localStorage;m=(l[K]||"").split("|");if(m[0]=="no")S="no";else if(m[1]>Date.now()-34128e6){I=m[0];S="yes"}}catch{}
P=h.pathname;c.words&&c.ask&&A();
d.prerendering?H(d,"prerenderingchange",V):V();
H(d,"visibilitychange",()=>{d.hidden?Q():T=N&&(T||Date.now())});H(w,"pagehide",Q);H(w,"popstate",M);
g=y.pushState;y.pushState=(...a)=>{g.apply(y,a);M()};
H(d,"click",e=>{e=e.target.closest?.("[data-climbos]");e&&e.tagName!="FORM"&&O()&&Z("click",{name:e.getAttribute("data-climbos")})});
H(d,"submit",e=>{let a=x=>e.target.getAttribute(x);O()&&Z("form",{name:a("data-climbos")||a("name")||a("id")||"Form"})})}
w.dispatchEvent(new Event(K+":ready"))
})(window,document,navigator,`;
/** The whole file for one website. */
export const visitsScript = (s: VisitsSite) => `${CODE.replace(/\n/g, "")}${JSON.stringify(s)});`;
