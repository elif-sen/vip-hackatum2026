"use strict";

/* Procedural patient avatar: an SVG face built from the case's `avatar` block.
 *
 *   const av = Avatar.mount(el, { avatar, patient });
 *   av.setEmotion("worried")   // from the Director's patient_emotion
 *   av.setTrust(3.5)           // brows relax as trust grows
 *   av.setLevel(0.4)           // mouth opening from the live audio level (voice mode)
 *   av.speak("text…")          // simulated talking for text mode
 *   av.destroy()
 *
 * No external service: it runs in the browser, costs nothing and never adds latency.
 */
(function () {
  const SKIN = { light: "#f6d7c3", fair: "#efc3a4", medium: "#d9a27c", olive: "#c08a5b", brown: "#8d5a3b", dark: "#5c3a24" };
  const HAIR = { black: "#1f1a17", dark_brown: "#3b2a20", brown: "#6b4a2f", blonde: "#d8b36a", red: "#a4482a", grey: "#9b9b9b", white: "#e4e4e4" };
  const SHIRTS = ["#2f5d8a", "#7a4b8c", "#3d7a5a", "#8a5a2f", "#5a6578", "#9c3d45", "#2f7a7a"];

  // curve: smile (+) / frown (-); inner/outer: brow offsets in px (negative = raised); eye: eyelid opening
  const EMOTIONS = {
    neutral: { curve: 0.1, inner: 0, outer: 0, eye: 1, blush: 0, sweat: 0 },
    worried: { curve: -0.4, inner: -4, outer: 1, eye: 1.05, blush: 0, sweat: 0.6 },
    scared: { curve: -0.6, inner: -6, outer: -2, eye: 1.25, blush: 0, sweat: 1 },
    embarrassed: { curve: 0.2, inner: -2, outer: 0, eye: 0.82, blush: 1, sweat: 0 },
    amused: { curve: 0.9, inner: 0, outer: -2, eye: 0.8, blush: 0.2, sweat: 0 },
    irritated: { curve: -0.5, inner: 5, outer: -2, eye: 0.75, blush: 0.3, sweat: 0 },
    relieved: { curve: 0.6, inner: -1, outer: -1, eye: 0.95, blush: 0, sweat: 0 },
    sad: { curve: -0.7, inner: -5, outer: 2, eye: 0.85, blush: 0, sweat: 0 },
  };

  function hash(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); }

  function defaults(patient = {}) {
    const female = patient.sex === "female", age = patient.age || 50;
    return {
      skin: "fair",
      hair_style: female ? "bob" : age > 55 ? "receding" : "short",
      hair_color: age > 60 ? "grey" : "brown",
      facial_hair: "none",
      glasses: age > 60,
    };
  }

  function hairBack(style, color) {
    if (style === "long") return `<path fill="${color}" d="M44,90 Q40,40 100,30 Q160,40 156,90 L162,190 Q100,200 38,190 Z"/>`;
    if (style === "bob") return `<path fill="${color}" d="M44,90 Q40,38 100,30 Q160,38 156,90 L158,148 Q140,158 128,150 L72,150 Q60,158 42,148 Z"/>`;
    if (style === "bun") return `<circle cx="100" cy="26" r="17" fill="${color}"/>`;
    return "";
  }

  function hairFront(style, color) {
    switch (style) {
      case "bald": return `<path d="M76,46 Q92,38 108,42" stroke="#fff" stroke-opacity=".25" stroke-width="5" fill="none" stroke-linecap="round"/>`;
      case "receding": return `<path fill="${color}" d="M48,96 Q44,64 58,52 Q60,70 56,96 Z"/><path fill="${color}" d="M152,96 Q156,64 142,52 Q140,70 144,96 Z"/>
        <path fill="${color}" opacity=".55" d="M62,50 Q100,30 138,50 Q120,42 100,42 Q80,42 62,50 Z"/>`;
      case "side_part": return `<path fill="${color}" d="M48,92 Q44,36 100,32 Q156,36 152,92 Q148,64 132,56 Q100,62 70,48 Q56,58 48,92 Z"/>`;
      case "curly": return [[56, 70], [62, 52], [78, 40], [96, 35], [114, 37], [131, 44], [143, 58], [147, 76], [52, 86], [149, 90]]
        .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="13" fill="${color}"/>`).join("");
      case "bob": case "long": return `<path fill="${color}" d="M46,96 Q42,34 100,32 Q158,34 154,96 Q150,66 128,58 Q104,70 80,56 Q52,66 46,96 Z"/>`;
      case "bun": return `<path fill="${color}" d="M48,92 Q44,38 100,36 Q156,38 152,92 Q146,58 100,54 Q54,58 48,92 Z"/>`;
      default: return `<path fill="${color}" d="M48,90 Q46,38 100,33 Q154,38 152,90 Q148,60 100,57 Q52,60 48,90 Z"/>`;
    }
  }

  function facialHair(kind, color) {
    const moustache = `<path fill="${color}" d="M82,123 Q100,113 118,123 Q110,128 100,124 Q90,128 82,123 Z"/>`;
    const jaw = "M52,106 Q56,152 100,162 Q144,152 148,106 Q144,140 118,146 Q100,150 82,146 Q56,140 52,106 Z";
    if (kind === "moustache") return moustache;
    if (kind === "beard") return `<path fill="${color}" d="${jaw}"/>${moustache}`;
    if (kind === "stubble") return `<path fill="${color}" opacity=".28" d="${jaw}"/><path fill="${color}" opacity=".28" d="M80,122 Q100,114 120,122 L118,128 Q100,124 82,128 Z"/>`;
    return "";
  }

  function mount(el, { avatar, patient = {} } = {}) {
    const a = { ...defaults(patient), ...(avatar || {}) };
    const skin = SKIN[a.skin] || SKIN.fair, hair = HAIR[a.hair_color] || HAIR.brown;
    const shirt = SHIRTS[hash(patient.name) % SHIRTS.length];
    const wrinkles = Math.max(0, Math.min(1, ((patient.age || 40) - 45) / 35));
    const clip = "avclip" + Math.random().toString(36).slice(2, 8);

    el.innerHTML = `
<svg class="avatar-svg" viewBox="0 0 200 220" role="img" aria-label="${patient.name || "Patient"}">
  <defs><clipPath id="${clip}"><circle cx="100" cy="112" r="100"/></clipPath></defs>
  <g clip-path="url(#${clip})">
  <circle cx="100" cy="112" r="100" class="av-bg"/>
  <g class="av-body">
    <path fill="${shirt}" d="M22,220 Q26,176 70,168 L130,168 Q174,176 178,220 Z"/>
    <path fill="${skin}" d="M84,140 L116,140 L118,172 Q100,184 82,172 Z"/>
    <path fill="#000" opacity=".08" d="M84,150 Q100,160 116,150 L116,160 Q100,168 84,160 Z"/>
  </g>
  <g class="av-head">
    ${hairBack(a.hair_style, hair)}
    <ellipse cx="49" cy="100" rx="8" ry="12" fill="${skin}"/><ellipse cx="151" cy="100" rx="8" ry="12" fill="${skin}"/>
    <ellipse cx="100" cy="95" rx="52" ry="62" fill="${skin}"/>
    <g opacity="${wrinkles}" stroke="#000" stroke-opacity=".18" stroke-width="1.2" fill="none" stroke-linecap="round">
      <path d="M78,58 Q100,54 122,58"/><path d="M82,65 Q100,62 118,65"/>
      <path d="M62,96 l-5,3"/><path d="M138,96 l5,3"/><path d="M80,124 Q76,132 80,140"/><path d="M120,124 Q124,132 120,140"/>
    </g>
    ${hairFront(a.hair_style, hair)}
    <g class="av-blush" opacity="0"><ellipse cx="72" cy="114" rx="10" ry="6" fill="#e0646e" opacity=".35"/><ellipse cx="128" cy="114" rx="10" ry="6" fill="#e0646e" opacity=".35"/></g>
    <g class="av-eyes">
      <g class="av-eye" transform-origin="80 93"><ellipse cx="80" cy="93" rx="9" ry="6" fill="#fff"/><circle class="av-pupil" cx="80" cy="93" r="4.2" fill="#2a2420"/></g>
      <g class="av-eye" transform-origin="120 93"><ellipse cx="120" cy="93" rx="9" ry="6" fill="#fff"/><circle class="av-pupil" cx="120" cy="93" r="4.2" fill="#2a2420"/></g>
    </g>
    <path class="av-brow-l" stroke="${a.hair_style === "bald" ? "#5a4a3a" : hair}" stroke-width="4.5" stroke-linecap="round" fill="none"/>
    <path class="av-brow-r" stroke="${a.hair_style === "bald" ? "#5a4a3a" : hair}" stroke-width="4.5" stroke-linecap="round" fill="none"/>
    <path d="M100,98 Q96,112 92,116 Q100,120 108,116" stroke="#000" stroke-opacity=".25" stroke-width="2" fill="none" stroke-linecap="round"/>
    ${facialHair(a.facial_hair, hair)}
    <path class="av-mouth" fill="#7a2e2e" stroke="#b5615e" stroke-width="2" stroke-linejoin="round"/>
    ${a.glasses ? `<g stroke="#2a2a2a" stroke-width="2.4" fill="#cfe3ff" fill-opacity=".12">
      <rect x="66" y="83" width="28" height="20" rx="7"/><rect x="106" y="83" width="28" height="20" rx="7"/>
      <path d="M94,92 Q100,88 106,92" fill="none"/><path d="M66,90 L52,88" fill="none"/><path d="M134,90 L148,88" fill="none"/></g>` : ""}
    <path class="av-sweat" opacity="0" fill="#8fd0ff" stroke="#5aa9d6" d="M150,62 Q156,74 150,78 Q144,74 150,62 Z"/>
  </g>
  </g>
</svg>`;

    const q = (s) => el.querySelector(s);
    const parts = {
      head: q(".av-head"), eyes: el.querySelectorAll(".av-eye"), pupils: el.querySelectorAll(".av-pupil"),
      browL: q(".av-brow-l"), browR: q(".av-brow-r"), mouth: q(".av-mouth"), blush: q(".av-blush"), sweat: q(".av-sweat"),
    };

    const cur = { ...EMOTIONS.neutral, open: 0, furrow: 0 };
    const target = { ...EMOTIONS.neutral, open: 0, furrow: 0 };
    let raf = 0, blinkUntil = 0, nextBlink = performance.now() + 2500, speakUntil = 0, level = 0, emotionTimer = 0;

    function draw(now) {
      for (const k of Object.keys(target)) cur[k] += (target[k] - cur[k]) * 0.12;
      const talking = now < speakUntil ? 0.25 + 0.55 * Math.abs(Math.sin(now / 85) * Math.sin(now / 140)) : 0;
      const open = Math.max(level, talking, cur.open);

      if (now > nextBlink) { blinkUntil = now + 130; nextBlink = now + 2500 + Math.random() * 3500; }
      const lid = now < blinkUntil ? 0.08 : cur.eye;
      parts.eyes.forEach((e) => e.setAttribute("transform", `scale(1 ${lid.toFixed(3)})`));
      const look = Math.sin(now / 1900) * 1.2;
      parts.pupils.forEach((p, i) => p.setAttribute("cx", (i ? 120 : 80) + look));

      const inner = 75 + cur.inner + cur.furrow, outer = 73 + cur.outer;
      parts.browL.setAttribute("d", `M68,${outer.toFixed(1)} Q80,${(Math.min(inner, outer) - 3).toFixed(1)} 93,${inner.toFixed(1)}`);
      parts.browR.setAttribute("d", `M107,${inner.toFixed(1)} Q120,${(Math.min(inner, outer) - 3).toFixed(1)} 132,${outer.toFixed(1)}`);

      const y = 134, corner = y - cur.curve * 5, top = y + cur.curve * 2 - open * 2, bottom = y + cur.curve * 3 + open * 15 + 2;
      parts.mouth.setAttribute("d", `M86,${corner.toFixed(1)} Q100,${top.toFixed(1)} 114,${corner.toFixed(1)} Q100,${bottom.toFixed(1)} 86,${corner.toFixed(1)} Z`);
      parts.blush.setAttribute("opacity", cur.blush.toFixed(2));
      parts.sweat.setAttribute("opacity", (cur.sweat * (0.6 + 0.4 * Math.sin(now / 400))).toFixed(2));
      parts.head.setAttribute("transform", `rotate(${(Math.sin(now / 1700) * 1.5 + open * 1.2).toFixed(2)} 100 150)`);
      raf = requestAnimationFrame(draw);
    }
    raf = requestAnimationFrame(draw);

    return {
      setEmotion(name) {
        Object.assign(target, EMOTIONS[name] || EMOTIONS.neutral);
        el.dataset.emotion = name in EMOTIONS ? name : "neutral";
        clearTimeout(emotionTimer);  // drift back to calm after a while
        emotionTimer = setTimeout(() => { Object.assign(target, EMOTIONS.neutral); el.dataset.emotion = "neutral"; }, 9000);
      },
      setTrust(t) { target.furrow = (2.5 - Math.max(0, Math.min(5, t))) * 1.4; },
      setLevel(x) { level = Math.max(0, Math.min(1, x)); },
      speak(text) { speakUntil = performance.now() + Math.min(12000, 300 + String(text).split(/\s+/).length * 260); },
      stopSpeaking() { speakUntil = 0; level = 0; },
      destroy() { cancelAnimationFrame(raf); clearTimeout(emotionTimer); el.innerHTML = ""; },
    };
  }

  window.Avatar = { mount, EMOTIONS: Object.keys(EMOTIONS), SKIN, HAIR };
})();
