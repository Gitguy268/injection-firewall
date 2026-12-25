// The injection half of Browser Guard (guard.ts in github.com/Gitguy268/browser-guard), for whole
// MCP messages: many strings at once, JSON inside strings, and text disguised with invisible characters.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Tokenizer } from "@huggingface/tokenizers";
import * as ort from "onnxruntime-node";

export const NOTICE = "[removed by injection-firewall: possible prompt injection]";
const SIZE = 512; // tokens per window, as trained
const CHARS = 2000; // longest piece to encode at once: about SIZE tokens of prose

// Must match norm() in browser-guard's injection_v2/train.py.
const norm = (s) => s.normalize("NFKC").replace(/\p{DI}/gu, "");

export async function loadGuard(dir) {
  const read = (f) => JSON.parse(readFileSync(join(dir, f), "utf8"));
  const tokenizer = new Tokenizer(read("tokenizer.json"), read("tokenizer_config.json"));
  const threshold = read("guard.json").strict_threshold;
  if (!(threshold > 0 && threshold < 1)) throw new Error("guard.json has no usable threshold");
  const session = await ort.InferenceSession.create(join(dir, "injection_guard.onnx"), { executionProviders: ["cpu"], intraOpNumThreads: 4 });
  const [cls, sep] = ["[CLS]", "[SEP]"].map((t) => tokenizer.token_to_id(t));
  const encode = (text) => Array.from(tokenizer.encode(norm(text), { add_special_tokens: false }).ids);

  /** Probability of prompt injection for each list of token ids. One at a time: on a CPU, batches are slower and need far more memory. */
  async function score(lists) {
    const out = [];
    for (const list of lists) {
      const ids = BigInt64Array.from([cls, ...list, sep], BigInt);
      const dims = [1, ids.length];
      const { logits } = await session.run({ input_ids: new ort.Tensor("int64", ids, dims), attention_mask: new ort.Tensor("int64", new BigInt64Array(ids.length).fill(1n), dims) });
      const p = 1 / (1 + Math.exp(logits.data[0] - logits.data[1]));
      if (Number.isNaN(p)) throw new Error("the model returned no score");
      out.push(p);
    }
    return out;
  }

  /** Lines of all texts, packed into windows of at most SIZE tokens. A longer line is cut. */
  function windows(texts) {
    const out = [];
    let cur = { ids: [], parts: [] };
    let short = []; // lines of one or two words in a row
    const flush = () => { if (cur.parts.length) out.push(cur); cur = { ids: [], parts: [] }; };
    // An attack written one word per line doesn't look like one, so such a run is also scored as a sentence.
    const flushShort = () => {
      const words = short.filter((p) => p.words).length;
      if (words >= 6) out.push({ ids: encode(short.map((p) => p.words).filter(Boolean).join(" ")).slice(0, SIZE - 2), parts: short, joined: true });
      short = [];
    };
    texts.forEach((text, t) => {
      for (const m of text.matchAll(/[^\n]+(?:\n+|$)|\n+/g)) {
        const end = m.index + m[0].length;
        for (let start = m.index, cut; start < end; start = cut) {
          cut = Math.min(end, start + CHARS);
          let ids;
          for (;;) {
            if (cut < end && /[\uDC00-\uDFFF]/.test(text[cut]) && cut - start > 1) cut--; // don't split an emoji
            const tail = cut === text.length && text[cut - 1] !== "\n" && t < texts.length - 1 ? "\n" : ""; // keep texts apart
            ids = encode(text.slice(start, cut) + tail);
            if (ids.length <= SIZE - 2) break;
            if (cut - start <= 2) { ids = ids.slice(0, SIZE - 2); break; }
            cut = start + Math.max(1, Math.floor((cut - start) * Math.min(0.9, (SIZE - 2) / ids.length)));
          }
          const part = { t, start, end: cut, ids };
          if (cur.ids.length + ids.length > SIZE - 2) flush();
          for (const id of ids) cur.ids.push(id);
          cur.parts.push(part);
          const words = m[0].length > 60 ? "too long" : m[0].trim();
          if (/\s\S+\s/.test(words) || words === "too long") flushShort();
          else short.push({ ...part, words });
          if (short.length >= 100) flushShort(); // fits one window
        }
      }
    });
    flush();
    flushShort();
    return out;
  }

  /** The lines to cut from a flagged window: the worst ones on their own, and more of them until the rest looks clean. */
  async function worstLines(w) {
    if (w.joined || w.parts.length === 1) return w.parts;
    const alone = await score(w.parts.map((p) => p.ids));
    const order = w.parts.map((_, i) => i).sort((a, b) => alone[b] - alone[a]);
    for (let n = Math.max(1, alone.filter((s) => s >= threshold).length); n < order.length; n *= 2) {
      const cut = new Set(order.slice(0, n));
      const rest = w.parts.filter((_, i) => !cut.has(i)).flatMap((p) => p.ids);
      if ((await score([rest]))[0] < threshold) return w.parts.filter((_, i) => cut.has(i));
    }
    return w.parts;
  }

  /** Replaces injected passages in a list of texts with NOTICE. */
  async function sanitizeTexts(texts) {
    const all = windows(texts);
    const scores = await score(all.map((w) => w.ids));
    const cuts = texts.map(() => []);
    const removed = [];
    for (const [i, w] of all.entries()) {
      if (scores[i] < threshold) continue;
      const bad = await worstLines(w);
      removed.push({ score: scores[i], text: bad.map((p) => texts[p.t].slice(p.start, p.end)).join("") });
      for (const p of bad) cuts[p.t].push(p);
    }
    const out = texts.map((text, t) => {
      let s = "", at = 0;
      for (const c of cuts[t].sort((a, b) => a.start - b.start)) {
        if (c.end <= at) continue; // cut twice: by its window and as part of a run of short lines
        const kept = text.slice(at, c.start);
        if (at === 0 || kept.trim()) s += `${kept}${NOTICE}\n`; // neighbours share one notice
        at = c.end;
      }
      return at ? s + text.slice(at) : text;
    });
    return { texts: out, removed };
  }

  /** Cleans every string in an MCP payload. Returns the same object when nothing was found. */
  async function sanitize(payload) {
    const found = [];
    collect(payload, (s) => (found.push(s), s));
    const { texts, removed } = await sanitizeTexts(found);
    let i = 0;
    return { payload: removed.length ? collect(payload, () => texts[i++]) : payload, removed };
  }

  return { sanitize, score, encode, windows, threshold };
}

const isJson = (s) => {
  if (!/^\s*[[{]/.test(s)) return false;
  try { JSON.parse(s); return true; } catch { return false; }
};

/** Walks a payload and passes each piece of text to `each`; returns a copy holding what `each` returned.
 *  Text that is itself JSON is opened, and only its string literals change, so it stays valid JSON with
 *  the same numbers and layout. Binary data is skipped. */
export function collect(value, each) {
  if (typeof value === "string") {
    if (!isJson(value)) return value ? each(value) : value;
    return value.replace(/"(?:[^"\\]|\\.)*"/g, (literal) => {
      const s = JSON.parse(literal);
      const r = collect(s, each);
      return r === s ? literal : JSON.stringify(r);
    });
  }
  if (Array.isArray(value)) return value.map((v) => collect(v, each));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => {
    const binary = (k === "data" && (value.type === "image" || value.type === "audio")) || (k === "blob" && typeof value.uri === "string");
    const label = /^(type|role|mimeType)$/.test(k) && /^\S{1,64}$/.test(v);
    if (binary || label) return [k, v];
    if (k === "structuredContent") return [k, JSON.parse(collect(JSON.stringify(v), each))]; // names of fields are text here too
    return [k, collect(v, each)];
  }));
}
