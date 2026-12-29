// What runs inside a page of a website while a copy of it is saved: it gives the page back as it stands now, without anything that could run or reach out.
// Kept as text, like the engine's own scripts, so that no build step puts a helper of its own in it. An address the copy will need is written as climb-<mark>-<kind>:<address>; and gets its place in keep.ts, once it is known which pages and files there are.

/** Rewrites every address in a piece of CSS. `place` gets the full address and says what stands there instead. */
export const CSS_PLACES = String.raw`(css, base, place) => {
  const bare = (s) => (/^["']/.test(s) ? s.slice(1, -1) : s).replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi, (_, h, c) => (h ? String.fromCodePoint(Math.min(parseInt(h, 16) || 65533, 0x10ffff)) : c)).trim();
  const put = (raw) => { const s = bare(raw); if (!s || s[0] === '#' || /^data:/i.test(s)) return s.startsWith('data:') || s[0] === '#' ? s : 'data:,'; let u; try { u = new URL(s, base); } catch { return 'data:,'; } if (u.hash && u.href.split('#')[0] === base.split('#')[0]) return u.hash; return place(u.href); };
  const quoted = (s) => '"' + s.replace(/["\\\n]/g, (c) => '\\' + c.charCodeAt(0).toString(16) + ' ') + '"';
  return css.replace(/\/\*[\s\S]*?(?:\*\/|$)|@import\s+(?:url\(\s*)?("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[^\s;)"']+)\s*\)?|url\(\s*("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|(?:\\[\s\S]|[^)"'\\\s])*)\s*\)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|:not\(\s*:defined\s*\)|:defined\b/gi, (all, sheet, file) =>
    all.startsWith('/*') ? '' : sheet !== undefined ? '@import ' + quoted(put(sheet)) : file !== undefined ? 'url(' + quoted(put(file)) + ')' : /^:not/i.test(all) ? ':not(*)' : /^:defined/i.test(all) ? ':is(*)' : all);
}`;

/** Marks what only a picture can keep, such as a film or a drawing a script made, and says how many there are. */
export const MARK_MOVING = String.raw`(name) => {
  let n = 0;
  const look = (root) => { for (const e of root.querySelectorAll('*')) {
    if (e.shadowRoot) look(e.shadowRoot);
    if (!/^(canvas|video|iframe|embed|object)$/i.test(e.localName) || n >= 12) continue;
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    if (r.width >= 24 && r.height >= 24 && s.visibility !== 'hidden' && Number(s.opacity) > 0) e.setAttribute(name, String(n++));
  } };
  look(document); return n;
}`;

/**
 * The page itself. Beside its HTML it gives the size each picture is shown at, the text of sheets the browser holds, and how many layers that covered the page it took away: nobody could close one, since what closes it is a script.
 * A page's own code may have changed what the browser offers here. That can spoil only that page's copy: whatever comes back is served without scripts and without a way out.
 */
