"use strict";

/* Advanced mode: physical examination tools.
 *
 *   Exam.mount(el, onExamine)          builds the tool bar; onExamine(part) must resolve to the server's
 *                                      {part, name, finding, summary} (findings come from the case file)
 *   Exam.show(result)                  plays the matching visual + sound
 *   Exam.stop()
 *
 * Everything is synthesised in the browser: heart sounds and breath sounds with WebAudio, the ECG and
 * phonocardiogram on a canvas, so there are no audio files and no extra cost.
 */
(function () {
  const ICONS = {
    heart: `<svg viewBox="0 0 24 24"><path d="M5 3v6a5 5 0 0 0 10 0V3"/><path d="M10 14v2a5 5 0 0 0 10 0v-3"/><circle cx="20" cy="11" r="2"/><path d="M4 3h2M14 3h2"/></svg>`,
    lungs: `<svg viewBox="0 0 24 24"><path d="M12 3v8"/><path d="M12 11c-1 1-2 1.5-3 1.5"/><path d="M12 11c1 1 2 1.5 3 1.5"/><path d="M8 7C5 7 3 12 3 17c0 2 1 3 3 3 3 0 3-3 3-6V8"/><path d="M16 7c3 0 5 5 5 10 0 2-1 3-3 3-3 0-3-3-3-6V8"/></svg>`,
    vitals: `<svg viewBox="0 0 24 24"><circle cx="12" cy="13" r="8"/><path d="M12 13l4-3"/><path d="M12 5V3M8 3h8"/></svg>`,
    abdomen: `<svg viewBox="0 0 24 24"><path d="M7 11V5a1.5 1.5 0 0 1 3 0v5"/><path d="M10 10V4a1.5 1.5 0 0 1 3 0v6"/><path d="M13 10V5a1.5 1.5 0 0 1 3 0v6"/><path d="M16 11V8a1.5 1.5 0 0 1 3 0v6a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-3l-2.5-4a1.5 1.5 0 0 1 2.5-1.6L7 14"/></svg>`,
    ecg: `<svg viewBox="0 0 24 24"><path d="M2 13h4l2-5 3 10 3-12 2 7h6"/></svg>`,
  };
  const LABELS = { heart: "Heart", lungs: "Lungs", vitals: "Vitals", abdomen: "Abdomen", ecg: "ECG" };

  let root, canvas, ctx, actx, raf = 0, stopAudio = () => {}, onExamine, busy = false;

  function mount(el, examine) {
    onExamine = examine;
    root = el;
    el.innerHTML = `
      <div class="exam-tools">${Object.keys(ICONS).map((k) => `
        <button type="button" class="exam-btn" data-part="${k}" title="${LABELS[k]}">${ICONS[k]}<span>${LABELS[k]}</span></button>`).join("")}
      </div>
      <div class="exam-stage" hidden>
        <div class="exam-head"><b class="exam-title"></b><button type="button" class="exam-stop" title="Stop">■</button></div>
        <div class="exam-visual"></div>
        <canvas class="exam-canvas" width="560" height="150"></canvas>
        <p class="exam-finding"></p>
      </div>`;
    canvas = el.querySelector(".exam-canvas");
    ctx = canvas.getContext("2d");
    el.querySelectorAll(".exam-btn").forEach((b) => b.addEventListener("click", async () => {
      if (busy) return;
      busy = true;
      el.querySelectorAll(".exam-btn").forEach((x) => x.classList.toggle("active", x === b));
      b.classList.add("loading");
      try { show(await onExamine(b.dataset.part)); } finally { busy = false; b.classList.remove("loading"); }
    }));
    el.querySelector(".exam-stop").addEventListener("click", stop);
  }

  function stop() {
    cancelAnimationFrame(raf);
    stopAudio();
    stopAudio = () => {};
  }

  function audio() {
    actx = actx || new AudioContext();
    actx.resume();
    return actx;
  }

  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#0f8b8d";

  // ---------------------------------------------------------------- sounds
  function thump(ac, out, t, freq, dur, gain) {
    const o = ac.createOscillator(), g = ac.createGain();
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(freq * 0.6, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out);
    o.start(t); o.stop(t + dur + 0.02);
  }

  function noise(ac, seconds) {
    const buf = ac.createBuffer(1, ac.sampleRate * seconds, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = ac.createBufferSource();
    src.buffer = buf;
    return src;
  }

  function heartSound(hr, kind) {
    const ac = audio(), out = ac.createGain();
    out.gain.value = kind === "quiet" ? 0.35 : 0.9;
    const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 180;
    out.connect(lp).connect(ac.destination);
    let t = ac.currentTime + 0.1;
    const end = t + 8, beats = [];
    while (t < end) {
      const rr = 60 / hr * (kind === "irregular" ? 0.6 + Math.random() * 0.8 : 1);
      thump(ac, out, t, 55, 0.11, 0.9);           // S1 "lub"
      thump(ac, out, t + 0.3 * Math.min(1, rr), 75, 0.08, 0.6);  // S2 "dub"
      if (kind === "murmur") {  // systolic whoosh between S1 and S2
        const n = noise(ac, 0.25), bp = ac.createBiquadFilter(), g = ac.createGain();
        bp.type = "bandpass"; bp.frequency.value = 260; bp.Q.value = 0.8;
        g.gain.setValueAtTime(0.0001, t + 0.06); g.gain.linearRampToValueAtTime(0.35, t + 0.15); g.gain.linearRampToValueAtTime(0.0001, t + 0.28);
        n.connect(bp).connect(g).connect(ac.destination); n.start(t + 0.06); n.stop(t + 0.3);
      }
      beats.push(t);
      t += rr;
    }
    return { stop: () => out.disconnect(), beats, t0: ac.currentTime };
  }

  function lungSound(rr, kind) {
    const ac = audio(), period = 60 / rr, dur = 10;
    const n = noise(ac, dur), bp = ac.createBiquadFilter(), g = ac.createGain();
    bp.type = "bandpass"; bp.frequency.value = 500; bp.Q.value = 0.6;
    const t0 = ac.currentTime + 0.05, peak = kind === "reduced" ? 0.07 : 0.22;
    g.gain.setValueAtTime(0.0001, t0);
    for (let t = t0; t < t0 + dur; t += period) {  // in: 40% of the cycle, out: 60%
      g.gain.linearRampToValueAtTime(peak, t + period * 0.35);
      g.gain.linearRampToValueAtTime(peak * 0.35, t + period * 0.45);
      g.gain.linearRampToValueAtTime(0.0001, t + period * 0.95);
      if (kind === "crackles") for (let i = 0; i < 6; i++) thump(ac, ac.destination, t + period * (0.15 + Math.random() * 0.25), 900 + Math.random() * 600, 0.015, 0.25);
      if (kind === "wheeze") {
        const o = ac.createOscillator(), wg = ac.createGain();
        o.frequency.value = 420 + Math.random() * 80;
        wg.gain.setValueAtTime(0.0001, t + period * 0.45); wg.gain.linearRampToValueAtTime(0.05, t + period * 0.55); wg.gain.linearRampToValueAtTime(0.0001, t + period * 0.95);
        o.connect(wg).connect(ac.destination); o.start(t + period * 0.45); o.stop(t + period);
      }
    }
    n.connect(bp).connect(g).connect(ac.destination);
    n.start(t0); n.stop(t0 + dur);
    return { stop: () => { try { n.stop(); } catch (_) {} g.disconnect(); }, t0, period };
  }

  // ---------------------------------------------------------------- canvas traces
  const gauss = (x, mu, sd, a) => a * Math.exp(-((x - mu) ** 2) / (2 * sd * sd));

  function ecgAt(phase, pattern, jitter) {
    // one beat, phase 0..1: P, QRS, T as gaussians; ST segment shifted for ischaemia patterns
    let v = pattern === "afib" ? 0.04 * Math.sin(phase * 60 + jitter) : gauss(phase, 0.16, 0.025, 0.12);
    v += gauss(phase, 0.36, 0.008, -0.12) + gauss(phase, 0.40, 0.012, 1.0) + gauss(phase, 0.43, 0.01, -0.28);
    const st = pattern === "st_depression" ? -0.14 : pattern === "st_elevation" ? 0.22 : 0;
    if (st && phase > 0.44 && phase < 0.62) v += st * Math.sin(((phase - 0.44) / 0.18) * Math.PI) ** 0.5;
    v += gauss(phase, 0.66, 0.045, pattern === "st_depression" ? 0.12 : 0.3);
    return v;
  }

  function grid() {
    const { width: w, height: h } = canvas;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = "rgba(196,49,60,.12)";
    ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 20) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    for (let y = 0; y < h; y += 20) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  }

  function sweep(sampleAt, color, seconds = 4) {
    // a monitor-style sweep: the trace is redrawn left to right, newest point at the cursor
    const w = canvas.width, h = canvas.height, start = performance.now();
    const ys = new Array(w).fill(null);
    let lastT = 0;
    const loop = (now) => {
      const t = (now - start) / 1000;
      // fill every pixel the cursor passed since the last frame, so the trace is continuous
      for (let tt = lastT; tt <= t; tt += seconds / w) ys[Math.floor(((tt % seconds) / seconds) * w)] = sampleAt(tt);
      lastT = t;
      const x = Math.floor(((t % seconds) / seconds) * w);
      for (let i = 1; i < 10; i++) ys[(x + i) % w] = null;  // gap in front of the cursor
      grid();
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath();
      let pen = false;
      for (let i = 0; i < w; i++) {
        if (ys[i] == null) { pen = false; continue; }
        const y = h / 2 - ys[i] * h * 0.38;
        if (pen) ctx.lineTo(i, y); else { ctx.moveTo(i, y); pen = true; }
      }
      ctx.stroke();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
  }

  // ---------------------------------------------------------------- views
  function frame(title, finding, visual = "", showCanvas = true) {
    const stage = root.querySelector(".exam-stage");
    stage.hidden = false;
    root.querySelector(".exam-title").textContent = title;
    root.querySelector(".exam-finding").textContent = finding;
    root.querySelector(".exam-visual").innerHTML = visual;
    canvas.hidden = !showCanvas;
  }

  function showHeart(f, hr) {
    frame("Heart · stethoscope", f.finding, `<div class="beat-heart" style="--beat:${60 / hr}s">♥</div><span class="muted">${Math.round(hr)} bpm · put headphones on</span>`);
    const s = heartSound(hr, f.sound);
    stopAudio = s.stop;
    const ac = audio();
    sweep((t) => {  // phonocardiogram: spikes at S1 and S2
      const now = ac.currentTime;
      let v = (Math.random() - 0.5) * 0.04;
      for (const b of s.beats) {
        const d = now - b;
        if (d > -0.02 && d < 0.12) v += Math.sin(d * 300) * Math.exp(-d * 30) * 0.9;
        if (d > 0.28 && d < 0.4) v += Math.sin((d - 0.3) * 380) * Math.exp(-(d - 0.3) * 35) * 0.6;
        if (f.sound === "murmur" && d > 0.07 && d < 0.27) v += (Math.random() - 0.5) * 0.35;
      }
      return v * (f.sound === "quiet" ? 0.4 : 1);
    }, css("--accent"), 3);
  }

  function showLungs(f, rr) {
    frame("Lungs · stethoscope", f.finding, `<div class="breath" style="--breath:${60 / rr}s"></div><span class="muted">${Math.round(rr)} breaths/min · "breathe in deeply…"</span>`);
    const s = lungSound(rr, f.sound);
    stopAudio = s.stop;
    sweep((t) => {
      const ph = (t % s.period) / s.period;
      const flow = ph < 0.4 ? Math.sin((ph / 0.4) * Math.PI) : -0.6 * Math.sin(((ph - 0.4) / 0.6) * Math.PI);
      let v = flow * (f.sound === "reduced" ? 0.35 : 0.8);
      if (f.sound === "crackles" && ph < 0.4 && Math.random() < 0.04) v += (Math.random() - 0.5) * 0.9;
      if (f.sound === "wheeze" && ph > 0.4) v += Math.sin(t * 90) * 0.12;
      return v;
    }, css("--teal"), 8);
  }

  function showEcg(f, hr) {
    frame("12-lead ECG · lead II", f.finding, "", true);
    let beatStart = 0, rr = 60 / hr, jitter = 0;
    sweep((t) => {
      while (t - beatStart > rr) {
        beatStart += rr;
        rr = 60 / hr * (f.pattern === "afib" ? 0.55 + Math.random() * 0.9 : 1);
        jitter = Math.random() * 10;
      }
      return ecgAt((t - beatStart) / rr, f.pattern, jitter) + (Math.random() - 0.5) * 0.015;
    }, "#c4313c", 4);
  }

  function showVitals(v) {
    const tiles = [["HR", v.hr, "bpm", v.hr > 100 || v.hr < 50], ["BP", v.bp, "mmHg", +String(v.bp).split("/")[0] > 140 || +String(v.bp).split("/")[0] < 100],
      ["SpO₂", v.spo2, "%", v.spo2 < 94], ["RR", v.rr, "/min", v.rr > 20 || v.rr < 10], ["Temp", v.temp, "°C", v.temp >= 38 || v.temp < 35.5]];
    frame("Vital signs", "Cuff inflating… reading the monitor.", `<div class="monitor">${tiles.map(([k, val, unit, abn]) =>
      `<div class="vital ${abn ? "abn" : ""}"><span>${k}</span><b data-final="${val}">–</b><small>${unit}</small></div>`).join("")}</div>`, false);
    root.querySelectorAll(".vital b").forEach((b, i) => setTimeout(() => { b.textContent = b.dataset.final; b.parentElement.classList.add("in"); }, 500 + i * 350));
    setTimeout(() => { root.querySelector(".exam-finding").textContent = `HR ${v.hr} · BP ${v.bp} · SpO₂ ${v.spo2}% · RR ${v.rr} · ${v.temp} °C`; }, 2400);
  }

  function showAbdomen(f) {
    frame("Abdomen · palpation", f.finding, `<div class="palp ${f.tender ? "tender" : ""}">
      <svg viewBox="0 0 120 120"><path d="M30 10 Q20 60 30 110 L90 110 Q100 60 90 10 Z" class="torso"/>
      <circle cx="60" cy="42" r="14" class="spot"/><text x="60" y="80" text-anchor="middle">${f.tender ? "tender" : "soft"}</text></svg></div>`, false);
  }

  function show(r) {
    stop();
    if (!r) return;
    if (r.part === "heart") showHeart(r.finding, r.hr || 76);
    else if (r.part === "lungs") showLungs(r.finding, r.rr || 15);
    else if (r.part === "ecg") showEcg(r.finding, r.hr || 76);
    else if (r.part === "vitals") showVitals(r.finding);
    else if (r.part === "abdomen") showAbdomen(r.finding);
  }

  window.Exam = { mount, show, stop };
})();
