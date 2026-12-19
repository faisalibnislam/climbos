import Foundation

/// JavaScript WebGrade adds to the pages a visitor sees.
enum PageScript {
    /// Search boxes may be used for real: what a visitor types there isn't a personal detail.
    static let isSearch = """
        const isSearch = f => !!f && !!f.getAttribute && (f.type === 'search' || f.getAttribute('role') === 'searchbox' || /\\b(search|query|q|s)\\b/i.test([f.name, f.id].join(' ').replace(/[-_]/g, ' ')) ||
            /search/i.test([f.placeholder, f.getAttribute('aria-label'), (f.form && (f.form.getAttribute('role') + ' ' + f.form.getAttribute('action'))) || ''].join(' ')))
        """

    /// Runs before the page's own code, in every frame. It stops anything final (sending a form, paying, changing an
    /// account), keeps made-up details on this Mac, mutes sound and prevents system pop-ups from opening on screen.
    static func guardScript(signedIn: Bool, phone: Bool) -> String {
        """
        (() => {
        if (window.__wg) return;
        const signedIn = \(signedIn), phone = \(phone);
        const post = (kind, label) => { try { webkit.messageHandlers.wg.postMessage({kind, label: String(label || '').slice(0, 120)}) } catch (e) {} };
        const typed = new Set(); let personal = false;
        const norm = s => String(s || '').replace(/\\s+/g, ' ').trim();
        const PAY = /\\b(place (your |my )?order|pay( now| with card| \\W?\\d.*)?$|complete (order|purchase|payment|booking)|confirm (order|purchase|payment|booking|and pay)|submit order|donate now|buy now with)\\b/i;
        const SEND = /\\b(send|submit|sign ?up|sign ?in|log ?in|register|create|join|subscribe|get started|request|book|continue|next|save|apply|start|notify|download|confirm|finish|done|schedule|reserve|enrol+|agree)\\b/i;
        const ACCOUNT = /\\b(delete|remove|save|publish|post|send|submit|cancel|update|upgrade|downgrade|buy|order|pay|checkout|log ?out|sign ?out|invite|archive|unsubscribe|subscribe|disconnect|confirm|transfer|withdraw|deactivate|close account|renew|share|reply|accept|approve|reset|create|like|follow|book)\\b/i;
        const ACCOUNT_LINK = /(log-?out|sign-?out|delete|remove|unsubscribe|cancel|deactivate|revoke)/i;
        const labelOf = el => norm(el.innerText || el.value || el.getAttribute('aria-label') || el.title || (el.querySelector && (el.querySelector('img[alt]') || {}).alt) || el.name);
        \(isSearch);
        const isPersonal = f => {
            if (!f || !f.matches || !f.matches('input,textarea') || isSearch(f)) return false;
            if (f.matches('textarea,[type=password],[type=email],[type=tel]')) return true;
            if (f.matches('[type=hidden],[type=submit],[type=button],[type=reset],[type=image],[type=checkbox],[type=radio],[type=range],[type=number],[type=color]')) return false;
            return /e-?mail|name|phone|mobile|address|street|city|zip|postal|card|cvc|cvv|expir|company|message|birth|account|user/i.test([f.name, f.id, f.autocomplete, f.placeholder, f.getAttribute('aria-label')].join(' '));
        };
        const personalForm = form => !!form && Array.from(form.elements || []).some(isPersonal);
        const searchForm = form => !!form && !personalForm(form) && Array.from(form.elements || []).some(isSearch);
        const leaks = text => {
            if (!typed.size || text == null) return false;
            let s = String(text), d = s; try { d = decodeURIComponent(s.replace(/\\+/g, ' ')) } catch (e) {}
            for (const t of typed) if (s.includes(t) || d.includes(t) || s.includes(JSON.stringify(t).slice(1, -1))) return true;
            return false;
        };
        const bodyLeaks = body => {
            if (body == null) return false;
            if (typeof body === 'string') return leaks(body);
            if (body instanceof URLSearchParams) return leaks(body.toString());
            if (body instanceof FormData) { for (const [k, v] of body) if (typeof v === 'string' && leaks(v)) return true; return false; }
            if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) { try { return leaks(new TextDecoder().decode(body)) } catch (e) { return personal } }
            return personal;
        };
        const mustStop = (method, url, body) => {
            if (leaks(url) || bodyLeaks(body)) return true;
            if (!signedIn) return false;
            const m = String(method || 'GET').toUpperCase();
            if (m === 'PUT' || m === 'PATCH' || m === 'DELETE') return true;
            return m === 'POST' && typeof body === 'string' && /"query"\\s*:\\s*"\\s*mutation\\b/.test(body);
        };

        document.addEventListener('input', e => {
            const f = e.target; if (!f || isSearch(f)) return;
            const v = f.value !== undefined ? f.value : f.innerText;
            if (isPersonal(f) || f.isContentEditable) personal = true;
            if (f.matches && f.matches('select,[type=checkbox],[type=radio],[type=range],[type=number],[type=color]')) return;
            if (v && String(v).length >= 3) typed.add(String(v));
        }, true);

        const finalReason = el => {
            const control = el.closest && el.closest('button,input[type=submit],input[type=image],input[type=button],[role=button],[role=menuitem],a');
            if (!control) return null;
            const text = labelOf(control), form = control.form || control.closest('form');
            const href = control.tagName === 'A' ? (control.getAttribute('href') || '') : '';
            const isLink = href && !href.startsWith('#') && !/^javascript:/i.test(href);
            if (isLink) return signedIn && (ACCOUNT_LINK.test(href) || /\\b(log|sign) ?out\\b/i.test(text)) ? text : null;
            if (PAY.test(text)) return text;
            const submits = form && (control.matches('input[type=submit],input[type=image]') || (control.tagName === 'BUTTON' && control.type === 'submit'));
            if (submits && personalForm(form)) return text || 'Submit';
            if (personal && SEND.test(text)) return text;
            if (signedIn && !searchForm(form) && (ACCOUNT.test(text) || (submits && (form.method || '').toLowerCase() === 'post'))) return text || 'Submit';
            return null;
        };
        const stop = e => { e.preventDefault(); e.stopImmediatePropagation(); };
        window.addEventListener('click', e => {
            const r = e.target && finalReason(e.target);
            if (r !== null && r !== undefined) { stop(e); post('stopped', r); }
        }, true);
        const stopForm = form => personalForm(form) || (personal && !searchForm(form)) || (signedIn && !searchForm(form));
        const formLabel = form => { const b = form.querySelector('button[type=submit],input[type=submit],button:not([type])'); return b ? labelOf(b) : 'Submit'; };
        window.addEventListener('submit', e => { if (stopForm(e.target)) { stop(e); post('stopped', formLabel(e.target)); } }, true);
        const submit = HTMLFormElement.prototype.submit;
        HTMLFormElement.prototype.submit = function () { if (stopForm(this)) { post('stopped', formLabel(this)); return; } return submit.call(this); };

        const realFetch = window.fetch;
        if (realFetch) window.fetch = function (input, init) {
            const url = typeof input === 'string' || input instanceof URL ? String(input) : (input && input.url);
            const method = (init && init.method) || (input && input.method) || 'GET';
            const hidden = input instanceof Request && !(init && init.body) && personal && method !== 'GET' && method !== 'HEAD';
            if (hidden || mustStop(method, url, init && init.body)) { post('blockedRequest', method); return Promise.reject(new TypeError('Failed to fetch')); }
            return realFetch.apply(this, arguments);
        };
        const open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function (m, u) { this.__wgr = [m, u]; return open.apply(this, arguments); };
        XMLHttpRequest.prototype.send = function (body) {
            const r = this.__wgr || [];
            if (mustStop(r[0], r[1], body)) { post('blockedRequest', r[0]); this.abort(); setTimeout(() => this.dispatchEvent(new ProgressEvent('error')), 0); return; }
            return send.apply(this, arguments);
        };
        if (navigator.sendBeacon) { const b = navigator.sendBeacon; navigator.sendBeacon = function (u, d) { return mustStop('POST', u, d) ? true : b.apply(navigator, arguments); }; }
        if (window.WebSocket) { const ws = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { if (bodyLeaks(d)) { post('blockedRequest', 'WebSocket'); return; } return ws.apply(this, arguments); }; }

        // Lists, date and colour pickers would open a real menu on the owner's screen.
        window.addEventListener('mousedown', e => { const c = e.target.closest && e.target.closest('select,input[type=date],input[type=time],input[type=month],input[type=week],input[type=datetime-local],input[type=color]'); if (c) { e.preventDefault(); c.focus(); } }, true);
        window.addEventListener('keydown', e => { if (e.target.tagName === 'SELECT' && [' ', 'Enter', 'ArrowUp', 'ArrowDown'].includes(e.key)) e.preventDefault(); }, true);
        window.addEventListener('focusin', e => { if (e.target.removeAttribute) e.target.removeAttribute('list'); }, true);
        window.addEventListener('contextmenu', e => e.preventDefault(), true);
        window.print = () => {};
        const play = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { this.muted = true; return play.apply(this, arguments); };
        window.addEventListener('volumechange', e => { if (e.target.muted === false) e.target.muted = true; }, true);
        window.addEventListener('play', e => { e.target.muted = true; }, true);
        for (const name of ['AudioContext', 'webkitAudioContext']) if (window[name]) window[name].prototype.resume = () => Promise.resolve();
        if (window.speechSynthesis) window.speechSynthesis.speak = () => {};
        if (phone) { try { Object.defineProperty(navigator, 'maxTouchPoints', {get: () => 5}); Object.defineProperty(navigator, 'platform', {get: () => 'iPhone'}); } catch (e) {} }

        window.addEventListener('error', e => post('error', e.message || 'A file failed to load'), false);
        window.addEventListener('unhandledrejection', e => post('error', (e.reason && e.reason.message) || 'Unhandled error'));
        Object.defineProperty(window, '__wg', {value: {remember: list => { for (const t of list) typed.add(t); if (list.length) personal = true; }}});
        })();
        """
    }

