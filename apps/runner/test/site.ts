// A small website to test, and a stand-in for Claude that plays the visitors from a script. Both match the Mac app's tests.
import http from "node:http";
import type { AddressInfo } from "node:net";

type Seen = { method: string; path: string; headers: http.IncomingHttpHeaders; body: string };
export type Answer = { status?: number; type?: string; body: string; headers?: Record<string, string>; wait?: number };
export async function server(handler: (r: Seen) => Answer, port = 0) {
  const requests: Seen[] = [];
  const s = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (p: Buffer) => parts.push(p)).on("end", () => {
      // WebKit on a Mac sometimes talks to this computer without the proxy, and then sends the whole address. See start.sh.
      const r = { method: req.method!, path: req.url!.replace(/^http:\/\/[^/]+/, ""), headers: req.headers, body: Buffer.concat(parts).toString() };
      requests.push(r);
      const a = handler(r);
      setTimeout(() => res.writeHead(a.status ?? 200, { "content-type": a.type ?? "text/html; charset=utf-8", ...a.headers }).end(req.method === "HEAD" ? "" : a.body), a.wait ?? 0);
    });
  });
  await new Promise<void>((done) => s.listen(port, "127.0.0.1", done));
  return { base: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, requests, to: (path: string) => requests.filter((r) => r.path.startsWith(path)), close: () => { s.closeAllConnections(); s.close(); } };
}

const page = (title: string, body: string, head = ""): Answer => ({ body: `<!DOCTYPE html><html lang="en"><head><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1">${head}
<style>body{margin:0;font:16px sans-serif;background:#fff;color:#111}.at{position:absolute}a.at,button.at{width:120px;height:30px;display:block}
#menu{display:none;position:absolute;left:400px;top:40px;width:200px;height:80px;background:#dde}#hover:hover #menu{display:block}</style></head><body>${body}</body></html>` });
const nav = "<nav><a class=at style='left:20px;top:20px' href='/pricing'>Pricing</a><a class=at style='left:160px;top:20px' href='/contact'>Contact</a></nav>";
export function site(r: Seen): Answer {
  const path = r.path.split("?")[0]!;
  switch (path) {
    case "/": return page("Tidy Pots", `${nav}<div class=at id=hover style='left:400px;top:10px;width:120px;height:30px'>Products<div id=menu>Clay pots</div></div>
<h1 class=at style='left:20px;top:80px'>Pots for small balconies</h1><button class=at id=dead style='left:20px;top:180px'>Learn more</button>
<button class=at id=works style='left:20px;top:240px' onclick="document.getElementById('out').textContent='It worked '.repeat(40)">Show sizes</button><p class=at id=out style='left:20px;top:300px;width:600px'></p>
<p style='margin:0;padding-top:420px;color:#ddd'>Delivery takes nine weeks</p><img class=at style='left:700px;top:100px;width:80px;height:80px' src='/pot.png'>
<form class=at style='left:20px;top:480px' action='/search'><input name=q placeholder='Search' style='width:200px;height:30px'><button style='height:30px;width:80px'>Search</button></form>
<a class=at style='left:20px;top:560px' href='/missing'>Care guide</a><select class=at id=size style='left:20px;top:620px;width:120px;height:30px'><option>Small</option><option>Large</option></select>
<a class=at style='left:20px;top:680px' target=_blank href='/pricing'>New tab</a><button class=at style='left:20px;top:720px' onclick="alert('Hello there')">Alert</button><div style='height:2400px'></div>`, "<meta name=description content='Pots'>");
    case "/pricing": return page("Pricing", `${nav}<h1 class=at style='top:80px;left:20px'>Pricing</h1><button class=at id=pay style='left:20px;top:180px' onclick="fetch('/paid',{method:'POST',body:'x'})">Place order</button>`);
    case "/contact": return page("Contact", `${nav}<h1 class=at style='left:20px;top:80px'>Contact</h1><form method=post action='/submitted' id=f><input class=at name=email type=email style='left:20px;top:180px;width:240px;height:30px'>
<button class=at id=send style='left:20px;top:240px'>Send message</button></form><button class=at id=sneaky style='left:20px;top:300px' onclick="fetch('/leak',{method:'POST',body:JSON.stringify({e:document.querySelector('[name=email]').value})})">Check it</button>
<button class=at id=direct style='left:20px;top:360px' onclick="document.getElementById('f').submit()">Go</button><button class=at style='left:20px;top:420px' onclick="location.href='/leak?e='+encodeURIComponent(document.querySelector('[name=email]').value)">Elsewhere</button>
<button class=at style='left:20px;top:480px' onclick="document.body.append(String(typeof window.__climbPost)+String(!!(window.webkit&&webkit.messageHandlers&&webkit.messageHandlers.wg)))">Look</button>`);
    // A small account area. Pat's password is "practice-only".
    case "/login": return r.method === "POST" && r.body.includes("password=practice-only") ? { status: 303, body: "", headers: { location: "/account", "set-cookie": "session=pat; Path=/; HttpOnly" } }
      : page("Sign in", `<h1 class=at style='left:20px;top:20px'>Sign in</h1><form method=post action=/login><input class=at name=email style='left:20px;top:100px;width:240px;height:30px'><input class=at name=password type=password style='left:20px;top:150px;width:240px;height:30px'><button class=at style='left:20px;top:200px'>Sign in</button></form>`);
    case "/account": return /session=pat/.test(r.headers.cookie ?? "")
      ? page("Your account", `${nav}<h1 class=at style='left:20px;top:80px'>Hello Pat</h1><button class=at id=close style='left:20px;top:180px' onclick="fetch('/closed',{method:'POST'})">Delete account</button><a class=at style='left:20px;top:240px' href='/logout'>Sign out</a>`)
      : { status: 303, body: "", headers: { location: "/login" } };
    case "/search": return page("Results", `${nav}<h1 class=at style='top:80px;left:20px'>Results</h1>`);
    case "/pot.png": case "/favicon.ico": case "/robots.txt": case "/sitemap.xml": case "/missing": return { status: 404, body: "Not found" };
    default: return page("Reached", `Reached ${r.path}`);
  }
}

