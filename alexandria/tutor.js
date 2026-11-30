// Alexandria tutor — answers only from the library. Every sentence it quotes carries its COG address,
// so a reader can always open the exact source. Optional: a local model writes the reply, still fed only
// the passages found here. Default server is Lemonade (AMD's open-source local AI server, OpenAI-compatible,
// ROCm / Vulkan / NPU); Ollama still works as a fallback. Lemonade can also read articles aloud.
import * as C from "./core.js";

const cfgKey = "alexandria.tutor";
export const LEMONADE_URL = "http://localhost:13305";
const DEFAULTS = { url: LEMONADE_URL, model: "", useModel: false, kind: "", voice: false, voiceName: "" };
export function config() {
  try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(cfgKey) || "{}")); }
  catch (e) { return Object.assign({}, DEFAULTS); }
}
export function saveConfig(c) { try { localStorage.setItem(cfgKey, JSON.stringify(c)); } catch (e) {} }

const base = url => (url || LEMONADE_URL).replace(/\/+$/, "").replace(/\/(api\/)?v1$/, "");
const notChat = n => !/embed|whisper|kokoro|tts|stt|rerank|sd-|stable-diffusion|flux/i.test(n);

// Finds the server and lists its chat models. Tries Lemonade (/api/v1), then any OpenAI-style server (/v1),
// then Ollama (/api/tags). Returns { kind, models } where kind is "openai" + path, or "ollama".
export async function connect(url) {
  const b = base(url);
  for (const path of ["/api/v1", "/v1"]) {
    try {
      const r = await fetch(b + path + "/models", { signal: AbortSignal.timeout(3000) });
      if (!r.ok) continue;
      const j = await r.json();
      const ms = (j.data || []).map(m => m.id).filter(notChat);
      return { kind: "openai:" + path, models: ms, server: path === "/api/v1" ? "Lemonade" : "OpenAI-compatible" };
    } catch (e) {}
  }
  const r = await fetch(b + "/api/tags", { signal: AbortSignal.timeout(3000) });
  return { kind: "ollama", models: ((await r.json()).models || []).map(m => m.name).filter(n => !n.includes("embed")), server: "Ollama" };
}
export async function models(url) { return (await connect(url)).models; }

async function chat(cfg, messages) {
  const b = base(cfg.url);
  if ((cfg.kind || "").startsWith("openai:")) {
    const r = await fetch(b + cfg.kind.slice(7) + "/chat/completions", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: cfg.model, stream: false, temperature: 0.2, messages }), signal: AbortSignal.timeout(120000) });
    const j = await r.json();
    return j.choices && j.choices[0] && j.choices[0].message ? j.choices[0].message.content : "";
  }
  const r = await fetch(b + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: cfg.model, stream: false, options: { temperature: 0.2 }, messages }), signal: AbortSignal.timeout(120000) });
  const m = (await r.json()).message;
  return m ? m.content : "";
}

// Lemonade text-to-speech (OpenAI /audio/speech). Returns an object URL for one sentence, or null so the
// caller falls back to the browser's own voice.
export async function voiceClip(text, cfg = config()) {
  if (!cfg.voice || !(cfg.kind || "").startsWith("openai:")) return null;
  try {
    const r = await fetch(base(cfg.url) + cfg.kind.slice(7) + "/audio/speech", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: cfg.voiceName || "kokoro-v1", input: text, voice: cfg.voiceId || "coral", response_format: "mp3" }),
      signal: AbortSignal.timeout(30000) });
    if (!r.ok) return null;
    return URL.createObjectURL(await r.blob());
  } catch (e) { return null; }
}

function pick(sents, level, n) {
  const seen = new Set(), out = [];
  const pref = sents.filter(s => !level || s.level === level).concat(sents);
  for (const s of pref) { if (seen.has(s.t)) continue; seen.add(s.t); out.push(s); if (out.length >= n) break; }
  return out;
}