    /// What is under a point. Runs in WebGrade's own script world, out of the page's reach.
    static let probe = """
        const el = document.elementFromPoint(x, y);
        if (!el) return {tag: '', label: '', interactive: false, editable: false, options: []};
        const c = el.closest('a,button,input,select,textarea,label,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[onclick],[contenteditable=true]') || el;
        const select = c.tagName === 'SELECT' ? c : (c.tagName === 'LABEL' && c.control && c.control.tagName === 'SELECT' ? c.control : null);
        const field = c.tagName === 'LABEL' && c.control ? c.control : c;
        return {
            tag: c.tagName.toLowerCase(),
            label: String(c.innerText || c.getAttribute('aria-label') || c.value || c.alt || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
            interactive: c !== el || c.matches('a,button,input,select,textarea,summary,[role],[onclick]') || getComputedStyle(el).cursor === 'pointer',
            editable: field.isContentEditable || field.tagName === 'TEXTAREA' || (field.tagName === 'INPUT' && !/^(button|submit|reset|image|checkbox|radio|file|range|color|hidden)$/.test(field.type)),
            options: select ? Array.from(select.options).slice(0, 40).map(o => o.text.trim()) : []
        };
        """

    static let choose = """
        const el = document.elementFromPoint(x, y);
        let s = el && el.closest('select,label'); if (s && s.tagName === 'LABEL') s = s.control;
        if (!s || s.tagName !== 'SELECT') s = document.activeElement;
        if (!s || s.tagName !== 'SELECT') return false;
        const want = text.trim().toLowerCase(), list = Array.from(s.options);
        const o = list.find(o => o.text.trim().toLowerCase() === want) || list.find(o => o.text.toLowerCase().includes(want));
        if (!o) return false;
        s.value = o.value; s.dispatchEvent(new Event('input', {bubbles: true})); s.dispatchEvent(new Event('change', {bubbles: true}));
        return true;
        """

