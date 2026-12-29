// "Alpaca Local": open-source AI models that run entirely on the user's own device
// (WebGPU, via WebLLM). Nothing typed is sent to any AI service. The first use
// downloads the model once (from Hugging Face) and the browser keeps it.
// Used in Independent mode, and as a backup when the online AI services can't answer.
// Licences: SmolLM2 and Qwen2.5 Apache-2.0, Phi-3.5 MIT.
const WEBLLM = "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.89/+esm";
const KEY = "nova-local-brain";

export const BRAINS = [
  { id: "SmolLM2-360M-Instruct", name: "SmolLM2 360M", size: "about 0.4 GB", note: "fast, for phones and tablets; simple answers", licence: "Apache-2.0", f16: "SmolLM2-360M-Instruct-q4f16_1-MLC", f32: "SmolLM2-360M-Instruct-q4f32_1-MLC" },
  { id: "Qwen2.5-1.5B-Instruct", name: "Qwen 2.5 1.5B", size: "about 1 GB", note: "best balance; good English, some Tamil and Hindi", licence: "Apache-2.0", f16: "Qwen2.5-1.5B-Instruct-q4f16_1-MLC", f32: "Qwen2.5-1.5B-Instruct-q4f32_1-MLC" },
  { id: "Phi-3.5-mini-instruct", name: "Phi-3.5 mini", size: "about 2.2 GB", note: "smartest; needs a laptop with a good graphics chip", licence: "MIT", f16: "Phi-3.5-mini-instruct-q4f16_1-MLC", f32: "Phi-3.5-mini-instruct-q4f32_1-MLC" },
];

const store = (k, v) => { try { return v === undefined ? localStorage.getItem(k) : (v ? localStorage.setItem(k, v) : localStorage.removeItem(k)); } catch { return null; } };
export const chosenBrain = () => BRAINS.find((b) => b.id === store(KEY)) || null;
export function setBrain(id) {
  store(KEY, id || "");
  document.dispatchEvent(new CustomEvent("nova-local-brain", { detail: id || "" }));
}

// WebGPU check: null if this device can't run on-device brains, else { f16 }.
let gpuInfo;
export async function webgpu() {
  if (gpuInfo !== undefined) return gpuInfo;
  try {
    const adapter = navigator.gpu && (await navigator.gpu.requestAdapter());
    gpuInfo = adapter ? { f16: adapter.features.has("shader-f16") } : null;
  } catch {
    gpuInfo = null;
  }
  return gpuInfo;
}

let lib, engine, engineModel, loading;
const modelIdFor = async (brain) => ((await webgpu())?.f16 ? brain.f16 : brain.f32);
const loadLib = async () => (lib ||= await import(/* @vite-ignore */ WEBLLM));

// Is the chosen brain already downloaded on this device?
export async function brainDownloaded(brain = chosenBrain()) {
  if (!brain || !(await webgpu())) return false;
  try {
    return await (await loadLib()).hasModelInCache(await modelIdFor(brain));
  } catch {
    return false;
  }
}

// Loads (downloading the first time) the chosen brain. onProgress({ text, progress 0..1 }).
export async function loadBrain(brain = chosenBrain(), onProgress = () => {}) {
  if (!brain) throw new Error("No on-device brain is chosen.");
  if (!(await webgpu())) throw new Error("This browser or device can't run on-device AI (it needs WebGPU: a recent Chrome or Edge).");
  const id = await modelIdFor(brain);
  if (engine && engineModel === id) return engine;
  if (loading) return loading;
  loading = (async () => {
    const { CreateMLCEngine } = await loadLib();
    if (engine) { try { await engine.unload(); } catch { /* ignore */ } }
    engine = await CreateMLCEngine(id, { initProgressCallback: (r) => onProgress({ text: r.text, progress: r.progress }) });
    engineModel = id;
    return engine;
  })();
  try {
    return await loading;
  } finally {
    loading = null;
  }
}

// Turns WebLLM's technical errors into something a person can act on.
export function brainError(e) {
  const m = String(e?.message || e || "");
  if (/failed to fetch|networkerror|load failed|err_|cors/i.test(m)) return "Couldn't download the model files. They come from huggingface.co, which this network may block (school Wi-Fi often does). Try home Wi-Fi or mobile data, then press the button again.";
  if (/quota|storage|space/i.test(m)) return "This device doesn't have enough free storage for this brain. Free some space, or pick a smaller brain.";
  if (/webgpu|adapter|device lost|gpu/i.test(m)) return "This device's graphics chip couldn't run the model. Try a smaller brain (SmolLM2 360M), or use Chrome/Edge on a laptop.";
  if (/memory|oom|allocation/i.test(m)) return "Not enough memory on this device for this brain. Pick a smaller one.";
  return `Couldn't load it (${m.slice(0, 160)}).`;
}

export async function deleteBrain(brain) {
  try {
    const l = await loadLib();
    for (const id of [brain.f16, brain.f32]) await l.deleteModelAllInfoInCache(id).catch(() => {});
  } catch { /* nothing cached */ }
  if (engine && [brain.f16, brain.f32].includes(engineModel)) { try { await engine.unload(); } catch { /* ignore */ } engine = null; engineModel = null; }
}

const SYSTEM = "You are Alpaca Local, Nova AI's on-device assistant, running privately on the user's own device. Answer clearly and briefly, like a friendly teacher. If you are not sure of a fact, say so instead of guessing.";

// Streams an answer. messages: [{ role, content }]. Returns the full text.
export async function localChat(messages, { onText = () => {}, signal = null, onProgress } = {}) {
  const eng = await loadBrain(chosenBrain(), onProgress);
  const stopIt = () => { try { eng.interruptGenerate(); } catch { /* ignore */ } };
  signal?.addEventListener("abort", stopIt, { once: true });
  try {
    const chunks = await eng.chat.completions.create({
      messages: [{ role: "system", content: SYSTEM }, ...messages.slice(-6)],
      stream: true,
      temperature: 0.5,
      max_tokens: 700,
    });
    let text = "";
    for await (const c of chunks) {
      text += c.choices?.[0]?.delta?.content || "";
      onText(text);
    }
    return text.trim();
  } finally {
    signal?.removeEventListener("abort", stopIt);
  }
}
