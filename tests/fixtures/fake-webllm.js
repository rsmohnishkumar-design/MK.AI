export async function hasModelInCache() { return true; }
export async function deleteModelAllInfoInCache() {}
export async function CreateMLCEngine(id, { initProgressCallback } = {}) {
  initProgressCallback?.({ text: "loading", progress: 0.5 });
  initProgressCallback?.({ text: "done", progress: 1 });
  window.__loadedModel = id;
  return {
    async unload() {}, interruptGenerate() {},
    chat: { completions: { async create({ stream, messages }) {
      window.__lastMessages = messages;
      const words = ["Hello ", "from ", "the ", "on-device ", "brain."];
      if (!stream) return { choices: [{ message: { content: words.join("") } }] };
      return (async function* () { for (const w of words) yield { choices: [{ delta: { content: w } }] }; })();
    } } },
  };
}