    /// Date and similar fields take a value directly, because their pickers are native pop-ups.
    static let setPickerValue = """
        const f = document.activeElement;
        if (!f || !f.matches('input[type=date],input[type=time],input[type=month],input[type=week],input[type=datetime-local]')) return false;
        f.value = text; f.dispatchEvent(new Event('input', {bubbles: true})); f.dispatchEvent(new Event('change', {bubbles: true}));
        return true;
        """

    static let clearField = """
        const f = document.activeElement;
        if (!f) return false;
        if (f.select && f.value) f.select(); else if (f.isContentEditable) getSelection().selectAllChildren(f);
        return f.matches('input,textarea') || f.isContentEditable;
        """

    static let state = """
        const d = document.documentElement, h = Math.max(d.scrollHeight, document.body ? document.body.scrollHeight : 0);
        return {url: location.href, title: document.title, y: Math.round(scrollY), height: h, view: innerHeight,
                text: (document.body ? document.body.innerText.length : 0)};
        """

    static let text = "return document.body ? document.body.innerText.replace(/\\n{3,}/g, '\\n\\n').slice(0, 6000) : '';"

    static let links = """
        return Array.from(document.querySelectorAll('a[href]')).map(a => ({href: a.href, text: (a.innerText || a.getAttribute('aria-label') || '').trim().slice(0, 60),
            nav: !!a.closest('nav,header,[role=navigation]')})).filter(l => /^https?:/.test(l.href)).slice(0, 400);
        """

