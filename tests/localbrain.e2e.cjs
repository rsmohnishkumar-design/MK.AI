const { chromium } = require("playwright");
const path = require("path");
// On-device brains (js/localbrain.js + js/ai.js) in a real browser, with a stand-in
// WebLLM (tests/fixtures/fake-webllm.js) so no model is downloaded.
//   python3 -m http.server 8000 (from the folder ABOVE MK.AI), then
//   node tests/localbrain.e2e.cjs <dir with node_modules/firebase>
const S = process.argv[2];
const FAKE = path.join(__dirname, "fixtures", "fake-webllm.js");
let fails = 0;
const check = (n, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${n} ${extra}`); if (!ok) fails++; };
async function page(browser, { gpu }) {
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.route(/gstatic\.com\/firebasejs\/[\d.]+\/([\w-]+\.js)/, (r) => r.fulfill({ path: path.join(S, "node_modules/firebase", r.request().url().split("/").pop()), contentType: "text/javascript" }));
  await p.route("https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.89/+esm", (r) => r.fulfill({ path: FAKE, contentType: "text/javascript" }));
  await p.route(/^https:\/\/(?!cdn\.jsdelivr|www\.gstatic)/, (r) => r.abort()); // every online AI service is "down"
  if (gpu) await p.addInitScript(() => { Object.defineProperty(navigator, "gpu", { value: { requestAdapter: async () => ({ features: new Set(["shader-f16"]) }) } }); });
  else await p.addInitScript(() => { Object.defineProperty(navigator, "gpu", { value: undefined }); });
  await p.goto("http://localhost:8000/MK.AI/demo.html").catch(() => {});
  return { p, errors };
}
(async () => {
  const b = await chromium.launch(); setTimeout(() => { console.log("TIMEOUT"); process.exit(2); }, 200000);
  // 1. Independent mode + brain chosen + WebGPU: the on-device brain answers
  {
    const { p, errors } = await page(b, { gpu: true });
    const r = await p.evaluate(async () => {
      localStorage.setItem("mkai-independent", "1");
      localStorage.setItem("nova-local-brain", "Qwen2.5-1.5B-Instruct");
      const ai = await import("/MK.AI/js/ai.js");
      const seen = [];
      const res = await ai.askGemini("Who wrote Thirukkural?", [{ role: "user", content: "hi" }, { role: "assistant", content: "Hello!" }], { good: [], bad: [], docs: [] }, (t) => seen.push(t));
      return { res, seen, model: window.__loadedModel, msgs: window.__lastMessages };
    });
    check("independent mode uses the on-device brain", /Hello from the on-device brain\./.test(r.res.answer) && r.res.by === "local:Qwen2.5-1.5B-Instruct", r.res.by);
    check("answer says it ran on the device, with licence", /Answered on your device by Qwen 2\.5 1\.5B \(open-source, Apache-2\.0\)/.test(r.res.answer));
    check("shows download progress first", r.seen.some((t) => /Getting Alpaca Local ready .*50%/.test(t)));
    check("uses the f16 build when the GPU supports it", r.model === "Qwen2.5-1.5B-Instruct-q4f16_1-MLC", r.model);
    check("sends chat history and a system prompt", r.msgs[0].role === "system" && r.msgs.some((m) => m.content === "Hello!") && r.msgs.at(-1).content === "Who wrote Thirukkural?");
    check("no page errors", !errors.length, errors.join(" | "));
  }
  // 2. Normal mode, offline (online AI unreachable), brain downloaded: falls back to it
  {
    const { p } = await page(b, { gpu: true });
    await p.evaluate(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
    const r = await p.evaluate(async () => {
      localStorage.setItem("mkai-independent", "0");
      localStorage.setItem("nova-local-brain", "SmolLM2-360M-Instruct");
      const ai = await import("/MK.AI/js/ai.js");
      try { return { res: await ai.askGemini("What is 2+2?", [], { good: [], bad: [], docs: [] }, () => {}), model: window.__loadedModel }; } catch (e) { return { err: e.message }; }
    });
    check("online AI down: falls back to the downloaded on-device brain", r.res && /on-device brain/.test(r.res.answer) && r.model === "SmolLM2-360M-Instruct-q4f16_1-MLC", JSON.stringify(r).slice(0, 200));
  }
  // 3. No WebGPU: independent mode still answers with NOVA Mini, nothing breaks
  {
    const { p } = await page(b, { gpu: false });
    const r = await p.evaluate(async () => {
      localStorage.setItem("mkai-independent", "1");
      localStorage.setItem("nova-local-brain", "Qwen2.5-1.5B-Instruct");
      const lb = await import("/MK.AI/js/localbrain.js");
      const ai = await import("/MK.AI/js/ai.js");
      let res; try { res = await ai.askGemini("Hello", [], { good: [], bad: [], docs: [] }, () => {}); } catch (e) { res = { err: e.message }; }
      return { gpu: await lb.webgpu(), res, model: window.__loadedModel || null };
    });
    check("without WebGPU the brain is skipped (NOVA Mini path)", r.gpu === null && !r.model && (/NOVA Mini/.test(r.res.answer || "") || /Independent mode/.test(r.res.err || "")), JSON.stringify(r).slice(0, 160));
  }
  // 4. Brain off: never loads a model
  {
    const { p } = await page(b, { gpu: true });
    await p.evaluate(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
    const r = await p.evaluate(async () => {
      localStorage.setItem("mkai-independent", "0");
      localStorage.removeItem("nova-local-brain");
      const ai = await import("/MK.AI/js/ai.js");
      try { await ai.askGemini("Hi", [], { good: [], bad: [], docs: [] }, () => {}); } catch (e) {}
      return window.__loadedModel || null;
    });
    check("brain off: no model is loaded", r === null, String(r));
  }
  console.log(`\n${fails} failure(s)`);
  await b.close();
  process.exit(fails ? 1 : 0);
})();
