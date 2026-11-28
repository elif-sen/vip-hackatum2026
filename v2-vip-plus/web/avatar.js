"use strict";

/* Procedural patient avatar: an SVG portrait built from the case's `avatar` block.
 *
 *   const av = Avatar.mount(el, { avatar, patient });
 *   av.setEmotion("worried")   // from the Director's patient_emotion
 *   av.setTrust(3.5)           // brows relax as trust grows
 *   av.setLevel(0.4)           // mouth opening from the live audio level (voice modes)
 *   av.speak("text…")          // simulated talking for text mode
 *   av.destroy()
 *
 * Runs in the browser: no external service, no cost, no latency.
 */
(function () {
  const SKIN = { light: "#f7dccb", fair: "#efc6a8", medium: "#d8a37f", olive: "#bf8b5e", brown: "#8e5b3c", dark: "#5e3b26" };
  const HAIR = { black: "#221c19", dark_brown: "#3e2b20", brown: "#6e4a2e", blonde: "#d6b06a", red: "#a84a2a", grey: "#a3a3a3", white: "#e8e8e8" };
  const IRIS = ["#5b3a22", "#3b6a8c", "#4f6b3a", "#6b4a2b", "#2f2a26"];
  const SHIRTS = [["#2f5d8a", "#244a6f"], ["#6c4b8c", "#553a70"], ["#3d7a5a", "#2f6047"], ["#8a5a2f", "#6f4824"],
                  ["#56627a", "#434d61"], ["#9c3d45", "#7d3037"], ["#2f7a7a", "#246161"]];

  // curve: smile (+) / frown (-); inner/outer: brow offsets (negative = raised); eye: lid opening
  const EMOTIONS = {
    neutral: { curve: 0.12, inner: 0, outer: 0, eye: 1, blush: 0, sweat: 0, tilt: 0 },
    worried: { curve: -0.45, inner: -5, outer: 1, eye: 1.05, blush: 0, sweat: 0.6, tilt: -1.5 },
    scared: { curve: -0.6, inner: -7, outer: -2, eye: 1.3, blush: 0, sweat: 1, tilt: 0 },
    embarrassed: { curve: 0.25, inner: -2, outer: 0, eye: 0.8, blush: 1, sweat: 0, tilt: 3 },
    amused: { curve: 1, inner: 0, outer: -2, eye: 0.78, blush: 0.25, sweat: 0, tilt: 2 },
    irritated: { curve: -0.5, inner: 6, outer: -2, eye: 0.72, blush: 0.35, sweat: 0, tilt: -1 },
    relieved: { curve: 0.65, inner: -1, outer: -1, eye: 0.92, blush: 0, sweat: 0, tilt: 1 },
    sad: { curve: -0.75, inner: -6, outer: 2, eye: 0.82, blush: 0, sweat: 0, tilt: -3 },
  };

  const hash = (s) => { let h = 7; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); };

  function shade(hex, amt) {  // amt -1..1: darker..lighter
    const n = parseInt(hex.slice(1), 16);
    const f = (c) => Math.max(0, Math.min(255, Math.round(c + (amt < 0 ? c * amt : (255 - c) * amt))));
    return "#" + [n >> 16, (n >> 8) & 255, n & 255].map((c) => f(c).toString(16).padStart(2, "0")).join("");
  }

  function defaults(patient = {}) {
    const female = patient.sex === "female", age = patient.age || 50;
    return { skin: "fair", hair_style: female ? "bob" : age > 55 ? "receding" : "short",
             hair_color: age > 60 ? "grey" : "brown", facial_hair: "none", glasses: age > 60 };
  }

  const SCARVES = ["#7a3b5c", "#2f5d6e", "#8c6a3c", "#4b4f7a", "#9a4a3a", "#3d6b52"];

  function hairBack(style, id) {
    const f = `url(#${id}-hair)`;
    if (style === "headscarf") return `<path fill="url(#${id}-scarf)" d="M38,98 Q34,22 100,18 Q166,22 162,98 L172,204 Q100,222 28,204 Z"/>`;
    if (style === "long") return `<path fill="${f}" d="M42,92 Q36,34 100,26 Q164,34 158,92 L166,196 Q100,210 34,196 Z"/>`;
    if (style === "bob") return `<path fill="${f}" d="M42,92 Q38,32 100,26 Q162,32 158,92 L160,150 Q142,162 126,152 L74,152 Q58,162 40,150 Z"/>`;
    if (style === "bun") return `<circle cx="100" cy="24" r="18" fill="${f}"/>`;
    return "";
  }

  function hairFront(style, id, hair) {
    const f = `url(#${id}-hair)`, hl = shade(hair, 0.25);
    switch (style) {
      case "bald": return `<ellipse cx="88" cy="46" rx="16" ry="6" fill="#fff" opacity=".18" transform="rotate(-12 88 46)"/>`;
      case "receding": return `<path fill="${f}" d="M47,98 Q42,62 58,48 Q62,72 57,98 Z"/><path fill="${f}" d="M153,98 Q158,62 142,48 Q138,72 143,98 Z"/>
        <path fill="${f}" opacity=".5" d="M64,48 Q100,30 136,48 Q118,40 100,40 Q82,40 64,48 Z"/>`;
      case "side_part": return `<path fill="${f}" d="M47,94 Q42,32 100,28 Q158,32 153,94 Q149,62 132,54 Q100,62 68,46 Q54,58 47,94 Z"/>
        <path d="M70,44 Q100,56 130,52" stroke="${hl}" stroke-width="2" fill="none" opacity=".6"/>`;
      case "curly": return [[54, 72], [60, 52], [76, 38], [95, 32], [114, 34], [132, 42], [145, 56], [149, 76], [50, 90], [151, 92], [86, 42], [106, 44], [124, 50]]
        .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="13" fill="${f}"/>`).join("");
      case "bob": case "long": return `<path fill="${f}" d="M45,98 Q40,30 100,28 Q160,30 155,98 Q150,64 126,56 Q102,70 78,54 Q50,64 45,98 Z"/>
        <path fill="${f}" d="M45,96 Q42,128 50,${style === "long" ? 168 : 150} L58,${style === "long" ? 166 : 148} Q50,124 53,98 Z"/>
        <path fill="${f}" d="M155,96 Q158,128 150,${style === "long" ? 168 : 150} L142,${style === "long" ? 166 : 148} Q150,124 147,98 Z"/>
        <path d="M76,40 Q96,34 118,38 M62,52 Q74,46 84,50 M120,44 Q134,46 142,56" stroke="${hl}" stroke-width="2.5" fill="none" opacity=".45" stroke-linecap="round"/>`;
      case "headscarf": return `<path fill="url(#${id}-scarf)" d="M44,104 Q40,30 100,27 Q160,30 156,104 Q152,58 100,52 Q48,58 44,104 Z"/>
        <path fill="url(#${id}-scarf)" d="M44,100 Q42,146 70,164 L86,172 Q58,170 40,140 Z"/><path fill="url(#${id}-scarf)" d="M156,100 Q158,146 130,164 L114,172 Q142,170 160,140 Z"/>
        <path d="M60,46 Q100,34 140,46 M52,70 Q60,58 72,54" stroke="#fff" stroke-opacity=".18" stroke-width="2" fill="none" stroke-linecap="round"/>`;
      case "bun": return `<path fill="${f}" d="M47,94 Q42,34 100,32 Q158,34 153,94 Q146,56 100,52 Q54,56 47,94 Z"/>`;
      default: return `<path fill="${f}" d="M47,92 Q44,34 100,29 Q156,34 153,92 Q148,58 100,55 Q52,58 47,92 Z"/>
        <path d="M74,40 Q100,33 126,40 M60,56 Q70,46 82,44 M118,44 Q132,46 140,56 M96,36 Q104,44 112,40" stroke="${hl}" stroke-width="2.5" fill="none" opacity=".4" stroke-linecap="round"/>`;
    }
  }

  // What the patient wears: picked from age and sex so the waiting room looks varied.
  function clothes(kind, id, shirt, skin) {
    const fill = `url(#${id}-shirt)`, light = shade(shirt, 0.14), dark = shade(shirt, -0.25);
    const torso = `<path fill="${fill}" d="M16,224 Q20,178 66,166 L134,166 Q180,178 184,224 Z"/>`;
    const neck = `<path fill="${shade(skin, -0.1)}" d="M83,138 L117,138 L120,170 Q100,184 80,170 Z"/>
      <path fill="#000" opacity=".1" d="M83,146 Q100,160 117,146 L118,158 Q100,170 82,158 Z"/>`;
    switch (kind) {
      case "tshirt": return neck + torso + `<path d="M80,167 Q100,184 120,167" stroke="${dark}" stroke-width="4" fill="none"/>`;
      case "sweater": return neck + torso + `<path d="M78,166 Q100,188 122,166" stroke="${dark}" stroke-width="8" fill="none"/>
        <path d="M40,200 Q100,206 160,200 M34,214 Q100,220 166,214" stroke="${light}" stroke-width="1.2" fill="none" opacity=".5"/>`;
      case "hoodie": return `<path fill="${dark}" d="M56,174 Q60,146 100,144 Q140,146 144,174 Q100,160 56,174 Z"/>` + neck + torso +
        `<path d="M78,168 Q100,186 122,168" stroke="${dark}" stroke-width="4" fill="none"/><path d="M92,178 L90,204 M108,178 L110,204" stroke="#eee" stroke-width="2" stroke-linecap="round"/>`;
      case "blouse": return neck + torso + `<path fill="${shade(skin, -0.06)}" d="M84,166 L100,194 L116,166 Z"/>
        <path d="M84,166 L100,194 L116,166" stroke="${light}" stroke-width="3" fill="none" stroke-linejoin="round"/>`;
      default: return neck + torso + `<path fill="${light}" d="M78,166 L100,186 L90,196 L70,172 Z"/><path fill="${light}" d="M122,166 L100,186 L110,196 L130,172 Z"/>
        <circle cx="100" cy="200" r="1.6" fill="${dark}"/><circle cx="100" cy="212" r="1.6" fill="${dark}"/>`;
    }
  }

  function facialHair(kind, hair) {
    const moustache = `<path fill="${hair}" d="M81,124 Q100,114 119,124 Q111,130 100,126 Q89,130 81,124 Z"/>`;
    const jaw = "M50,106 Q54,156 100,166 Q146,156 150,106 Q146,144 120,150 Q100,154 80,150 Q54,144 50,106 Z";
    if (kind === "moustache") return moustache;
    if (kind === "beard") return `<path fill="${hair}" d="${jaw}"/>${moustache}`;
    if (kind === "stubble") return `<path fill="${hair}" opacity=".22" d="${jaw}"/><path fill="${hair}" opacity=".25" d="M80,123 Q100,115 120,123 L118,129 Q100,125 82,129 Z"/>`;
    return "";
  }

  function mount(el, { avatar, patient = {} } = {}) {
    const a = { ...defaults(patient), ...(avatar || {}) };
    const id = "av" + Math.random().toString(36).slice(2, 8);
    const skin = SKIN[a.skin] || SKIN.fair, hair = HAIR[a.hair_color] || HAIR.brown;
    const [shirt, shirtDark] = SHIRTS[hash(patient.name) % SHIRTS.length];
    const iris = IRIS[hash(patient.name + "eye") % IRIS.length];
    const age = patient.age || 40, wrinkles = Math.max(0, Math.min(1, (age - 42) / 35));
    const brow = a.hair_style === "bald" || a.hair_color === "white" ? shade(hair, -0.45) : shade(hair, -0.1);
    const female = patient.sex === "female";
    const lip = female ? "#c45a6a" : shade(skin, -0.32);
    const h = hash(patient.name + "clothes");
    const outfit = age < 30 ? ["hoodie", "tshirt", "sweater"][h % 3]
      : female ? ["blouse", "sweater", "collar"][h % 3] : ["collar", "sweater", "tshirt"][h % 3];
    const scarf = SCARVES[hash(patient.name + "scarf") % SCARVES.length];
    const covered = a.hair_style === "headscarf";
    const face = female  // softer, narrower jaw for women
      ? "M100,32 C131,32 151,56 151,92 C151,122 138,146 117,157 Q100,163 83,157 C62,146 49,122 49,92 C49,56 69,32 100,32 Z"
      : "M100,32 C132,32 153,56 153,92 C153,124 140,150 118,160 Q100,167 82,160 C60,150 47,124 47,92 C47,56 68,32 100,32 Z";

    el.innerHTML = `
<svg class="avatar-svg" viewBox="0 0 200 220" role="img" aria-label="${patient.name || "Patient"}">
  <defs>
    <clipPath id="${id}-clip"><circle cx="100" cy="112" r="100"/></clipPath>
    <radialGradient id="${id}-skin" cx="45%" cy="38%" r="70%"><stop offset="0" stop-color="${shade(skin, 0.12)}"/><stop offset=".7" stop-color="${skin}"/><stop offset="1" stop-color="${shade(skin, -0.18)}"/></radialGradient>
    <linearGradient id="${id}-hair" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${shade(hair, 0.15)}"/><stop offset="1" stop-color="${shade(hair, -0.2)}"/></linearGradient>
    <linearGradient id="${id}-scarf" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${shade(scarf, 0.12)}"/><stop offset="1" stop-color="${shade(scarf, -0.18)}"/></linearGradient>
    <linearGradient id="${id}-shirt" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${shirt}"/><stop offset="1" stop-color="${shirtDark}"/></linearGradient>
    <clipPath id="${id}-mouth"><path class="av-mouth-clip"/></clipPath>
  </defs>
  <g clip-path="url(#${id}-clip)">
  <circle cx="100" cy="112" r="100" class="av-bg"/>
  <g class="av-body">${clothes(outfit, id, shirt, skin)}</g>
  <g class="av-head">
    ${hairBack(a.hair_style, id)}
    ${covered ? "" : `<ellipse cx="47" cy="100" rx="9" ry="13" fill="url(#${id}-skin)"/><path d="M45,94 Q50,100 45,106" stroke="${shade(skin, -0.25)}" stroke-width="1.5" fill="none"/>
    <ellipse cx="153" cy="100" rx="9" ry="13" fill="url(#${id}-skin)"/><path d="M155,94 Q150,100 155,106" stroke="${shade(skin, -0.25)}" stroke-width="1.5" fill="none"/>`}
    <path fill="url(#${id}-skin)" d="${face}"/>
    <path fill="#000" opacity=".06" d="M58,128 Q70,154 100,160 Q130,154 142,128 Q130,148 100,152 Q70,148 58,128 Z"/>
    <path d="M56,108 Q59,130 72,143 M144,108 Q141,130 128,143" stroke="${shade(skin, -0.2)}" stroke-width="4" fill="none" opacity=".18" stroke-linecap="round"/>
    <path d="M96,92 Q94,104 92,112" stroke="${shade(skin, -0.15)}" stroke-width="3" fill="none" opacity=".3" stroke-linecap="round"/>
    <g opacity="${wrinkles}" stroke="#000" stroke-opacity=".16" stroke-width="1.1" fill="none" stroke-linecap="round">
      <path d="M78,60 Q100,56 122,60"/><path d="M82,67 Q100,64 118,67"/>
      <path d="M62,98 l-6,3"/><path d="M138,98 l6,3"/><path d="M62,94 l-5,0"/><path d="M138,94 l5,0"/>
      <path d="M80,120 Q75,130 80,140"/><path d="M120,120 Q125,130 120,140"/>
    </g>
    ${hairFront(a.hair_style, id, hair)}
    <g class="av-blush" opacity="0"><ellipse cx="70" cy="116" rx="11" ry="6" fill="#e0646e" opacity=".32"/><ellipse cx="130" cy="116" rx="11" ry="6" fill="#e0646e" opacity=".32"/></g>
    <g class="av-eye" data-x="79">
      <path d="M68,95 Q79,86.5 90,95 Q79,102.5 68,95 Z" fill="#fbfbfb"/>
      <path d="M70,89.5 Q79,84 88,89.5" stroke="${shade(skin, -0.3)}" stroke-width="1" fill="none" opacity=".55"/>
      <path d="M71,100.5 Q79,104.5 87,100.5" stroke="${shade(skin, -0.3)}" stroke-width="1" fill="none" opacity="${(0.15 + wrinkles * 0.5).toFixed(2)}"/>
      <g class="av-iris"><circle cx="79" cy="95" r="4.6" fill="${iris}"/><circle cx="79" cy="95" r="2.2" fill="#141414"/><circle cx="80.6" cy="93.4" r="1.2" fill="#fff"/></g>
      <path class="av-lid" fill="${shade(skin, -0.05)}"/>
      <path d="M69,94 Q79,87 89,94" stroke="#2a211c" stroke-width="${female ? 2.4 : 1.6}" fill="none" stroke-linecap="round"/>
      ${female ? '<path d="M70,92 l-3,-2 M73,89.5 l-2,-2.5 M86,89.5 l2,-2.5 M88.5,92 l3,-2" stroke="#2a211c" stroke-width="1.1" stroke-linecap="round"/>' : ""}
    </g>
    <g class="av-eye" data-x="121">
      <path d="M110,95 Q121,86.5 132,95 Q121,102.5 110,95 Z" fill="#fbfbfb"/>
      <path d="M112,89.5 Q121,84 130,89.5" stroke="${shade(skin, -0.3)}" stroke-width="1" fill="none" opacity=".55"/>
      <path d="M113,100.5 Q121,104.5 129,100.5" stroke="${shade(skin, -0.3)}" stroke-width="1" fill="none" opacity="${(0.15 + wrinkles * 0.5).toFixed(2)}"/>
      <g class="av-iris"><circle cx="121" cy="95" r="4.6" fill="${iris}"/><circle cx="121" cy="95" r="2.2" fill="#141414"/><circle cx="122.6" cy="93.4" r="1.2" fill="#fff"/></g>
      <path class="av-lid" fill="${shade(skin, -0.05)}"/>
      <path d="M111,94 Q121,87 131,94" stroke="#2a211c" stroke-width="${female ? 2.4 : 1.6}" fill="none" stroke-linecap="round"/>
      ${female ? '<path d="M112,92 l-3,-2 M114.5,89.5 l-2,-2.5 M128,89.5 l2,-2.5 M130,92 l3,-2" stroke="#2a211c" stroke-width="1.1" stroke-linecap="round"/>' : ""}
    </g>
    <path class="av-brow-l" stroke="${brow}" stroke-width="${female ? 3 : 5}" stroke-linecap="round" fill="none"/>
    <path class="av-brow-r" stroke="${brow}" stroke-width="${female ? 3 : 5}" stroke-linecap="round" fill="none"/>
    <path d="M100,98 Q97,110 93,115" stroke="${shade(skin, -0.25)}" stroke-width="1.6" fill="none" stroke-linecap="round"/>
    <path d="M92,116 Q100,121 108,116" stroke="${shade(skin, -0.3)}" stroke-width="1.6" fill="none" stroke-linecap="round"/>
    <ellipse cx="95" cy="116.5" rx="2" ry="1.2" fill="${shade(skin, -0.45)}" opacity=".6"/><ellipse cx="105" cy="116.5" rx="2" ry="1.2" fill="${shade(skin, -0.45)}" opacity=".6"/>
    ${facialHair(a.facial_hair, hair)}
    <path class="av-mouth" fill="#5a1f22"/>
    <g clip-path="url(#${id}-mouth)"><rect class="av-teeth" x="86" y="120" width="28" height="7" rx="2" fill="#f4f1ea"/></g>
    <path class="av-lip-top" fill="none" stroke="${lip}" stroke-width="2.4" stroke-linecap="round"/>
    <path class="av-lip-bottom" fill="none" stroke="${shade(lip, 0.1)}" stroke-width="3" stroke-linecap="round"/>
    ${a.glasses ? `<g stroke="#2b2b2b" stroke-width="2.4" fill="#cfe3ff" fill-opacity=".14">
      <rect x="64" y="84" width="30" height="21" rx="8"/><rect x="106" y="84" width="30" height="21" rx="8"/>
      <path d="M94,93 Q100,89 106,93" fill="none"/><path d="M64,91 L48,89" fill="none"/><path d="M136,91 L152,89" fill="none"/></g>` : ""}
    <path class="av-sweat" opacity="0" fill="#9ad6ff" stroke="#5aa9d6" d="M150,60 Q157,73 150,78 Q143,73 150,60 Z"/>
  </g>
  </g>
</svg>`;

    const q = (s) => el.querySelector(s);
    const parts = {
      head: q(".av-head"), body: q(".av-body"), eyes: [...el.querySelectorAll(".av-eye")],
      browL: q(".av-brow-l"), browR: q(".av-brow-r"), mouth: q(".av-mouth"), mouthClip: q(".av-mouth-clip"),
      teeth: q(".av-teeth"), lipTop: q(".av-lip-top"), lipBottom: q(".av-lip-bottom"), blush: q(".av-blush"), sweat: q(".av-sweat"),
    };

    const cur = { ...EMOTIONS.neutral, open: 0, furrow: 0 };
    const target = { ...EMOTIONS.neutral, open: 0, furrow: 0 };
    let raf = 0, blinkUntil = 0, nextBlink = performance.now() + 2200, speakUntil = 0, level = 0, emotionTimer = 0;
    let gaze = 0, gazeTarget = 0, nextGaze = 0;

    function draw(now) {
      for (const k of Object.keys(target)) cur[k] += (target[k] - cur[k]) * 0.1;
      const talking = now < speakUntil ? 0.2 + 0.6 * Math.abs(Math.sin(now / 80) * Math.sin(now / 133)) : 0;
      const open = Math.max(level, talking, cur.open);

      if (now > nextBlink) { blinkUntil = now + 140; nextBlink = now + 2200 + Math.random() * 3800; }
      if (now > nextGaze) { gazeTarget = (Math.random() - 0.5) * 3.2; nextGaze = now + 900 + Math.random() * 2600; }
      gaze += (gazeTarget - gaze) * 0.2;
      const lidOpen = now < blinkUntil ? 0 : Math.min(1, cur.eye);  // eyelid covers from the top
      parts.eyes.forEach((e) => {
        const x = +e.dataset.x, top = 95 - 6.5, cover = 13 * (1 - lidOpen) + (cur.eye < 1 ? (1 - cur.eye) * 4 : 0);
        e.querySelector(".av-lid").setAttribute("d",
          `M${x - 11},${top - 2} L${x + 11},${top - 2} L${x + 11},${top + cover} Q${x},${top + cover + 3} ${x - 11},${top + cover} Z`);
        e.querySelector(".av-iris").setAttribute("transform", `translate(${gaze.toFixed(2)} ${cur.eye > 1.1 ? -0.6 : 0}) scale(${cur.eye > 1.1 ? 0.92 : 1})`);
        e.querySelector(".av-iris").style.transformOrigin = `${x}px 95px`;
      });

      const inner = 77 + cur.inner + cur.furrow, outer = 75 + cur.outer, peak = Math.min(inner, outer) - 4;
      parts.browL.setAttribute("d", `M67,${outer.toFixed(1)} Q79,${peak.toFixed(1)} 92,${inner.toFixed(1)}`);
      parts.browR.setAttribute("d", `M108,${inner.toFixed(1)} Q121,${peak.toFixed(1)} 133,${outer.toFixed(1)}`);

      const y = 135, wHalf = 15 + cur.curve * 1.5, corner = y - cur.curve * 5;
      const top = y + cur.curve * 1.5 - open * 2.5, bottom = y + cur.curve * 3 + open * 16 + 1.5;
      const L = 100 - wHalf, R = 100 + wHalf;
      const mouthPath = `M${L},${corner.toFixed(1)} Q100,${top.toFixed(1)} ${R},${corner.toFixed(1)} Q100,${bottom.toFixed(1)} ${L},${corner.toFixed(1)} Z`;
      parts.mouth.setAttribute("d", mouthPath);
      parts.mouthClip.setAttribute("d", mouthPath);
      parts.teeth.setAttribute("y", (top - 1).toFixed(1));
      parts.teeth.setAttribute("opacity", open > 0.12 || cur.curve > 0.7 ? 1 : 0);
      parts.lipTop.setAttribute("d", `M${L},${corner.toFixed(1)} Q100,${(top - 1).toFixed(1)} ${R},${corner.toFixed(1)}`);
      parts.lipBottom.setAttribute("d", `M${L + 3},${(corner + 1).toFixed(1)} Q100,${(bottom + 1).toFixed(1)} ${R - 3},${(corner + 1).toFixed(1)}`);

      parts.blush.setAttribute("opacity", cur.blush.toFixed(2));
      parts.sweat.setAttribute("opacity", (cur.sweat * (0.6 + 0.4 * Math.sin(now / 400))).toFixed(2));
      const breath = Math.sin(now / 900);
      parts.body.setAttribute("transform", `translate(0 ${(breath * 1.2).toFixed(2)})`);
      parts.head.setAttribute("transform",
        `translate(0 ${(breath * 0.8).toFixed(2)}) rotate(${(Math.sin(now / 1700) * 1.4 + cur.tilt + open * 1.2).toFixed(2)} 100 150)`);
      raf = requestAnimationFrame(draw);
    }
    raf = requestAnimationFrame(draw);

    return {
      setEmotion(name) {
        const known = name in EMOTIONS ? name : "neutral";
        Object.assign(target, EMOTIONS[known]);
        el.dataset.emotion = known;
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