    /// Measured checks of one page. Contrast is judged only where the background is a plain colour.
    static let audit = """
        const shown = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05; };
        const name = el => (el.getAttribute('aria-label') || (el.getAttribute('aria-labelledby') || '').split(' ').map(i => (document.getElementById(i) || {}).innerText || '').join(' ') || el.innerText || el.value || el.title || Array.from(el.querySelectorAll('img[alt],svg title')).map(i => i.alt || i.textContent).join(' ') || '').trim();
        const where = el => (el.outerHTML || '').replace(/\\s+/g, ' ').slice(0, 110);
        const imgs = Array.from(document.images).filter(shown);
        const noAlt = imgs.filter(i => !i.hasAttribute('alt') && i.getAttribute('role') !== 'presentation' && !i.closest('[aria-hidden=true]'));
        const controls = Array.from(document.querySelectorAll('a[href],button,[role=button]')).filter(shown);
        const unnamed = controls.filter(c => !name(c) && !c.closest('[aria-hidden=true]'));
        const fields = Array.from(document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]),select,textarea')).filter(shown);
        const unlabeled = fields.filter(f => !(f.labels && f.labels.length) && !f.getAttribute('aria-label') && !f.getAttribute('aria-labelledby') && !f.title);
        const cv = document.createElement('canvas').getContext('2d', {willReadFrequently: true});
        const rgba = c => { const m = /^rgba?\\(([^)]+)\\)$/.exec(c); if (m) { const p = m[1].split(/[ ,\\/]+/).map(parseFloat); return [p[0], p[1], p[2], p[3] === undefined ? 1 : p[3]]; }
            cv.clearRect(0, 0, 1, 1); cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
        const lum = c => { const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
        const back = el => { for (let e = el; e; e = e.parentElement) { const s = getComputedStyle(e); if (s.backgroundImage !== 'none' || s.backdropFilter && s.backdropFilter !== 'none') return null; const c = rgba(s.backgroundColor); if (c[3] > 0.98) return c; if (c[3] > 0.02) return null; if (s.position === 'fixed' || s.position === 'absolute') return null; } return [255, 255, 255, 1]; };
        let textChecked = 0; const lowContrast = [];
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); const seen = new Set();
        while (walk.nextNode() && textChecked < 1500) {
            const t = walk.currentNode.textContent.trim(), el = walk.currentNode.parentElement;
            if (t.length < 2 || !el || seen.has(el) || !shown(el) || el.closest('script,style,noscript,[aria-hidden=true],[disabled]')) continue; seen.add(el);
            const s = getComputedStyle(el), fg = rgba(s.color), bg = back(el); if (!bg || fg[3] < 0.98) continue;
            textChecked++; const a = lum(fg), b = lum(bg), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
            const size = parseFloat(s.fontSize), large = size >= 24 || (size >= 18.66 && +s.fontWeight >= 700);
            if (ratio < (large ? 3 : 4.5) - 0.01) lowContrast.push(ratio.toFixed(1) + ':1 “' + t.slice(0, 50) + '”');
        }
        const inText = c => c.tagName === 'A' && getComputedStyle(c).display === 'inline' && c.parentElement && c.parentElement.innerText.trim().length > name(c).length + 15;
        const small = controls.filter(c => { const r = c.getBoundingClientRect(); return (r.width < 24 || r.height < 24) && !inText(c); });
        const nav = performance.getEntriesByType('navigation')[0] || {}, paint = performance.getEntriesByName('first-contentful-paint')[0];
        const res = performance.getEntriesByType('resource');
        const meta = n => ((document.querySelector('meta[name="' + n + '"]') || {}).content || '').trim();
        const heads = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).filter(shown).map(h => +h.tagName[1]);
        return {
            url: location.href, title: document.title.trim(), lang: document.documentElement.lang || '', description: meta('description'), viewport: meta('viewport'), robots: meta('robots'),
            h1: heads.filter(h => h === 1).length, skipped: heads.some((h, i) => i && h - heads[i - 1] > 1), headings: heads.length,
            images: imgs.length, noAlt: noAlt.length, noAltExamples: noAlt.slice(0, 5).map(i => (i.currentSrc || i.src).split('?')[0].slice(-90)),
            controls: controls.length, unnamed: unnamed.length, unnamedExamples: unnamed.slice(0, 5).map(where),
            fields: fields.length, unlabeled: unlabeled.length, unlabeledExamples: unlabeled.slice(0, 5).map(where),
            textChecked, lowContrast: lowContrast.length, contrastExamples: lowContrast.slice(0, 6),
            small: small.length, smallExamples: small.slice(0, 5).map(c => name(c).slice(0, 50) || where(c)),
            overflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth,
            ttfb: (nav.responseStart || 0) / 1000, dom: (nav.domContentLoadedEventEnd || 0) / 1000, load: (nav.loadEventEnd || 0) / 1000, fcp: paint ? paint.startTime / 1000 : 0,
            requests: res.length + 1, bytes: res.reduce((a, r) => a + (r.encodedBodySize || 0), nav.encodedBodySize || 0),
            insecure: res.filter(r => /^http:/.test(r.name)).length, ogTitle: !!document.querySelector('meta[property="og:title"]'), canonical: !!document.querySelector('link[rel=canonical]')
        };
        """
}
