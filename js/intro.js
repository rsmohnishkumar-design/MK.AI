// Nova AI space intro: warp-speed starfield, glowing logo, and a swelling "ooooh" choir.
// Shown once per browser session. Sound needs a tap (browsers block autoplay), so the
// intro waits on an "Enter" button. If audio/nova-intro.mp3 exists (e.g. an ElevenLabs
// sound effect), it is used; otherwise the choir is synthesised with the Web Audio API.
// Respects "reduce motion" and remembers the mute choice on this device.
(function () {
  const KEY_SEEN = "nova-intro-seen", KEY_MUTE = "nova-intro-muted";
  const store = (s, k, v) => { try { return v === undefined ? s.getItem(k) : s.setItem(k, v); } catch { return null; } };
  if (store(sessionStorage, KEY_SEEN) || /[?&]nointro\b/.test(location.search)) return;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let muted = store(localStorage, KEY_MUTE) === "1";

  const css = `
  #novaIntro{position:fixed;inset:0;z-index:99999;background:radial-gradient(ellipse at 50% 55%,#1b1140 0%,#070418 55%,#000 100%);
    display:flex;align-items:center;justify-content:center;overflow:hidden;color:#fff;font-family:Inter,system-ui,sans-serif;transition:opacity 1s ease}
  #novaIntro canvas{position:absolute;inset:0;width:100%;height:100%}
  #novaIntro .ni-nebula{position:absolute;inset:-20%;background:
    radial-gradient(circle at 30% 40%,rgba(124,58,237,.35),transparent 40%),
    radial-gradient(circle at 70% 60%,rgba(14,165,233,.28),transparent 42%),
    radial-gradient(circle at 50% 80%,rgba(236,72,153,.18),transparent 40%);filter:blur(30px);animation:niSpin 40s linear infinite}
  #novaIntro .ni-core{position:relative;text-align:center;padding:16px}
  #novaIntro .ni-logo{width:120px;height:120px;border-radius:28px;filter:drop-shadow(0 0 28px rgba(167,139,250,.85)) drop-shadow(0 0 60px rgba(56,189,248,.45));
    animation:niPop 1.6s cubic-bezier(.2,.9,.3,1.3) both, niGlow 3s ease-in-out 1.6s infinite}
  #novaIntro h1{margin:22px 0 6px;font-size:clamp(34px,8vw,64px);letter-spacing:.35em;font-weight:700;padding-left:.35em;color:#fff}
  #novaIntro h1 span{display:inline-block;color:#ede9fe;text-shadow:0 0 18px rgba(167,139,250,.9),0 0 40px rgba(56,189,248,.6);opacity:0;transform:translateY(18px) scale(.8);animation:niLetter .7s ease forwards}
  #novaIntro p{margin:0 0 26px;color:#c7d2fe;opacity:0;animation:niFade 1s ease 1.6s forwards;font-size:15px;letter-spacing:.08em}
  #novaIntro .ni-enter{opacity:0;animation:niFade .8s ease 2s forwards;background:linear-gradient(90deg,#7c3aed,#0ea5e9);color:#fff;border:0;
    border-radius:999px;padding:14px 34px;font:600 16px Inter,system-ui,sans-serif;cursor:pointer;box-shadow:0 0 30px rgba(124,58,237,.7);min-height:48px}
  #novaIntro .ni-enter:hover{transform:scale(1.05)} #novaIntro .ni-enter:focus-visible{outline:3px solid #fff;outline-offset:3px}
  #novaIntro .ni-bar{position:absolute;bottom:16px;left:16px;right:16px;display:flex;justify-content:space-between}
  #novaIntro .ni-small{background:rgba(255,255,255,.08);color:#e0e7ff;border:1px solid rgba(255,255,255,.18);border-radius:999px;padding:8px 14px;font:13px Inter,system-ui,sans-serif;cursor:pointer;min-height:36px}
  #novaIntro.ni-warp .ni-core{animation:niZoom 1.8s ease-in forwards}
  @keyframes niPop{from{opacity:0;transform:scale(.2) rotate(-25deg)}to{opacity:1;transform:none}}
  @keyframes niGlow{50%{filter:drop-shadow(0 0 40px rgba(167,139,250,1)) drop-shadow(0 0 80px rgba(56,189,248,.65))}}
  @keyframes niLetter{to{opacity:1;transform:none}}
  @keyframes niFade{to{opacity:1}}
  @keyframes niSpin{to{transform:rotate(360deg)}}
  @keyframes niZoom{to{transform:scale(2.6);opacity:0;filter:blur(6px)}}
  @media (prefers-reduced-motion: reduce){#novaIntro *{animation-duration:.01s!important;animation-delay:0s!important}}`;
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  const el = document.createElement("div");
  el.id = "novaIntro";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "Welcome to Nova AI");
  const title = "NOVA AI".split("").map((c, i) => `<span style="animation-delay:${0.6 + i * 0.12}s">${c === " " ? "&nbsp;" : c}</span>`).join("");
  el.innerHTML = `<div class="ni-nebula"></div><canvas></canvas>
    <div class="ni-core"><img class="ni-logo" src="icons/logo.png" alt="" width="120" height="120">
      <h1>${title}</h1><p>Your AI from the stars</p>
      <button class="ni-enter" type="button">✨ Enter Nova</button></div>
    <div class="ni-bar"><button class="ni-small ni-mute" type="button"></button><button class="ni-small ni-skip" type="button">Skip ›</button></div>`;
  const mount = () => document.body.appendChild(el);
  document.body ? mount() : document.addEventListener("DOMContentLoaded", mount);

  // ---- starfield (speeds up into warp when entering) ----
  const cv = el.querySelector("canvas"), cx = cv.getContext("2d");
  let W, H, speed = reduce ? 0 : 0.6, target = speed, raf;
  const stars = Array.from({ length: 420 }, () => ({ x: (Math.random() - 0.5) * 2, y: (Math.random() - 0.5) * 2, z: Math.random() }));
  const size = () => { const d = Math.min(devicePixelRatio || 1, 2); W = cv.width = innerWidth * d; H = cv.height = innerHeight * d; };
  size(); addEventListener("resize", size);
  function frame() {
    speed += (target - speed) * 0.05;
    // fade old trails to transparent so the nebula behind stays visible
    cx.globalCompositeOperation = "destination-out";
    cx.fillStyle = `rgba(0,0,0,${speed > 4 ? 0.25 : 0.55})`;
    cx.fillRect(0, 0, W, H);
    cx.globalCompositeOperation = "source-over";
    for (const s of stars) {
      const pz = s.z;
      s.z -= 0.004 * speed;
      if (s.z <= 0.01) { s.x = (Math.random() - 0.5) * 2; s.y = (Math.random() - 0.5) * 2; s.z = 1; continue; }
      const k = 0.5 / s.z, k0 = 0.5 / pz;
      const x = W / 2 + s.x * k * W / 2, y = H / 2 + s.y * k * H / 2;
      const x0 = W / 2 + s.x * k0 * W / 2, y0 = H / 2 + s.y * k0 * H / 2;
      const b = Math.min(1, (1 - s.z) * 1.4);
      cx.strokeStyle = `rgba(${200 + 55 * b | 0},${210 + 45 * b | 0},255,${b})`;
      cx.lineWidth = Math.max(1, (1 - s.z) * 3 * (W / 1000));
      cx.beginPath(); cx.moveTo(x0, y0); cx.lineTo(x, y); cx.stroke();
    }
    raf = requestAnimationFrame(frame);
  }
  frame();

  // ---- sound: ElevenLabs file if present, else a synthesised "ooooh" choir ----
  let ctx;
  function synthChoir() {
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    const t = ctx.currentTime, out = ctx.createGain();
    out.gain.setValueAtTime(0.0001, t);
    out.gain.exponentialRampToValueAtTime(0.5, t + 2.2);   // the long swell: "ooooooh"
    out.gain.setValueAtTime(0.5, t + 3.4);
    out.gain.exponentialRampToValueAtTime(0.0001, t + 6.5);
    // simple reverb: decaying noise impulse
    const rev = ctx.createConvolver(), len = ctx.sampleRate * 3, ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3); }
    rev.buffer = ir;
    const wet = ctx.createGain(); wet.gain.value = 0.6;
    out.connect(ctx.destination); out.connect(rev); rev.connect(wet); wet.connect(ctx.destination);
    // choir voices on an A-major chord, each through "oo" vowel formants with a little vibrato
    [110, 164.8, 220, 277.2, 329.6, 440].forEach((f, i) => {
      for (const det of [-6, 6]) {
        const o = ctx.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.value = det + i;
        const vib = ctx.createOscillator(), vg = ctx.createGain(); vib.frequency.value = 4.5 + Math.random(); vg.gain.value = f * 0.006;
        vib.connect(vg); vg.connect(o.frequency);
        const g = ctx.createGain(); g.gain.value = 0.05 / (1 + i * 0.3);
        for (const [fr, q, gain] of [[320, 6, 1], [800, 8, 0.35]]) {
          const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = fr; bp.Q.value = q;
          const bg = ctx.createGain(); bg.gain.value = gain;
          o.connect(bp); bp.connect(bg); bg.connect(g);
        }
        g.connect(out);
        o.start(t); vib.start(t); o.stop(t + 7); vib.stop(t + 7);
      }
    });
    // warp whoosh: filtered noise sweeping upward
    const nb = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate), nd = nb.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    const n = ctx.createBufferSource(); n.buffer = nb;
    const nf = ctx.createBiquadFilter(); nf.type = "bandpass"; nf.Q.value = 1.2;
    nf.frequency.setValueAtTime(200, t + 1); nf.frequency.exponentialRampToValueAtTime(5000, t + 4.2);
    const ng = ctx.createGain(); ng.gain.setValueAtTime(0.0001, t + 1); ng.gain.exponentialRampToValueAtTime(0.25, t + 3.8); ng.gain.exponentialRampToValueAtTime(0.0001, t + 4.8);
    n.connect(nf); nf.connect(ng); ng.connect(out); n.start(t + 1);
    // sparkle at the end
    [1760, 2637, 3520].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain(); o.type = "sine"; o.frequency.value = f;
      const s = t + 3.9 + i * 0.12;
      g.gain.setValueAtTime(0.0001, s); g.gain.exponentialRampToValueAtTime(0.08, s + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, s + 1.2);
      o.connect(g); g.connect(rev); g.connect(ctx.destination); o.start(s); o.stop(s + 1.3);
    });
  }
  function playSound() {
    if (muted) return;
    const a = new Audio("audio/nova-intro.mp3");
    a.volume = 0.8;
    a.play().catch(() => { try { synthChoir(); } catch { /* no audio support */ } });
  }

  // ---- controls ----
  const muteBtn = el.querySelector(".ni-mute");
  const showMute = () => { muteBtn.textContent = muted ? "🔇 Sound off" : "🔊 Sound on"; muteBtn.setAttribute("aria-pressed", String(muted)); };
  showMute();
  muteBtn.addEventListener("click", () => { muted = !muted; store(localStorage, KEY_MUTE, muted ? "1" : "0"); showMute(); });
  let leaving = false;
  function close(fast) {
    if (leaving) return;
    leaving = true;
    store(sessionStorage, KEY_SEEN, "1");
    const end = () => { cancelAnimationFrame(raf); removeEventListener("resize", size); el.remove(); style.remove(); };
    if (fast || reduce) { el.style.opacity = "0"; return setTimeout(end, reduce ? 300 : 500); }
    target = 14; // warp speed
    el.classList.add("ni-warp");
    setTimeout(() => { el.style.opacity = "0"; }, 2200);
    setTimeout(end, 3300);
  }
  el.querySelector(".ni-enter").addEventListener("click", () => { playSound(); close(false); });
  el.querySelector(".ni-skip").addEventListener("click", () => close(true));
  addEventListener("keydown", function onKey(e) {
    if (!document.getElementById("novaIntro")) return removeEventListener("keydown", onKey);
    if (e.key === "Escape") close(true);
  });
  setTimeout(() => el.querySelector(".ni-enter")?.focus(), 2100);
})();
