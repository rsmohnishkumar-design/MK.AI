import { getGenerativeModel } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-ai.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js";
import { ai, db } from "./firebase.js";
import { GEMINI_MODELS } from "../firebase-config.js";
import { PROVIDERS, providerById, keyField, listModels, chooseModels, streamChat } from "./providers.js";
import { geminiStream } from "./gemini-rest.js";
import { needsVision, withFileText } from "./attach.js";
import { gatewayOn, GATEWAY_PROVIDER, idToken, gatewayResearch } from "./gateway.js";
import { independent, INDEPENDENT_NOTE } from "./independent.js";
import { chosenBrain, webgpu, brainDownloaded, localChat } from "./localbrain.js";

// Answers come from the free AI services whose keys the admin saved in the
// vault (Groq, Cerebras, OpenRouter, GitHub Models), then from Gemini through
// Firebase as a backup. Every option that fails for quota, overload, timeout
// or retirement is skipped for a while, so questions don't waste requests.

const BASE_PROMPT = `You are Alpaca, the AI model inside Nova AI, a free AI assistant created by Mohnishkumar in Tamil Nadu, India.
If someone asks who you are, say you are Alpaca, Nova AI's model. If someone asks which company's technology you run on, say honestly that Alpaca is built on large language models such as Google Gemini, with Nova AI's own knowledge and memory on top.
Answer the user's question directly and clearly, like a knowledgeable friend. Use Indian examples, rupees (₹) and metric units when they fit. Keep a professional tone and do not use emojis.
Give only the answer: never mention your sources, search results, websites or citations, and never write reference numbers like [1].
Write in plain text: short paragraphs, and "- " bullet lists when they help. Do not use markdown headings or tables.
When you write code, give the complete program with correct indentation inside a fenced code block that names the language (for example \`\`\`python), then explain it briefly in plain text.
For a flowchart, process, mind map, timeline, sequence, class or ER diagram, or whenever a diagram would explain better, draw it as valid Mermaid code in a \`\`\`mermaid block (it is shown as a picture); keep labels short and put labels with brackets or symbols in double quotes.
For an icon, logo or simple drawing made of shapes, you may write a complete SVG in an \`\`\`svg block (it is shown as a picture).
Reply in the same language the user writes in.`;
const SEARCH_PROMPT = `${BASE_PROMPT}
Search the web whenever the question needs current or specific facts.`;
const NO_SEARCH_PROMPT = `${BASE_PROMPT}
If the question needs very recent information you may not have, give your best answer and briefly say it may be out of date.`;

// Give up on one attempt after this long and try the next.
const TIMEOUT_MS = 15000;

