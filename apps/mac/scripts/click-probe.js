// The in-window half of click-through.mjs --act: runs inside one page of the interface (the app's scripted tour
// evaluates it with `!js`) and checks what a person would meet there, then reports back through the engine's log
// (POST /__climbos/client-log with level "ux"; click-through.mjs reads the "[window] ux …" lines).
//
// On the page it:
//   1. waits for the page to settle (no skeletons, no progress bars, no requests in flight; at most 15 s);
//   2. lists the controls and flags rule breaks: native browser controls (select, date/time/colour/file inputs),
//      title= tooltips, icon-only buttons without a name, fields without a label, corners over 12px;
//   3. checks the sticky and pinned headers and toolbars: scrolled down, in light and dark, each one must paint an
//      opaque background, sit above the rows (z-index), not slide under the title-bar strip, leave no gap the rows
//      show through, and show an edge (border or shadow) once stuck;
//   4. presses every button that is safe to press (never Delete, Send, Merge, Approve, Sign out, Disconnect, Pay…),
//      and after each one records what happened: a dialog, a menu, a new address, a message, a change on the page,
//      or nothing at all; and whether any wait over 0.5 s showed a progress bar (or only a spinner, or nothing);
//      dialogs are closed with Escape (and must close) and a new address is undone with history.back();
//   5. types into every text field (then puts the old value back), opens dialogs' fields the same way, and records
//      errors, missing labels and waits without progress there too.
// Nothing is submitted on purpose; the scratch workspace has no mailboxes, keys or relay, so nothing leaves the Mac.
(async () => {
  if (window.__climbosProbe) return;
  window.__climbosProbe = true;
  const PAGE = location.pathname;
  const RUN = Math.random().toString(36).slice(2, 8);
  const t0 = performance.now();
  // Times are measured, not counted: a window behind others runs its timers late (WebKit's hidden-page throttling).
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // window.__probeDebug = true before the probe: every step goes to the log too.
  const dbg = (m) => (window.__probeDebug ? post(`${RUN} press field: dbg ${m}`) : null);
  const realFetch = window.fetch.bind(window);
  window.addEventListener("error", (e) => void post(`${RUN} error ${e.message}`));

  var post = (message) =>
    realFetch("/__climbos/client-log", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ level: "ux", path: PAGE, message }), keepalive: true }).catch(() => {});
  // Each record goes as soon as it's known (as "RUN.k i/n part" lines), so a press that reloads the window loses
  // nothing; "RUN press NAME" goes before each press, so the runner can say which one did it.
  let rec = 0;
  async function send(obj) {
    const text = JSON.stringify(obj);
    const parts = [];
    const k = ++rec;
    for (let i = 0; i < text.length; i += 900) parts.push(text.slice(i, i + 900));
    for (let i = 0; i < parts.length; i++) await post(`${RUN}.${k} ${i + 1}/${parts.length} ${parts[i]}`);
  }

  // Requests in flight (the data client calls the global fetch at call time, desktop/data/client.ts).
  const inflight = new Map();
  let reqSeq = 0;
  window.fetch = function (input, init) {
    const url = String((input && input.url) || input);
    if (url.includes("/__climbos/client-log")) return realFetch(input, init);
    const id = ++reqSeq;
    inflight.set(id, { url, at: performance.now() });
    return realFetch(input, init).finally(() => inflight.delete(id));
  };
  const errors = [];
  const origError = console.error;
  console.error = (...a) => {
    errors.push(a.map((x) => (x instanceof Error ? `${x.name}: ${x.message}` : String(x))).join(" ").slice(0, 300));
    origError.apply(console, a);
  };
  window.addEventListener("error", (e) => errors.push(`uncaught: ${e.message}`.slice(0, 300)));
  window.addEventListener("unhandledrejection", (e) => errors.push(`unhandled: ${String(e.reason && (e.reason.message || e.reason))}`.slice(0, 300)));

  const out = { page: PAGE, settledMs: 0, controls: {}, rules: [], sticky: [], clicks: [], fields: [], errors, skipped: [], timedOut: false };

  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) return false;
    // Folded sections (hidden="until-found", content-visibility) keep a box but show nothing.
    return !el.closest("[inert],[aria-hidden='true'],[hidden]") && el.checkVisibility?.({ contentVisibilityAuto: true }) !== false;
  };
  const nameOf = (el) =>
    (el.getAttribute("aria-label") || el.innerText || el.getAttribute("title") || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute("placeholder") || el.getAttribute("name") || "").replace(/\s+/g, " ").trim().slice(0, 60);
  const busyNow = () => [...document.querySelectorAll("[role=progressbar],[aria-busy=true],[data-pending],.animate-pulse")].filter(visible);
  const barNow = () => [...document.querySelectorAll("[role=progressbar]")].filter(visible).length > 0;
  const spinnerNow = () => [...document.querySelectorAll("[aria-busy=true],[data-pending],.animate-spin")].filter(visible).length > 0;
  // A layer that is closing (Base UI marks it data-ending-style / data-closed while its exit animation runs) is closed:
  // behind other windows WebKit holds animations, so it can stay on screen long after Escape.
  const openLayers = () =>
    [...document.querySelectorAll("[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[data-popup-open]:not(button)")].filter(
      (l) => visible(l) && !l.closest("[data-ending-style],[data-closed]"),
    );
  // Layers that were already open before a press (a filter rail's listbox, a sheet) aren't the press's to close.
  let baseLayers = new Set();
  // Toasts (in their region) go on their own; they aren't layers a press must close.
  const newLayers = () => openLayers().filter((l) => !baseLayers.has(l) && !l.closest("[role=region]"));

  async function settle(max = 15000) {
    const start = performance.now();
    let quiet = 0;
    while (performance.now() - start < max) {
      const busy = inflight.size > 0 || busyNow().some((e) => e.matches(".animate-pulse,[role=progressbar]"));
      quiet = busy ? 0 : quiet + 100;
      if (quiet >= 600) return performance.now() - start;
      await sleep(100);
    }
    return -1;
  }

  // A rough parse of a CSS colour's alpha (rgb/rgba/color(srgb …) / oklch).
  const alphaOf = (c) => {
    if (!c || c === "transparent") return 0;
    const slash = /\/\s*([\d.]+%?)\s*\)$/.exec(c);
    if (slash) return slash[1].endsWith("%") ? parseFloat(slash[1]) / 100 : parseFloat(slash[1]);
    const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/.exec(c);
    if (rgba) return parseFloat(rgba[1]);
    return 1;
  };

  function ruleChecks() {
    const all = [...document.querySelectorAll("body *")];
    const native = all.filter((el) => visible(el) && (el.matches("select") || el.matches("input[type=date],input[type=time],input[type=datetime-local],input[type=month],input[type=week],input[type=color]") || (el.matches("input[type=file]") && el.getBoundingClientRect().width > 4)));
    for (const el of native) out.rules.push({ rule: "native-control", what: `${el.tagName.toLowerCase()}${el.type ? `[${el.type}]` : ""} ${nameOf(el)}` });
    for (const el of all.filter((e) => e.hasAttribute("title") && visible(e) && !e.closest("svg"))) out.rules.push({ rule: "title-tooltip", what: `${el.tagName.toLowerCase()} "${el.getAttribute("title").slice(0, 50)}"` });
    const buttons = all.filter((e) => e.matches("button,[role=button],a[href]") && visible(e));
    for (const b of buttons) if (!nameOf(b)) out.rules.push({ rule: "unnamed-control", what: `${b.tagName.toLowerCase()} ${b.className.toString().slice(0, 60)}` });
    const fields = all.filter((e) => e.matches("input:not([type=hidden]):not([type=checkbox]):not([type=radio]),textarea,[role=combobox],[role=textbox]") && visible(e));
    for (const f of fields) {
      const labelled = f.getAttribute("aria-label") || f.getAttribute("aria-labelledby") || (f.labels && f.labels.length);
      if (!labelled) out.rules.push({ rule: "field-without-label", what: `${f.tagName.toLowerCase()} placeholder="${f.getAttribute("placeholder") || ""}"` });
    }
    let corners = 0;
    for (const el of all) {
      if (!visible(el) || corners > 5) continue;
      const s = getComputedStyle(el);
      const r = parseFloat(s.borderTopLeftRadius);
      if (r > 12) {
        const rect = el.getBoundingClientRect();
        const round = Math.abs(rect.width - rect.height) < 2; // circles (avatars, dots, switches' knobs) are allowed
        const pill = r >= rect.height / 2 - 0.5 && rect.width > rect.height * 1.6;
        // Count badges ("99+") and empty tracks are logical pills.
        const badge = pill && rect.height <= 22 && /^\d+\+?$/.test(el.innerText.trim());
        if (!round && !badge && !(pill && rect.height <= 28 && !el.innerText.trim())) {
          corners++;
          out.rules.push({ rule: pill ? "pill" : "radius-over-12", what: `${el.tagName.toLowerCase()} ${Math.round(r)}px "${(el.innerText || "").trim().slice(0, 30)}"` });
        }
      }
    }
    for (const t of all.filter((e) => e.children.length === 0 && visible(e) && /\b(undefined|NaN|null)\b|\[object Object\]/.test(e.textContent || ""))) out.rules.push({ rule: "stray-value", what: (t.textContent || "").trim().slice(0, 60) });
    out.controls = { buttons: buttons.length, fields: fields.length, links: buttons.filter((b) => b.matches("a[href]")).length };
  }

  /** The element that scrolls the page: the largest scrollable box, else the document. */
  function scroller() {
    let best = null;
    for (const el of document.querySelectorAll("body *")) {
      const s = getComputedStyle(el);
      if (!/(auto|scroll)/.test(s.overflowY) || el.scrollHeight <= el.clientHeight + 80 || !visible(el)) continue;
      if (el.closest("[data-app-sidebar],[role=dialog]")) continue;
      if (!best || el.clientWidth * el.clientHeight > best.clientWidth * best.clientHeight) best = el;
    }
    const doc = document.scrollingElement;
    if (doc && doc.scrollHeight > doc.clientHeight + 80 && (!best || best.clientWidth * best.clientHeight < doc.clientWidth * doc.clientHeight * 0.5)) return doc;
    return best;
  }

  async function stickyChecks() {
    const sc = scroller();
    if (!sc) return;
    const isDoc = sc === document.scrollingElement;
    const before = sc.scrollTop;
    const stickies = [...document.querySelectorAll("body *")].filter((el) => {
      const s = getComputedStyle(el);
      if (s.position !== "sticky" || !visible(el)) return false;
      if (el.closest("[data-app-sidebar],[role=dialog],aside")) return false;
      // Top-pinned headers and toolbars across the content (a sticky side column beside it is not a header).
      return s.top !== "auto" && el.getBoundingClientRect().width >= 0.6 * (sc === document.scrollingElement ? innerWidth - (document.querySelector("[data-app-sidebar]")?.getBoundingClientRect().width ?? 0) : sc.clientWidth);
    });
    if (!stickies.length) return;
    sc.scrollTop = Math.min(sc.scrollHeight - sc.clientHeight, before + 600);
    await sleep(250);
    const strip = document.querySelector(".ui-titlebar-strip");
    // (aria-hidden on purpose, so not visible() — only whether it has a box.)
    const stripBottom = strip && strip.getClientRects().length ? strip.getBoundingClientRect().bottom : 0;
    const scTop = isDoc ? 0 : sc.getBoundingClientRect().top;
    for (const theme of ["light", "dark"]) {
      document.documentElement.dataset.theme = theme;
      await sleep(120);
      for (const el of stickies) {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        const stuck = Math.abs(r.top - (scTop + (parseFloat(s.top) || 0))) < 3 && sc.scrollTop > 0;
        const problems = [];
        const a = alphaOf(s.backgroundColor);
        const blur = s.backdropFilter && s.backdropFilter !== "none";
        if (a < 0.95 && !(blur && a >= 0.85)) problems.push(`background not opaque (${s.backgroundColor}${blur ? ", blurred" : ""})`);
        if (stuck) {
          const x = r.left + Math.min(r.width - 4, 40);
          const hit = document.elementFromPoint(x, r.top + Math.min(r.height / 2, 12));
          if (hit && !el.contains(hit) && !hit.closest("[role=dialog],[data-chrome]")) problems.push(`covered by ${hit.tagName.toLowerCase()} (z-index ${s.zIndex})`);
          if (stripBottom && r.top < stripBottom - 1) problems.push(`starts under the title-bar strip (${Math.round(r.top)} < ${Math.round(stripBottom)})`);
          // Rows showing in the gap between the scroller's top and the header.
          // (The strip itself ignores the pointer, so a point under it hits the rows; an opaque strip covers them.)
          const stripPaints = strip && stripBottom >= r.top - 1 && alphaOf(getComputedStyle(strip).backgroundColor) >= 0.95;
          if (r.top - scTop > 3 && !stripPaints) {
            const gapHit = document.elementFromPoint(x, (scTop + r.top) / 2);
            if (gapHit && sc.contains(gapHit) && !el.contains(gapHit)) problems.push(`rows show through a ${Math.round(r.top - scTop)}px gap above it`);
          }
          const edge = parseFloat(s.borderBottomWidth) > 0 || (s.boxShadow && s.boxShadow !== "none");
          if (!edge) problems.push("no bottom edge when stuck");
        }
        out.sticky.push({ theme, what: `${el.tagName.toLowerCase()} "${(el.innerText || nameOf(el)).replace(/\s+/g, " ").trim().slice(0, 40)}"`, stuck, problems });
      }
    }
    delete document.documentElement.dataset.theme;
    sc.scrollTop = before;
    await sleep(150);
  }

  // Never pressed: anything that destroys, sends, signs out, leaves the app or opens a native file or save panel.
  const DANGER = /delete|remove|erase|\bsend|merge|approve|sign out|log out|disconnect|revoke|cancel campaign|quit|restart|install|update now|reset|download|export|upload|choose file|browse|leave|transfer|unsubscribe|suppress|wipe|forget|open in browser|open folder|show in finder|reveal|choose|pick a file|select file/i;

  async function observe(action) {
    const url0 = location.href;
    baseLayers = new Set(openLayers());
    const layers0 = 0;
    let mutations = 0;
    const mo = new MutationObserver((list) => (mutations += list.length));
    mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    const reqBefore = reqSeq;
    const start = performance.now();
    action();
    dbg("acted");
    let res = { result: "nothing", waitMs: 0, progress: "none-needed" };
    let longest = 0;
    let barSeen = false;
    let spinSeen = false;
    let unbarred = 0;
    const slow = new Set();
    // Only requests the press started are its wait: one still running from before (an earlier press's save or
    // reload, a background refresh) isn't this control's.
    const ours = () => [...inflight].filter(([id]) => id > reqBefore).map(([, r]) => r);
    while (performance.now() - start < 10000) {
      await sleep(100);
      const now = performance.now();
      const mine = ours();
      const oldest = mine.reduce((m, r) => Math.max(m, now - r.at), 0);
      for (const r of mine) if (now - r.at > 500) slow.add(r.url.replace(location.origin, "").replace(/\?.*/, "").slice(0, 80));
      longest = Math.max(longest, oldest);
      const bar = barNow();
      const spin = spinnerNow();
      barSeen ||= bar;
      spinSeen ||= spin;
      // The bar must be up by 0.5 s; 0.3 s more is allowed for it to draw (the probe samples every 0.1 s).
      if (oldest > 800 && !bar) unbarred = Math.max(unbarred, oldest);
      if (now - start > 1200 && mine.length === 0) break;
    }
    mo.disconnect();
    dbg("observed " + (performance.now() - start));
    const layers = newLayers().length;
    if (location.href !== url0) res.result = "navigated";
    else if (layers > layers0) res.result = newLayers().some((l) => l.matches("[role=dialog],[role=alertdialog]")) ? "dialog" : "menu";
    else if (reqSeq > reqBefore) res.result = "request";
    else if (mutations > 0) res.result = "changed";
    res.waitMs = Math.round(longest);
    if (longest > 500) res.progress = unbarred > 500 ? (spinSeen ? "spinner-only" : "no-progress") : "bar";
    res.requests = reqSeq - reqBefore;
    if (slow.size) res.slow = [...slow].slice(0, 4);
    res.newUrl = location.href !== url0 ? location.pathname + location.search : undefined;
    return res;
  }

  /** Escape, as a person would press it; a menu or popover that ignores it is then closed by a press outside. */
  async function closeLayers() {
    dbg("closing " + newLayers().length);
    for (let i = 0; i < 3 && newLayers().length; i++) {
      (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true }));
      await sleep(400);
    }
    const escaped = newLayers().length === 0;
    for (let i = 0; i < 2 && newLayers().length; i++) {
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
        const E = type.startsWith("pointer") ? PointerEvent : MouseEvent;
        document.body.dispatchEvent(new E(type, { bubbles: true, cancelable: true, clientX: 2, clientY: innerHeight - 2, pointerType: "mouse", button: 0 }));
      }
      await sleep(400);
    }
    return escaped;
  }

  /** A full mouse press (Base UI's menus open on pointer down, buttons act on click). */
  function press(el) {
    // A submit button submits its form the way a real press does (a scripted click event can make WebKit submit the
    // form natively as well as through React, which reloads the window).
    if (el instanceof HTMLButtonElement && el.type === "submit" && el.form) {
      el.focus();
      el.form.requestSubmit(el);
      return;
    }
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, composed: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, pointerType: "mouse", pointerId: 1, isPrimary: true };
    el.dispatchEvent(new PointerEvent("pointerdown", at));
    el.dispatchEvent(new MouseEvent("mousedown", at));
    el.focus?.();
    el.dispatchEvent(new PointerEvent("pointerup", at));
    el.dispatchEvent(new MouseEvent("mouseup", at));
    el.dispatchEvent(new MouseEvent("click", at));
  }

  function setValue(el, value) {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function fillFields(root, where) {
    const fields = [...root.querySelectorAll("input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([readonly]):not([disabled]),textarea:not([readonly]):not([disabled])")].filter(visible).slice(0, 6);
    for (const f of fields) {
      const name = nameOf(f);
      await post(`${RUN} press field: ${name}`);
      const old = f.value;
      const sample = f.type === "number" || /numeric|decimal/.test(f.inputMode || "") ? "3" : f.type === "email" ? "sample@example.com" : f.type === "url" ? "https://example.com" : "climbos probe";
      const errs0 = errors.length;
      const r = await observe(() => {
        f.focus();
        setValue(f, sample);
      });
      const kept = f.value === sample;
      setValue(f, old);
      f.blur();
      await sleep(250);
      out.fields.push({ where, name, type: f.type || f.tagName.toLowerCase(), accepted: kept, progress: r.progress, waitMs: r.waitMs, errors: errors.slice(errs0) });
    }
  }

  async function pressButtons() {
    const seen = new Set();
    const list = () =>
      [...document.querySelectorAll("main button, main [role=button], main [role=tab], [data-app-main] button, [data-app-main] [role=tab]")].filter(
        (b) => visible(b) && !b.disabled && b.getAttribute("aria-disabled") !== "true" && !b.closest("[role=dialog],[role=menu],[data-app-sidebar],nav[aria-label='Workspace']"),
      );
    let pressed = 0;
    for (let round = 0; round < 50 && pressed < 20; round++) {
      // Controls repeated on every row ("Actions for Company 5") are pressed once.
      const key = (x) => nameOf(x).replace(/\b(for|of)\b.*$/i, "").replace(/\d+/g, "#") + "|" + x.getAttribute("role");
      const b = list().find((x) => !seen.has(x) && !seen.has(key(x)));
      if (!b) break;
      seen.add(b);
      const name = nameOf(b);
      seen.add(key(b));
      if (DANGER.test(name)) {
        out.skipped.push(name || "(unnamed)");
        continue;
      }
      if (b.closest("a[href^='http']")) continue;
      pressed++;
      await post(`${RUN} press ${name || "(unnamed)"}`);
      const errs0 = errors.length;
      b.scrollIntoView({ block: "center" });
      const r = await observe(() => press(b));
      const entry = { name: name || `(unnamed ${b.tagName.toLowerCase()})`, role: b.getAttribute("role") || "button", ...r, errors: errors.slice(errs0), hidden: document.visibilityState === "hidden" || undefined };
      if (r.result === "dialog") {
        const dlg = newLayers().find((l) => l.matches("[role=dialog],[role=alertdialog]"));
        if (dlg) {
          entry.dialog = (dlg.querySelector("h1,h2,h3,[id$=title]") || dlg).innerText.split("\n")[0].slice(0, 60);
          await fillFields(dlg, `dialog: ${entry.dialog}`);
        }
      }
      dbg("result " + r.result);
      if (newLayers().length) entry.closesWithEscape = await closeLayers();
      dbg("closed " + entry.closesWithEscape);
      if (r.result === "navigated") {
        // Back to the page inside the window: push its address and let the router follow (history.back() could leave
        // the document when the press replaced the entry, which reloads the window).
        history.pushState(history.state, "", PAGE);
        window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
        await sleep(400);
        await settle(8000);
        if (location.pathname !== PAGE) {
          entry.stuck = location.pathname;
          await send({ kind: "click", ...entry });
          break;
        }
      }
      await send({ kind: "click", ...entry });
    }
  }

  const end = async () => {
    await send({ kind: "end", errors, skipped: out.skipped, timedOut: out.timedOut, ms: Math.round(performance.now() - t0) });
    await post(`${RUN} done`);
  };
  const watchdog = setTimeout(() => {
    out.timedOut = true;
    void end();
  }, 240_000);
  try {
    out.settledMs = Math.round(await settle());
    ruleChecks();
    await stickyChecks();
    await fillFields(document.querySelector("[data-app-main]") || document.body, "page");
    const h1 = document.querySelector("h1");
    const pending = [...inflight.values()].map((r) => `${r.url.replace(location.origin, "").slice(0, 80)} ${Math.round(performance.now() - r.at)}ms`);
    const hidden = document.visibilityState;
    const skeletons = [...document.querySelectorAll(".animate-pulse")].filter(visible).length;
    await send({ kind: "base", page: PAGE, title: h1 ? h1.innerText.trim().slice(0, 60) : null, visibility: hidden, pending, skeletons, text: (document.querySelector("main") || document.body).innerText.trim().slice(0, 160), settledMs: out.settledMs, controls: out.controls, rules: out.rules, sticky: out.sticky, fields: out.fields });
    await pressButtons();
  } catch (e) {
    errors.push(`probe: ${e && e.message}`);
  }
  clearTimeout(watchdog);
  if (!out.timedOut) await end();
})();
