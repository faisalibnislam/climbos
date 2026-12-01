// climbos-site.js: the script a team puts on its own websites (docs/site-intent.md).
// Served by the relay at /site/<site key>.js with that site's settings in place
// of __CLIMBOS_CONFIG__ (renderScript in site.ts). No dependencies; under 3 KB
// gzipped (site.test.ts checks).
//
// - Do Not Track or Global Privacy Control: nothing at all, ever.
// - Before consent: nothing stored or sent. A site that turns strict mode off
//   sends an anonymous page view (no id, no click id) and nothing more.
// - Consent comes from its own banner (mode "banner") or from the site's
//   consent tool calling climbos.consent(true) (mode "external"). A refusal is
//   remembered (climbos:c = 0) so the banner doesn't return; nothing else is.
// - After consent: a random first-party id (localStorage climbos:id), page
//   views, time on page, forms with an email field (the email only, to know
//   who it is), clicks on elements with data-climbos-cta, and the climbOS
//   click id from an outreach link (climbos_cid, removed from the address bar).
// - Config: k site key, u collect URL, m consent mode, s strict (1/0),
//   b banner text, l privacy policy link.

export const SITE_SCRIPT = `(function(w,d,C){
var N=navigator,api=w.climbos,q=(api&&api.q)||[];
if(api&&api._)return;
var S;try{S=w.localStorage}catch(e){}
function g(k){try{return S?S.getItem('climbos:'+k):null}catch(e){return null}}
function s(k,v){try{if(S){if(v==null)S.removeItem('climbos:'+k);else S.setItem('climbos:'+k,v)}}catch(e){}}
var off=N.doNotTrack=='1'||w.doNotTrack=='1'||N.globalPrivacyControl===true;
var id=null,on=false,cid=null,bn=null,vis=0,since=null,path=null;
try{var u=new URL(location.href),c=u.searchParams.get('climbos_cid');if(c!==null){u.searchParams.delete('climbos_cid');history.replaceState(history.state,'',u.pathname+u.search+u.hash);if(/^[a-f0-9]{24}$/.test(c))cid=c}}catch(e){}
function P(){return location.pathname.slice(0,300)}
function ref(){try{var h=new URL(d.referrer).hostname;return h&&h!=location.hostname?h:void 0}catch(e){}}
function send(ev){var b={e:[ev]};if(on)b.a=id;var t=JSON.stringify(b);
if(!(N.sendBeacon&&N.sendBeacon(C.u,t))){try{fetch(C.u,{method:'POST',body:t,keepalive:true,mode:'no-cors',credentials:'omit'})}catch(e){}}}
function pv(){path=P();vis=0;since=d.visibilityState=='hidden'?null:Date.now();var e={t:'pv',p:path},r=ref();if(r)e.r=r;if(on&&cid){e.cid=cid;cid=null}send(e)}
function flush(){if(!on)return;if(since!==null){vis+=Date.now()-since;since=null}if(vis>=1000){send({t:'lv',p:path,ms:vis});vis=0}}
function start(){if(on)return;on=true;id=g('id');
if(!id||!/^[a-z0-9]{16,32}$/.test(id)){id='';var r=new Uint8Array(20);crypto.getRandomValues(r);for(var i=0;i<20;i++)id+=(r[i]%36).toString(36);s('id',id)}
pv()}
function stop(){flush();on=false;id=null;s('id',null)}
function hide(){if(bn){bn.remove();bn=null}}
function consent(v){if(off)return;hide();if(v){s('c','1');start()}else{s('c','0');if(on)stop()}}
function identify(em,f){if(on&&typeof em=='string'&&/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(em.trim()))send({t:'fm',p:P(),em:em.trim(),l:f?String(f).slice(0,80):void 0})}
function banner(){if(!d.body){d.addEventListener('DOMContentLoaded',banner);return}
bn=d.createElement('div');bn.setAttribute('role','region');bn.setAttribute('aria-label','Privacy choice');bn.setAttribute('data-climbos-banner','');
bn.style.cssText='position:fixed;z-index:2147483647;left:16px;right:16px;bottom:16px;max-width:480px;margin:0 auto;padding:16px;background:#fff;color:#111;border:1px solid #d4d4d4;border-radius:12px;box-shadow:0 4px 24px rgba(0,0,0,.12);font:14px/1.45 system-ui,sans-serif';
var p=d.createElement('p');p.style.margin='0 0 12px';p.textContent=C.b||'May we remember your visits to this site? It shows us which pages help, and links them to you if you send us a form. Nothing is shared with other companies.';
if(C.l){var a=d.createElement('a');a.href=C.l;a.textContent='Privacy policy';a.style.cssText='color:inherit;margin-left:4px';p.appendChild(a)}
bn.appendChild(p);
[['Accept',1],['Decline',0]].forEach(function(x){var b=d.createElement('button');b.type='button';b.textContent=x[0];b.style.cssText='margin-right:8px;padding:8px 16px;border-radius:8px;border:1px solid #111;background:#fff;color:#111;font:inherit;cursor:pointer';b.onclick=function(){consent(x[1])};bn.appendChild(b)});
d.body.appendChild(bn)}
function nav(){if(P()==path)return;if(on){flush();pv()}else if(!C.s&&!off)pv()}
api={_:1,consent:consent,identify:identify,cta:function(l){if(on)send({t:'ct',p:P(),l:String(l).slice(0,80)})}};
w.climbos=api;
if(off)return;
d.addEventListener('visibilitychange',function(){if(d.visibilityState=='hidden')flush();else if(on)since=Date.now()});
w.addEventListener('pagehide',flush);
d.addEventListener('submit',function(e){var f=e.target;if(!on||!f||!f.querySelector||f.hasAttribute('data-climbos-ignore'))return;
var x=f.querySelector('input[type=email]');if(!x){var l=f.querySelectorAll('input');for(var i=0;i<l.length;i++)if(/e-?mail/i.test(l[i].name||l[i].id||'')){x=l[i];break}}
if(x)identify(x.value,f.getAttribute('name')||f.id)},true);
d.addEventListener('click',function(e){var t=e.target&&e.target.closest&&e.target.closest('[data-climbos-cta]');if(on&&t)send({t:'ct',p:P(),l:(t.getAttribute('data-climbos-cta')||t.textContent||'').trim().slice(0,80)})},true);
var hp=history.pushState;history.pushState=function(){var r=hp.apply(this,arguments);nav();return r};w.addEventListener('popstate',nav);
var c0=g('c');
if(c0=='1')start();else{if(!C.s)pv();if(c0!='0'&&C.m=='banner')banner()}
for(var i=0;i<q.length;i++)consent(q[i]);
})(window,document,__CLIMBOS_CONFIG__);
`;