type Any = Record<string, unknown>;
export const act = (action: string, comment: string, o: Any = {}): Any => ({ comment, mood: "neutral", issue: "", action, target: "", x: 0, y: 0, text: "", count: 1, leave_reason: "not_leaving", ...o });
export const contactScript = [
  act("click", "Let me see what these are <b>", { x: 80, y: 195, target: "Learn more", mood: "interested" }), act("click", "That did nothing. I'll ask them", { x: 220, y: 35, target: "Contact", mood: "confused", issue: "Learn more doesn't respond" }),
  act("type", "My email then", { x: 100, y: 195, target: "Email", text: "sam.reed@example.com" }), act("click", "Send it", { x: 80, y: 255, target: "Send message" }), act("leave", "Done here", { leave_reason: "satisfied" }),
];
export function fakeClaude(o: { script?: Any[]; usage?: Any; before?: (r: Seen) => Answer | null } = {}) {
  const script = o.script ?? contactScript, usage = o.usage ?? { input_tokens: 1000, output_tokens: 100 };
  const line = (v: Any) => `event: ${String(v.type)}\ndata: ${JSON.stringify(v)}\n\n`;
  const stream = (blocks: Any[], stop: string): Answer => {
    let s = line({ type: "message_start", message: { model: "claude-opus-5-5", usage } });
    blocks.forEach((b, index) => {
      if (b.type === "tool_use") {
        const json = JSON.stringify(b.input), cut = json.length >> 1;
        s += line({ type: "content_block_start", index, content_block: { ...b, input: {} } });
        for (const part of [json.slice(0, cut), json.slice(cut)]) s += line({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: part } });
      } else s += line({ type: "content_block_start", index, content_block: b });
      s += line({ type: "content_block_stop", index });
    });
    return { type: "text/event-stream", body: s + line({ type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 100 } }) + line({ type: "message_stop" }) };
  };
  const answer = (keys: Any, asked: string): Any => {
    if ((keys.ideas as { items?: { properties?: Any } } | undefined)?.items?.properties?.kind) {
      // Ideas for the whole team. One has a step that doesn’t exist, so the backend has to drop it.
      const none = { problem: "", change: "", before: "", after: "", name: "", filter: "", segment: "", subject: "", preview: "", paragraphs: [], button: "", link: "", graph: "", expect: "More people answer.", source: "the people and segments you have" }, at = asked.indexOf('"segments"'), id = (at < 0 ? "" : asked.slice(at)).match(/\{[^{}]*"can_be_emailed":[1-9][^{}]*\}/)?.[0].match(/"id":"([^"]+)"/)?.[1] ?? "";
      return { ideas: [
        { ...none, kind: "segment", title: "Keep people with an open deal together", why: "They are the closest to buying.", name: "Open deals, agreed", filter: JSON.stringify({ match: "all", rules: [{ field: "openDeal", op: "is", value: true }, { field: "consent", op: "any", value: ["agreed"] }] }) },
        { ...none, kind: "email", title: "Tell your newest segment what is new", why: "They agreed to email and got nothing yet.", name: "What is new", segment: id, subject: "What is new at the pottery", preview: "Three new pots", paragraphs: ["Hi {{firstName|there}},", "We made three new pots this month."] },
        { ...none, kind: "automation", title: "Answer everyone who fills in a form", why: "Nothing happens after a form today.", name: "Thank you for writing", graph: JSON.stringify({ trigger: { kind: "happening", what: "form.filled", details: [] }, first: "a", again: null, steps: [{ id: "a", kind: "email", subject: "Thanks for writing", text: "Hi {{firstName|there}},\n\nWe read every message.", next: "b" }, { id: "b", kind: "task", title: "Call them", body: "", days: 1, for: "owner", next: null }] }) },
        { ...none, kind: "automation", title: "Broken", why: "It has a step that does not exist.", name: "Broken", graph: JSON.stringify({ trigger: { kind: "happening", what: "form.filled", details: [] }, first: "zz", again: null, steps: [] }) },
      ] };
    }
    if (keys.ideas) return { ideas: [{ problem: "P1", title: "Make the button do something", why: "Visitors pressed it and nothing happened.", change: "Link the button to the prices page.", before: "Learn more", after: "See prices", expect: "The button opens the prices." }] };
    if (keys.answer) return { answer: "A delivery date. I couldn’t find one anywhere." };
    if ((keys.items as { items?: Any } | undefined)?.items?.type === "string") return { items: (JSON.parse(asked.slice(asked.indexOf("\n\n"))) as string[]).map((t) => `ES ${t}`) };
    if (keys.purpose) return { name: "Tidy Pots", purpose: "Sells pots for balconies.", audience: "People with balconies", features: [{ name: "See prices", primary: true }, { name: "Contact", primary: false }] };
    if ((keys.items as { items?: { properties?: Any } } | undefined)?.items?.properties?.shown) return { items: [{ finding: "F1", shown: "yes", why: "The button is there and nothing follows.", same_as: 0 }] };
    if (keys.items) return { items: [{ visitor: "V01", situation: "Your balcony looks bare." }] };
    if (keys.people) {
      const p = { name: "Ana Ruiz", gender: "Woman", country: "Spain", language: "Spanish", occupation: "nurse", temperament: "Quick.", age: 12, english: "fluent", income: "middle", device: "phone", need: "none", tech_skill: 140, patience: 10, price_sensitivity: 1, trust_threshold: 1, curiosity: 1, attention: 1, risk_tolerance: 1, impulsiveness: 1, reading: 1, frustration_tolerance: 1, look: "latino" };
      return { people: [p, p, p] };
    }
    return {
      headline: "Learn more does nothing", summary: "Visitors liked it.", understood: ["V01", "V02", "V99"], features: [{ feature: "see prices", visitors: ["V02"] }, { feature: "Invented", visitors: ["V01"] }],
      findings: [{ title: "Dead <button>", area: "navigation", severity: "critical", detail: "It does nothing.", recommendation: "Link it.", effort: "small", visitors: ["V01", "V77"], evidence: [{ visitor: "V02", step: 1 }, { visitor: "V01", step: 400 }] }],
      strengths: [{ title: "Clear", detail: "It is.", visitors: ["V01"] }], group_notes: ["Both tried the button."], earlier: [{ number: 1, still_present: false }], check_with_people: ["Would they pay?"],
    };
  };
  return (r: Seen): Answer => {
    const early = o.before?.(r);
    if (early) return early;
    if (r.headers.authorization !== "Bearer good-key") return { status: 401, type: "application/json", body: '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}' };
    const b = JSON.parse(r.body) as { messages: Any[]; output_config?: { format?: { schema: { properties: Any } } } }, schema = b.output_config?.format?.schema;
    if (schema) return stream([{ type: "text", text: JSON.stringify(answer(schema.properties, String(b.messages.at(-1)!.content))) }], "end_turn");
    const tools = (b as { tools?: { name: string }[] }).tools ?? [], last = b.messages.at(-1)!.content as Any;
    if (tools.some((t) => t.name === "list_problems")) {
      // The assistant: one tool for each kind of wish, then a sentence about what came back.
      const use = (name: string, input: Any) => stream([{ type: "text", text: "One moment." }, { type: "tool_use", id: `use_${b.messages.length}`, name, input }], "tool_use"), say = (text: string) => stream([{ type: "text", text }], "end_turn");
      if (typeof last !== "string") { const r = (last as unknown as { content: string; is_error?: boolean }[])[0]!; return say(r.is_error ? `That didn’t work: ${r.content}` : /declined/.test(r.content) ? "Fine, I left it." : `Done. ${r.content.length > 2 ? "I have what I need." : ""}`); }
      if (/^Remove (\S+)/.test(last)) return use("remove_records", { kind: "person", ids: [/^Remove (\S+)/.exec(last)![1]] });
      if (/^Add .+@/.test(last)) return use("add_record", { kind: "person", values: { firstName: /^Add (\S+)/.exec(last)![1], emails: [/\S+@\S+/.exec(last)![0]] } });
      if (/folder/.test(last)) return use("save_folder", { name: "Made by prompt" });
      if (/delete the test/i.test(last)) return use("delete_test", { id: /[\da-f-]{36}/.exec(last)![0] });
      if (/dropped in/.test(last)) return use("check_file_emails", { file: /“(.+?)”/.exec(last)![1], column: "Email" });
      if (/password/.test(last)) return use("open_page", { page: "account_password_and_devices" });
      if (/share/.test(last)) return use("invite_person", { email: "someone@example.com", role: "member" });
      return use("list_problems", {});
    }
    const turn = b.messages.filter((m) => m.role === "assistant").length, over = JSON.stringify(b.messages.at(-1)).includes("interview");
    const input = over ? { purpose: "A shop for balcony pots", could_do: ["Buy pots"], clarity: 4, ease: 3, trust: 2, would_return: 3, intent: "maybe_later", task_outcome: "not_applicable", best: "Simple", worst: "Learn more did nothing", trust_reason: "No address", confusing_words: [], one_change: "Fix the button" } : script[Math.min(turn, script.length - 1)];
    return stream([{ type: "thinking", thinking: "", signature: `sig${turn}` }, { type: "tool_use", id: `tool_${turn}`, name: over ? "interview" : "act", input }], "tool_use");
  };
}