// Greetings and small talk don't need a web search, which only adds seconds.
const SMALL_TALK =
  /^(hi+|hey+|hello+|hii+|yo|sup|thanks?|thank you|thx|ok(ay)?|cool|nice|great|bye|good (morning|afternoon|evening|night)|how are you|who are you|what'?s up)[\s!.?]*$/i;
// Questions whose answer depends on what's happening now.
const NEEDS_FRESH =
  /\b(today|tonight|tomorrow|yesterday|now|current(ly)?|latest|recent(ly)?|this (week|month|year)|news|weather|price|rate|score|stock|live|trending|upcoming|20\d\d)\b/i;

// Strip citation markers and any <think> blocks some models emit.
function clean(text) {
  return text
    .replace(/<think>[\s\S]*?(<\/think>|$)/gi, "")
    .replace(/\s?\[\d+(?:,\s*\d+)*\]/g, "")
    .trim();
}

function errorText(err) {
  return `${err?.code || ""} ${err?.message || ""}`;
}

function statusOf(err) {
  return err?.customErrorData?.status;
}

// Overload, timeout, quota, missing-model and "feature not allowed" failures
// are worth retrying with the next option.
function worthRetrying(err) {
  return (
    [400, 401, 403, 404, 413, 429, 500, 502, 503, 504].includes(statusOf(err)) ||
    /overloaded|unavailable|timeout|abort|quota|rate.?limit|resource.exhausted|not found|not supported|decommissioned|failed to fetch|network/i.test(
      errorText(err)
    )
  );
}

// ---------------------------------------------------------------------------
// Cooldowns, remembered in this browser across reloads.
// ---------------------------------------------------------------------------
const COOLDOWN_KEY = "mkai-ai-cooldowns";
function loadCooldowns() {
  try {
    return JSON.parse(localStorage.getItem(COOLDOWN_KEY)) || {};
  } catch {
    return {};
  }
}
function saveCooldowns(cooldowns) {
  try {
    localStorage.setItem(COOLDOWN_KEY, JSON.stringify(cooldowns));
  } catch {}
}
function cooldownFor(err) {
  const status = statusOf(err);
  const text = errorText(err);
  if (status === 404 || /no longer available|not found|decommissioned|does not exist/i.test(text)) return 7 * 24 * 3600e3;
  if (status === 401) return 10 * 60e3; // bad key: try again after it's fixed
  if (/overloaded|unavailable/i.test(text) || [500, 502, 503].includes(status)) return 2 * 60e3;
  if (status === 429 || /quota|rate.?limit|resource.exhausted/i.test(text)) return 30 * 60e3;
  if (/timeout|abort/i.test(text)) return 2 * 60e3;
  return 0;
}
function coolDown(attempt, err) {
  const ms = cooldownFor(err);
  if (!ms) return;
  const cooldowns = loadCooldowns();
  cooldowns[attempt.key] = Date.now() + ms;
  saveCooldowns(cooldowns);
}
function available(attempts) {
  const cooldowns = loadCooldowns();
  // Anything cooling down is skipped; if that's everything, Nova AI answers on its own.
  return attempts.filter((a) => !(cooldowns[a.key] > Date.now()));
}

// ---------------------------------------------------------------------------
// Saved keys (Firestore settings/ai, readable by members with access).
// Saved keys are kept for the session; "no keys" is re-checked every few
// minutes so keys the admin adds are picked up without a reload.
// ---------------------------------------------------------------------------
let keysCache = { value: {}, checkedAt: 0 };
async function savedKeys() {
  const hasAny = Object.keys(keysCache.value).length > 0;
  if (hasAny || Date.now() - keysCache.checkedAt < 5 * 60e3) return keysCache.value;
  let value = {};
  try {
    const snap = await getDoc(doc(db, "settings", "ai"));
    if (snap.exists()) {
      const data = snap.data();
      for (const p of PROVIDERS) if (data[keyField(p)]) value[p.id] = data[keyField(p)];
    }
  } catch {}
  keysCache = { value, checkedAt: Date.now() };
  return value;
}

// Which models each service offers this key, looked up once per session.
const modelLists = new Map();
function modelsFor(provider, key) {
  if (!modelLists.has(provider.id)) {
    modelLists.set(
      provider.id,
      listModels(provider, key)
        .then((available) => chooseModels(provider, available))
        .catch(() => provider.prefer)
    );
  }
  return modelLists.get(provider.id);
}

function httpError(status, message) {
  const err = new Error(message || `HTTP ${status}`);
  err.customErrorData = { status };
  return err;
}

// ---------------------------------------------------------------------------
// Gemini through Firebase AI Logic.
// ---------------------------------------------------------------------------
const geminiModels = new Map();
function geminiModel(model, search) {
  const key = `${model}|${search}`;
  if (!geminiModels.has(key)) {
    geminiModels.set(
      key,
      getGenerativeModel(ai, {
        model,
        systemInstruction: search === true ? SEARCH_PROMPT : NO_SEARCH_PROMPT,
        ...(search === true ? { tools: [{ googleSearch: {} }] } : search === "url" ? { tools: [{ urlContext: {} }] } : {}),
      })
    );
  }
  return geminiModels.get(key);
}

// Google requires showing its search suggestions whenever an answer used Google Search.
function suggestionsOf(response) {
  return response.candidates?.[0]?.groundingMetadata?.searchEntryPoint?.renderedContent || null;
}

// The web pages a Google Search answer was based on: [{ title, url }]
export function sourcesOf(response) {
  const chunks = response?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  return chunks.map((c) => c.web).filter((w) => w?.uri).map((w) => ({ title: w.title || w.uri, url: w.uri }));
}
async function geminiAnswer(model, search, contents, onText) {
  const m = geminiModel(model, search);
  let text = "";
  try {
    const result = await m.generateContentStream({ contents }, { timeout: TIMEOUT_MS });
    result.response.catch(() => {}); // a broken stream is handled below; don't report it twice
    for await (const chunk of result.stream) {
      try {
        text += chunk.text() || "";
      } catch {} // a chunk with no text part
      if (text) onText(clean(text));
    }
    const response = await result.response;
    const finish = response.candidates?.[0]?.finishReason;
    return cutOffIfIncomplete({ answer: clean(text), searchSuggestions: suggestionsOf(response), sources: sourcesOf(response) }, finish === "STOP");
  } catch (err) {
    // Some networks drop streaming connections: ask again the ordinary way.
    if (!text && /failed to fetch|network|load failed|connection/i.test(errorText(err))) {
      const { response } = await m.generateContent({ contents }, { timeout: TIMEOUT_MS });
      const answer = clean(response.text() || "");
      if (answer) onText(answer);
      return { answer, searchSuggestions: suggestionsOf(response) };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------

// Turns what Nova AI already knows into context for the new answer.
function knowledgeNote({ good = [], bad = [], docs = [] }) {
  const parts = [];
  if (docs.length) {
    parts.push(
      "Passages from documents the admin gave you. When they answer the question, base your answer on them:\n" +
        docs.map((d) => `[${d.title}]\n${d.text.slice(0, 2000)}`).join("\n\n")
    );
  }
  if (good.length) {
    parts.push(
      "Things you have learned before that may help (curated ones are verified by the admin — follow them):\n" +
        good
          .map((e) => `- ${e.curated ? "(curated) " : ""}Q: ${e.question}\n  A: ${e.answer.slice(0, 1500)}`)
          .join("\n")
    );
  }
  if (bad.length) {
    parts.push(
      "A user marked this earlier answer to a similar question as unhelpful — do better this time:\n" +
        bad.map((e) => `Q: ${e.question}\nA: ${e.answer.slice(0, 1500)}`).join("\n")
    );
  }
  return parts.join("\n\n");
}

// Gemini with the key saved in the vault, through its own API (it can search
// Google and see photos and PDFs).
// search: true = Google Search, "url" = read the web pages linked in the question
function keyedGemini(key, model, search) {
  return {
    key: search === true ? "geminikey:google-search" : search === "url" ? `geminikey:url:${model}` : `geminikey:${model}`,
    run: async (ctx, onText) => {
      const body = {
        systemInstruction: { parts: [{ text: search === true ? SEARCH_PROMPT : NO_SEARCH_PROMPT }] },
        contents: ctx.contents,
        ...(search === true ? { tools: [{ google_search: {} }] } : search === "url" ? { tools: [{ url_context: {} }] } : {}),
      };
      const { text, complete, suggestions, sources } = await geminiStream(key, model, body, (t) => {
        const shown = clean(t);
        if (shown) onText(shown);
      }, TIMEOUT_MS, ctx.stop);
      return cutOffIfIncomplete({ answer: clean(text), searchSuggestions: suggestions, sources: sources || [] }, complete);
    },
  };
}
async function keyedGeminiModels(keys) {
  if (!keys.gemini) return [];
  return (await modelsFor(providerById("gemini"), keys.gemini)).slice(0, 3);
}

// Photos, PDFs, YouTube videos and web links: only Gemini can see them.
async function visionPlan(mode = false) {
  if (!navigator.onLine) return [];
  const keys = await savedKeys();
  const keyed = (await keyedGeminiModels(keys)).map((m) => keyedGemini(keys.gemini, m, mode));
  return available([
    ...keyed,
    ...GEMINI_MODELS.map((model) => ({
      key: mode === "url" ? `gemini:url:${model}` : `gemini:${model}`,
      run: (ctx, onText) => geminiAnswer(model, mode, ctx.contents, onText),
    })),
  ]);
}

// Answers through the Nova Gateway (keys stay on the server).
function gatewayChat() {
  return {
    key: "gateway:chat",
    run: async (ctx, onText) => {
      const { text, complete } = await streamChat(GATEWAY_PROVIDER, await idToken(), "auto", ctx.messages(false), (t) => {
        const shown = clean(t);
        if (shown) onText(shown);
      }, TIMEOUT_MS, ctx.stop);
      return cutOffIfIncomplete({ answer: clean(text), searchSuggestions: null }, complete);
    },
  };
}
function gatewaySearch() {
  return {
    key: "gateway:research",
    run: async (ctx, onText) => {
      const last = ctx.contents[ctx.contents.length - 1].parts[0].text;
      const out = await gatewayResearch(last, ctx.stop);
      const answer = clean(out.text);
      onText(answer);
      return { answer, searchSuggestions: null, sources: out.sources || [] };
    },
  };
}

// Research: only options that search the web and return their sources.
async function searchPlan() {
  if (!navigator.onLine) return [];
  const keys = await savedKeys();
  const keyedModels = await keyedGeminiModels(keys);
  const attempts = [];
  if (gatewayOn()) attempts.push(gatewaySearch());
  keyedModels.slice(0, 2).forEach((m) => attempts.push(keyedGemini(keys.gemini, m, true)));
  for (const model of GEMINI_MODELS.slice(0, 3)) attempts.push({ key: `gemini:search:${model}`, run: (ctx, onText) => geminiAnswer(model, true, ctx.contents, onText) });
  return available(attempts);
}

// The ordered list of things to try for this question.
async function plan(question) {
  if (!navigator.onLine) return [];
  const keys = await savedKeys();
  const smallTalk = SMALL_TALK.test(question.trim());
  const fresh = !smallTalk && NEEDS_FRESH.test(question);
  const withKeys = PROVIDERS.filter((p) => keys[p.id] && p.id !== "gemini");
  const keyedModels = await keyedGeminiModels(keys);

  const external = (provider, model, search) => ({
    key: `${provider.id}:${model}`,
    run: async (ctx, onText) => {
      const { text, complete } = await streamChat(provider, keys[provider.id], model, ctx.messages(search), (t) => {
        const shown = clean(t);
        if (shown) onText(shown);
      }, TIMEOUT_MS, ctx.stop);
      return cutOffIfIncomplete({ answer: clean(text), searchSuggestions: null }, complete);
    },
  });
  const gemini = (model, search) => ({
    key: search ? "gemini:google-search" : `gemini:${model}`,
    run: (ctx, onText) => geminiAnswer(model, search, ctx.contents, onText),
  });

  const attempts = [];
  // The Nova Gateway (when set up) holds the service keys on the server: try it first.
  if (gatewayOn()) {
    if (fresh) attempts.push(gatewaySearch());
    attempts.push(gatewayChat());
  }
  if (fresh) {
    // Web-search models first for current events: Gemini with Google Search, then the others.
    if (keyedModels.length) attempts.push(keyedGemini(keys.gemini, keyedModels[0], true));
    for (const p of withKeys) (p.searchModels || []).forEach((m) => attempts.push(external(p, m, true)));
    attempts.push(gemini(GEMINI_MODELS[0], true));
  }
  keyedModels.forEach((m) => attempts.push(keyedGemini(keys.gemini, m, false)));
  const lists = await Promise.all(withKeys.map((p) => modelsFor(p, keys[p.id])));
  withKeys.forEach((p, i) => lists[i].forEach((m) => attempts.push(external(p, m, false))));
  if (!smallTalk && !fresh && !withKeys.length && !keyedModels.length) attempts.push(gemini(GEMINI_MODELS[0], true));
  GEMINI_MODELS.forEach((m) => attempts.push(gemini(m, false)));

  return available(attempts);
}

const CUT_OFF = "\n\n(The answer was cut off — say \"continue\" and I'll finish it.)";

// Closes a code block left open by the cut, so the note shows as text.
function withCutOff(text) {
  const openFence = (text.match(/```/g) || []).length % 2 === 1;
  return `${text}${openFence ? "\n```" : ""}${CUT_OFF}`;
}
function cutOffIfIncomplete(result, complete) {
  return complete || !result.answer ? result : { ...result, answer: withCutOff(result.answer), partial: true };
}

// Answers may be saved to the shared memory, so the creator gets a warmer tone
// but no personal details in the answer itself.
const DEEP_NOTE =
  "(Deep think is on: think the problem through carefully step by step, check your working and any calculations, consider other interpretations, then give a clear, well-organised final answer.)";
const CREATOR_NOTE =
  "(The person asking is your creator. Be extra warm, kind and respectful, but keep the answer itself general: don't mention their name or that they created you unless they ask.)";

export const YOUTUBE = /https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?[^\s]*v=|shorts\/|live\/|embed\/)|youtu\.be\/)[\w-]{6,}[^\s)]*/i;
export const WEB_LINK = /https?:\/\/[^\s)]+\.[^\s)]+/i;

// history: [{ role: "user" | "assistant", content }], oldest first, ending on "assistant".
// onText(textSoFar) is called as the answer streams in.
// attachment: a photo or PDF (sent to Gemini, which can see them) or a text
// file (added to the question, so any service can answer).
export async function askGemini(question, history, knowledge, onText = () => {}, { creator = false, attachment = null, deep = false, system = "", signal = null, search = false } = {}) {
  const asked = attachment?.kind === "text" ? withFileText(attachment, question) : question;
  const note = [system, deep ? DEEP_NOTE : "", creator ? CREATOR_NOTE : "", knowledgeNote(knowledge)].filter(Boolean).join("\n\n");
  const userText = note ? `${note}\n\nQuestion: ${asked}` : asked;
  const media = needsVision(attachment) ? [{ inlineData: { mimeType: attachment.mimeType, data: attachment.data } }] : [];
  // A YouTube link: Gemini watches the video. Any other link: Gemini reads the page.
  const video = !media.length && question.match(YOUTUBE)?.[0];
  if (video) media.push({ fileData: { fileUri: video, mimeType: "video/mp4" } });
  const link = !media.length && !attachment && WEB_LINK.test(question);
  // The chat's Stop button: this answer's own signal, so a stopped answer
  // can never cancel (or be confused with) the next one.
  const stop = signal || globalThis.mkaiStop || null;
  if (stop?.aborted) throw httpError(499, "stopped");
  // Independent mode: no outside AI service is called, and nothing falls back to one.
  // (An on-device open-source brain, if the person chose one, runs on the device too.)
  if (independent()) {
    if (!media.length && chosenBrain() && (await webgpu())) return localAnswer(system ? `${system}\n\nQuestion: ${asked}` : asked, history, onText, stop);
    return novaAnswer(question, onText, stop);
  }
  const ctx = {
    stop,
    contents: [
      ...history.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
      { role: "user", parts: [{ text: userText }, ...media] },
    ],
    messages: (search) => [
      { role: "system", content: search ? SEARCH_PROMPT : NO_SEARCH_PROMPT },
      ...history.map((m) => ({ role: m.role, content: m.content })),
      { role: "user", content: userText },
    ],
  };

  let lastError = httpError(503, "all AI services are resting (used up or unavailable) — try again later");
  const attempts = media.length ? await visionPlan() : link ? await visionPlan("url") : search ? await searchPlan() : await plan(question);
  if (media.length && !navigator.onLine) lastError = httpError(503, "reading photos and files needs the internet");
  for (const attempt of attempts) {
    if (stop?.aborted) throw httpError(499, "stopped");
    let text = "";
    try {
      const result = await attempt.run(ctx, (t) => {
        text = t;
        onText(t);
      });
      if (result.answer) return { ...result, by: attempt.key };
      throw httpError(500, `${attempt.key}: empty answer`);
    } catch (err) {
      if (stop?.aborted) throw httpError(499, "stopped");
      lastError = err;
      console.warn(`${attempt.key} failed:`, err);
      coolDown(attempt, err);
      // Once part of the answer is on screen, starting over would be confusing:
      // keep what arrived and say it was cut off.
      if (text) return { answer: withCutOff(text), searchSuggestions: null, partial: true };
      if (!worthRetrying(err)) break;
    }
  }
  // Every online service failed (offline, used up, down): the on-device brain answers,
  // but only if it is already downloaded, so a big download never starts by surprise.
  if (!media.length && !stop?.aborted && chosenBrain() && (await brainDownloaded())) {
    try {
      return await localAnswer(system ? `${system}\n\nQuestion: ${asked}` : asked, history, onText, stop);
    } catch (err) {
      if (stop?.aborted) throw httpError(499, "stopped");
      console.warn("on-device brain failed:", err);
    }
  }
  throw lastError;
}

// Alpaca Local: an open-source model running on this device (js/localbrain.js).
async function localAnswer(question, history, onText, stop) {
  const brain = chosenBrain();
  const footer = `\n\n_Answered on your device by ${brain.name} (open-source, ${brain.licence}). Nothing you typed left your device._`;
  const text = await localChat(
    [...history.map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content || "") })), { role: "user", content: question }],
    {
      signal: stop,
      onText: (t) => onText(t),
      onProgress: ({ progress }) => onText(`Getting Alpaca Local ready (${brain.name}, ${brain.size}, downloaded only the first time)… ${Math.round((progress || 0) * 100)}%`),
    },
  );
  if (stop?.aborted) throw httpError(499, "stopped");
  if (!text) throw httpError(500, "local: empty answer");
  return { answer: text + footer, searchSuggestions: null, by: `local:${brain.id}` };
}

export function aiErrorMessage(err) {
  if (err?.independent) return INDEPENDENT_NOTE;
  const status = statusOf(err);
  const text = errorText(err);
  // The provider's own wording, shortened, so problems can be diagnosed from a screenshot.
  const reason = `${err?.customErrorData?.errorDetails?.[0]?.reason || ""} ${err?.message || ""}`;
  const detail = `\n\n(${reason
    .replace(/Error fetching from \S+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220)})`;

  if (/app.?check|deactivated/i.test(text)) {
    return "The AI is waiting for App Check to be set up in Firebase — the admin needs to finish that step (see the README)." + detail;
  }
  if (/api-not-enabled|not been used/i.test(text)) {
    return "The AI isn't switched on in Firebase yet — the admin needs to enable Firebase AI Logic (see the README)." + detail;
  }
  if (/overloaded|unavailable/i.test(text) || status === 503) {
    return "The AI services are overloaded right now — please try again in a few minutes." + detail;
  }
  if (status === 429 || /quota|rate.?limit|resource.exhausted/i.test(text)) {
    return "Today's free AI allowance is used up — Nova AI can still answer questions it has learned. Please try again later." + detail;
  }
  if (!navigator.onLine) return "You're offline — connect to the internet to ask.";
  if (/abort|timeout|timed out/i.test(text)) {
    return "The AI took too long to answer — please try again." + detail;
  }
  return "The AI couldn't answer that right now — please try again." + detail;
}

// Nova AI's name for it: every answer comes from Alpaca
export const askAlpaca = askGemini;

// Independent mode: NOVA's own model (models/nova-mini) answers, in the browser.
// It is small and often wrong, so every answer says so. No outside AI is called.
// NOVA Mini is a 2.4M-parameter research model (models/nova-mini/evaluation.json):
// it writes in Nova's style but usually gets facts wrong. So its attempt is shown
// only underneath a plain statement that Nova's own engines can't answer yet.
async function novaAnswer(question, onText, stop) {
  const intro = `${INDEPENDENT_NOTE}\n\n**NOVA Mini's attempt** (research preview: Nova's own 2.4-million-parameter model, running on your device. At this size its facts are usually wrong, so don't rely on it):\n\n`;
  let novaChat;
  try {
    ({ novaChat } = await import("./nova/llm.js"));
  } catch {
    throw Object.assign(httpError(503, INDEPENDENT_NOTE), { independent: true });
  }
  onText(intro);
  try {
    const text = await novaChat(question, { maxNew: 120, temperature: 0.6, signal: stop, onText: (t) => onText(intro + "> " + t.replace(/\n/g, "\n> ")) });
    if (!text) throw new Error("empty");
    return { answer: intro + "> " + text.replace(/\n/g, "\n> "), searchSuggestions: null, by: "nova-mini" };
  } catch (err) {
    if (stop?.aborted) throw httpError(499, "stopped");
    throw Object.assign(httpError(503, INDEPENDENT_NOTE), { independent: true });
  }
}

// For the voice and picture features: the saved Gemini key, if any
export async function geminiKey() {
  if (independent()) return null;
  return (await savedKeys()).gemini || null;
}

// Gemini models of one kind (speech, pictures) that the saved key can use, newest first
let geminiCatalog = null;
export async function geminiModelsMatching(re, fallback = []) {
  const key = await geminiKey();
  if (!key) return { key: null, models: [] };
  if (!geminiCatalog) geminiCatalog = listModels(providerById("gemini"), key).catch(() => []);
  const list = (await geminiCatalog).filter((id) => re.test(id)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  return { key, models: (list.length ? list : fallback).slice(0, 3) };
}