export const CAPTURE = String.raw`async ([mark, shots, NOTHING]) => {
  const places = ${CSS_PLACES}, base = document.baseURI, here = location.href.split('#')[0];
  const code = (u) => encodeURIComponent(u).replace(/['()*!~]/g, (c) => '%' + c.charCodeAt(0).toString(16)), to = (kind, u) => 'climb-' + mark + '-' + kind + ':' + code(u) + ';';
  const abs = (u) => { try { return new URL(u, base).href; } catch { return null; } }, css = (t, at) => places(t, at || base, (u) => to('f', u)).replace(/<\/(?=style)/gi, '<\\/');
  const needs = {}, sheets = {}, inline = {};
  const shown = (u, w, h, may) => { const x = (needs[u] = needs[u] || { w: 0, h: 0, may: true }); x.w = Math.max(x.w, w); x.h = Math.max(x.h, h); x.may = x.may && may; };
  const rulesOf = (sheet) => { try { return Array.from(sheet.cssRules).map((r) => r.cssText).join('\n'); } catch { return null; } };
  const parsed = (t) => { try { const s = new CSSStyleSheet(); s.replaceSync(t); return s.cssRules.length; } catch { return -1; } };

  // Whatever lies over the page and only a script would close: a newsletter, a cookie notice without a no, a chat.
  const view = innerWidth * innerHeight, over = new Set(), letters = (document.body ? document.body.innerText : '').length;
  const parts = (root, out) => { for (const e of root.querySelectorAll('*')) { out.push(e); if (e.shadowRoot) parts(e.shadowRoot, out); } return out; }, all = parts(document, []);
  for (const e of all) {
    const s = getComputedStyle(e);
    if (s.position !== 'fixed' && !(e.localName === 'dialog' && e.open)) continue;
    if (s.display === 'none' || s.visibility === 'hidden' || s.pointerEvents === 'none' && Number(s.opacity) === 0) continue;
    const r = e.getBoundingClientRect(), wide = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)), high = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)), said = (e.innerText || '').slice(0, 3000);
    // An app that keeps the whole page in one fixed box isn't something that lies over it.
    if (letters && (e.innerText || '').length > letters * 0.6 && !/^(dialog|alertdialog)$/.test(e.getAttribute('role') || '') && e.localName !== 'dialog') continue;
    const asks = /cookie|consent|tracking/i.test(said) && /\b(accept|agree|allow|reject|decline|ok|okay|got it|privacy|policy|preferences)\b/i.test(said) && said.length < 2500 && r.top > 0, dialog = e.localName === 'dialog' || /^(dialog|alertdialog)$/.test(e.getAttribute('role') || '') || e.getAttribute('aria-modal') === 'true' || !!e.querySelector('[aria-modal="true"],[role=dialog]');
    // A picture that stands behind the whole page lies over nothing.
    const at = document.elementFromPoint(innerWidth / 2, innerHeight / 2), front = !!at && (e === at || e.contains(at) || (e.getRootNode() !== document && e.getRootNode().host.contains(at)));
    if ((wide * high > view * 0.4 && front) || (dialog && wide * high > view * 0.08) || asks) over.add(e);
  }
  // A page is often held still while something lies over it.
  const locked = over.size ? [document.body, document.documentElement].filter((e) => { const s = getComputedStyle(e); return /hidden|clip/.test(s.overflowY) || s.position === 'fixed'; }) : [];

  const VOID = { 'http-equiv': 1, srcset: 1, sizes: 1, loading: 1, integrity: 1, nonce: 1, crossorigin: 1, referrerpolicy: 1, ping: 1, target: 1, download: 1, autofocus: 1, formaction: 1, formmethod: 1, formtarget: 1, srcdoc: 1, autoplay: 1, controls: 1, poster: 1, fetchpriority: 1, imagesrcset: 1, is: 1 };
  const GONE = /^(script|noscript|template|base|object|embed|applet|param|source|track|frame|frameset|portal|animate|set|animatetransform|animatemotion)$/i;
  const linkOf = (raw, own) => {
    const t = raw.trim();
    if (/^(mailto|tel|sms):/i.test(t)) return t;
    const u = abs(t);
    if (!u || !/^https?:/i.test(u)) return NOTHING;
    const [page, part] = [u.split('#')[0], u.split('#').slice(1).join('#')];
    if (page === here && u.includes('#') && !/^!?\//.test(part)) {
      let id = part; try { id = decodeURIComponent(part); } catch {}
      if (!part || part === 'top') return /\b(top|up|start)\b|\u2191|\u25b2/i.test(own.innerText || own.getAttribute('aria-label') || '') ? '#top' : NOTHING;
      return document.getElementById(id) || document.getElementsByName(id).length ? '#' + part : NOTHING;
    }
    return to('l', u);
  };
  const copyOf = (node) => {
    if (node.nodeType === 3) return document.createTextNode(node.data);
    if (node.nodeType !== 1 || over.has(node)) return null;
    const tag = node.localName.toLowerCase(), svg = node.namespaceURI === 'http://www.w3.org/2000/svg';
    if (GONE.test(tag) || (tag === 'input' && node.type === 'hidden')) return null;
    if (tag === 'link') {
      if (!/\bstylesheet\b/i.test(node.rel) || node.disabled || !node.href || /\balternate\b/i.test(node.rel)) return null;
      const text = node.sheet && rulesOf(node.sheet); if (text !== null && node.sheet) sheets[node.href] = text;
      const l = quiet.createElement('link'); l.setAttribute('rel', 'stylesheet'); l.setAttribute('href', to('f', node.href)); if (node.media) l.setAttribute('media', node.media); return l;
    }
    if (tag === 'meta') { const k = (node.getAttribute('name') || node.getAttribute('property') || '').toLowerCase(); if (!/^(viewport|description|robots|theme-color|color-scheme|og:title|og:description)$/.test(k)) return null; }
    // Parsed apart, so nothing it names is asked for while the copy is made.
    const el = quiet.createElementNS(node.namespaceURI, node.nodeName.includes(':') ? node.nodeName : node.localName);
    for (const a of Array.from(node.attributes)) {
      const k = a.name.toLowerCase(), v = a.value;
      if (k.startsWith('on') || VOID[k] || k.startsWith('data-climb') || (v.length > 4000 && !/^(d|points|style|class|href|xlink:href|src)$/.test(k)) || (k === 'src' && tag !== 'img') || (k === 'data' && tag === 'object') || k === 'background' || k === 'action' || k === 'method' || k === 'enctype' || k === 'href' || k === 'xlink:href') continue;
      if (k === 'src') continue;
      try { el.setAttributeNS(a.namespaceURI, a.name, k === 'style' || (svg && /url\(/i.test(v)) ? css(v) : v); } catch {}
    }
    if (node.style && node.getAttribute('style') === null && node.style.cssText) el.setAttribute('style', css(node.style.cssText));
    const raw = node.getAttribute('href') ?? node.getAttribute('xlink:href');
    if (raw !== null) {
      if (tag === 'a' || tag === 'area') el.setAttribute('href', linkOf(raw, node));
      else if (svg && raw[0] === '#') el.setAttribute('href', raw);
      else if (svg && /^(use|image|feimage)$/.test(tag)) { const u = abs(raw); if (u) { const [f, id] = u.split('#'); el.setAttribute('href', /^data:/i.test(u) ? u : f === here ? '#' + id : to('f', f) + (id ? '#' + id : '')); } }
    }
    if (tag === 'form') { el.setAttribute('action', to('l', abs(node.getAttribute('action') || '') || here)); el.setAttribute('method', 'get'); }
    if (tag === 'img' || (tag === 'input' && node.type === 'image')) {
      const u = node.currentSrc || node.src, r = node.getBoundingClientRect(), wide = node.naturalWidth || 0, s = getComputedStyle(node);
      if (u && wide > 0) {
        // Cropped to its box or not, it needs as many pixels as the box shows of it.
        const cover = s.objectFit === 'cover', k = r.width && r.height ? (cover || s.objectFit === 'fill' ? Math.max(r.width / wide, r.height / node.naturalHeight) : Math.min(r.width / wide, r.height / node.naturalHeight)) : 0;
        if (/^blob:/i.test(u)) { try { const c = document.createElement('canvas'); c.width = wide; c.height = node.naturalHeight; c.getContext('2d').drawImage(node, 0, 0); inline[u] = c.toDataURL('image/png'); } catch {} }
        if (/^data:/i.test(u) && u.length < 200000) el.setAttribute('src', u);
        else { const long = /^data:/i.test(u), key = long ? 'held:' + Math.random().toString(36).slice(2) : u; if (long) inline[key] = u; shown(key, wide * k, node.naturalHeight * k, true); el.setAttribute(tag === 'img' ? 'srcset' : 'src', tag === 'img' ? to('i', key + '|' + wide) : to('f', key)); }
      } else if (u && node.complete) el.setAttribute('src', to('f', 'missing:'));
    }
    if (tag === 'input' && node.type !== 'password' && node.type !== 'file') { if (/^(checkbox|radio)$/.test(node.type)) { el.toggleAttribute('checked', node.checked); } else if (node.type !== 'image' && node.value) el.setAttribute('value', node.value); }
    if (tag === 'option') el.toggleAttribute('selected', node.selected);
    if (tag === 'details' || tag === 'dialog') el.toggleAttribute('open', node.open);
    if (node.hasAttribute('popover')) try { if (node.matches(':popover-open')) el.removeAttribute('popover'); } catch {}
    const shot = node.getAttribute(shots);
    if (shot !== null) { el.setAttribute('style', (el.getAttribute('style') || '') + ';background:' + 'url("' + to('f', 'shot:' + shot) + '") center / 100% 100% no-repeat'); if (tag === 'iframe') el.setAttribute('sandbox', ''); }
    if (shot !== null && tag === 'canvas') { el.setAttribute('width', node.width); el.setAttribute('height', node.height); }
    // A video without its film would be 300 by 150.
    if (tag === 'video' && node.videoWidth) { const r = node.getBoundingClientRect(); el.setAttribute('width', Math.round(r.width)); el.setAttribute('height', Math.round(r.height)); }
    if (tag === 'style') {
      if (node.sheet && node.sheet.disabled) return null;
      const own = node.textContent, live = node.sheet && !svg ? rulesOf(node.sheet) : null;
      // Libraries add rules that the text doesn't have.
      el.textContent = css(live !== null && (!own.trim() || node.sheet.cssRules.length !== parsed(own)) ? live : own);
      return el;
    }
    if (tag === 'textarea') { el.textContent = node.value; return el; }
    if (tag === 'iframe') return el;
    if (node.shadowRoot) {
      const t = quiet.createElement('template'); t.setAttribute('shadowrootmode', 'open');
      for (const sheet of node.shadowRoot.adoptedStyleSheets || []) { const s = quiet.createElement('style'); s.textContent = css(rulesOf(sheet) || ''); t.content.append(s); }
      for (const c of node.shadowRoot.childNodes) { const x = copyOf(c); if (x) t.content.append(x); }
      el.append(t);
    }
    for (const c of node.childNodes) { const x = copyOf(c); if (x) el.append(x); }
    if (locked.includes(node)) el.setAttribute('style', (el.getAttribute('style') || '') + ';overflow:visible!important;position:static!important;height:auto!important');
    return el;
  };
  const quiet = document.implementation.createHTMLDocument('');
  // Backgrounds: only one that is stretched to its box can be made smaller without moving anything.
  for (const e of all) for (const part of [null, '::before', '::after']) {
    const s = getComputedStyle(e, part), image = s.backgroundImage;
    if (!image || !image.includes('url(')) continue;
    const r = e.getBoundingClientRect(), fits = /^(cover|contain|100%( 100%| auto)?)$/.test(s.backgroundSize);
    for (const m of image.matchAll(/url\("?((?:[^"\\)]|\\.)*)"?\)/g)) { const u = abs(m[1]); if (u && !/^data:/i.test(u)) shown(u, r.width, r.height, fits && !part); }
  }
  const html = copyOf(document.documentElement), head = html.querySelector('head') || html;
  for (const sheet of document.adoptedStyleSheets || []) { const s = quiet.createElement('style'); s.textContent = css(rulesOf(sheet) || ''); head.append(s); }
  // The picture of the page that is taken next shows it as it is in the copy.
  for (const e of over) e.style.setProperty('display', 'none', 'important');
  for (const e of locked) e.style.setProperty('overflow', 'visible', 'important');
  const set = quiet.createElement('meta'); set.setAttribute('charset', 'utf-8'); head.prepend(set);
  return { html: (document.compatMode === 'CSS1Compat' ? '<!DOCTYPE html>' : '') + html.outerHTML, needs, sheets, inline, closed: over.size };
}`;