const ord = n => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th");
export async function answer(q, ctx = {}) {
  const text = q.trim();
  const low = text.toLowerCase();
  const level = ctx.level || "deeper";
  const arts = await C.articles();
  const here = ctx.slug ? arts.find(a => a.slug === ctx.slug) : null;
  const vague = /^(summari[sz]e|explain( this| it)?|what is this( about)?|tell me (more|about this)|tl;?dr)\??$/.test(low);
  // which article is the question about?
  const r = await C.search(vague && here ? here.t : text, 40);
  let focus = r.articles[0] || here;
  if (here && (vague || /\b(this|it|here)\b/.test(low))) focus = here;

  if (/quiz|test me|question me/.test(low)) {
    const a = focus || arts[Math.floor(Math.random() * arts.length)];
    return { kind: "quiz", slug: a.slug, text: `Quiz on ${a.t} — here you go.`, cites: [], actions: [{ label: "Open " + a.t, href: "#/a/" + a.slug }] };
  }
  if (focus && /^when\b|what year|which year|\bdate\b/.test(low) && focus.y != null) {
    const y = focus.y < 0 ? `${-focus.y} BC` : focus.y;
    return { kind: "fact", text: `${focus.t}: ${y}. ${focus.sum || ""}`.trim(), cites: [],
      actions: [{ label: "See it on the timeline", href: "#/timeline?y=" + focus.y }, { label: "Read " + focus.t, href: "#/a/" + focus.slug }] };
  }
  if (focus && /^where\b|which (place|state|country)|map/.test(low) && focus.p) {
    return { kind: "fact", text: `${focus.t} is placed at ${focus.p[0].toFixed(2)}, ${focus.p[1].toFixed(2)} on the atlas. ${focus.sum || ""}`.trim(), cites: [],
      actions: [{ label: "Show on the atlas", href: "#/atlas?a=" + focus.slug }, { label: "Read " + focus.t, href: "#/a/" + focus.slug }] };
  }
  const simple = /simpl|kid|easy|young|like i'?m|eli5/.test(low);
  const ros = await C.roster().catch(() => []);
  const who = ros.slice().sort((a, b) => b.name.length - a.name.length).find(p => low.includes(p.name.toLowerCase()) || low.includes(p.short.toLowerCase().replace(/^[a-z.\s]+ /, "")));
  if (who && C.speechesLoaded()) {        // a question about a president: answer from his own words
    const nameW = new Set(C.words(who.name + " " + who.short));
    const qw = C.words(text).filter(w => !nameW.has(w) && !["say", "said", "says", "tell", "talk", "speech", "speak", "inaugural", "address", "president", "about", "did", "his"].includes(w));
    const mine = (await C.speechIndex()).filter(s => ros.some(p => p.name === who.name && p.n === s.pres));
    const hits = qw.length ? mine.map(x => ({ x, s: C.score(qw, x.w) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 4).map(x => x.x) : [];
    if (hits.length) return { kind: "answer", text: `From ${who.name}'s own words:`, cites: hits,
      actions: [{ label: `${who.name} in the Hall of Presidents`, href: "#/president/" + who.n }] };
    if (!qw.length && mine.length) return { kind: "answer", text: `${who.name} — ${ord(who.n)} President, ${who.from}–${who.to ?? "today"}. ${who.note}`, cites: [],
      actions: [{ label: "Hear his speeches in the Hall", href: "#/president/" + who.n }] };
  }
  let sents = r.sentences;
  if (focus) {
    // stay on the article the question is about; other articles only when they match the question strongly
    const qw = C.words(text).filter(w => !["explain", "simply", "simple", "tell", "about", "kid", "kids", "easy", "what", "summarize"].includes(w));
    const strong = s => qw.length > 1 && qw.filter(w => s.w.has(w)).length >= Math.ceil(qw.length * 0.75);
    let own = sents.filter(s => s.slug === focus.slug);
    if (own.length < 2 || vague || simple) {
      const all = (await C.sentenceIndex()).filter(s => s.slug === focus.slug);
      own = own.concat(all.filter(s => !own.includes(s)));
    }
    sents = own.concat(sents.filter(s => s.slug !== focus.slug && strong(s)));
  }
  const cites = pick(sents, simple ? "young" : level, simple ? 3 : 4);
  if (!cites.length && !focus) {
    return { kind: "none", text: "The library doesn't have anything on that yet. Try other words, or add it: the Library Desk on base1 can find it on loc.gov and absorb it.",
      cites: [], actions: [] };
  }
  const lead = focus ? `${focus.t} — ${focus.sum || ""}`.trim() : "Here is what the library says:";
  const res = { kind: "answer", text: lead, cites, actions: [] };
  if (focus) res.actions.push({ label: "Read the full article", href: "#/a/" + focus.slug });
  for (const s of r.sources.slice(0, 2)) res.actions.push({ label: "Primary source: " + (s.t || "").slice(0, 60), href: "#/src/" + encodeURIComponent(s.section.id) + "/" + s.f + "/" + s.i });
  if (focus && focus.y != null) res.actions.push({ label: "Timeline", href: "#/timeline?y=" + focus.y });

  if (who) res.actions.unshift({ label: `${who.name} in the Hall of Presidents`, href: "#/president/" + who.n });
  const cfg = config();
  if (cfg.useModel && cfg.model) {
    try {
      const passages = cites.concat(pick(sents, null, 10)).slice(0, 10).map(s => `[${s.a}] (${s.title}) ${s.t}`).join("\n");
      const sys = `You are the Alexandria tutor for students (K-12). Answer ONLY from the passages below. Quote addresses like [1042.3] after facts you use. If the passages do not answer it, say the library does not cover that yet. ${simple ? "Use very simple words for a young reader." : "Be clear and short."}\n\nPassages:\n${passages}`;
      const out = await chat(cfg, [{ role: "system", content: sys }, { role: "user", content: text }]);
      if (out) { res.text = out.trim(); res.model = cfg.model; }
    } catch (e) { res.note = "Local model not reachable — answered from the library directly."; }
  }
  return res;
}
