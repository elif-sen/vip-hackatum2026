"use strict";

/* Exam trainer: recognition drills with no model calls.
 *   Heart, lungs, ECG: synthesised by exam.js (balanced: every finding comes up equally often).
 *   Vital signs, lab values: real numbers from the case files (/api/trainer), without names or diagnoses.
 * Scores are kept in this browser only.
 */

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const rand = (a, b) => Math.round(a + Math.random() * (b - a));

const SOUND_DRILLS = {
  heart: {
    title: "Heart sounds", question: "Press ▶ Play and listen. What do you hear?",
    options: {
      normal: ["Normal", "Regular 'lub-dub' (S1, S2) with nothing in between."],
      murmur: ["Systolic murmur", "A whoosh between S1 and S2. Think aortic stenosis or mitral regurgitation; next, find where it is loudest and whether it radiates to the neck."],
      irregular: ["Irregular rhythm", "The gaps between beats keep changing (irregularly irregular). Think atrial fibrillation: feel the pulse and get an ECG."],
      quiet: ["Muffled sounds", "Quiet, distant heart sounds. Think pericardial effusion (with low blood pressure and raised neck veins: tamponade), or simply obesity or emphysema."],
    },
    play: (k) => window.Exam.show({ part: "heart", finding: { sound: k, finding: "" }, hr: k === "irregular" ? rand(85, 110) : rand(62, 92) }),
  },
  lungs: {
    title: "Lung sounds", question: "Press ▶ Play: the patient breathes in deeply. What do you hear?",
    options: {
      normal: ["Normal (vesicular)", "Soft breath sounds, breathing in longer than out, no added sounds."],
      crackles: ["Crackles", "Short pops while breathing in. Think pneumonia, fluid in the lungs (heart failure) or fibrosis."],
      wheeze: ["Wheeze", "A musical whistle, mostly breathing out. Think asthma or COPD."],
      reduced: ["Reduced breath sounds", "Quiet on this side. Think pleural effusion, pneumothorax or collapse; percuss next."],
    },
    play: (k) => window.Exam.show({ part: "lungs", finding: { sound: k, finding: "" }, rr: rand(14, 20) }),
  },
  ecg: {
    title: "ECG rhythm strips", question: "Lead II. The trace sweeps 4 seconds (count the beats × 15 for the rate). What is it?",
    options: {
      sinus: ["Sinus rhythm", "A P wave before every QRS, regular, rate 60–100."],
      sinus_tachy: ["Sinus tachycardia", "Like sinus rhythm but over 100/min. Look for the cause: fever, pain, bleeding, pulmonary embolism, anxiety."],
      st_depression: ["ST depression", "The segment after the QRS dips below the baseline. Think ischaemia (angina, NSTEMI)."],
      st_elevation: ["ST elevation", "The segment after the QRS is raised. With chest pain this is a STEMI until proven otherwise: call the cath lab."],
      afib: ["Atrial fibrillation", "No clear P waves and an irregularly irregular QRS."],
    },
    play: (k) => window.Exam.show({ part: "ecg", finding: { pattern: k, finding: "" },
      hr: k === "sinus_tachy" ? rand(115, 135) : k === "afib" ? rand(85, 120) : rand(62, 88) }),
  },
};

// the same thresholds the examination monitor uses
const VITALS = [
  ["hr", "Heart rate", "bpm", (v) => v.hr > 100 || v.hr < 50, "50–100"],
  ["bp", "Blood pressure", "mmHg", (v) => +String(v.bp).split("/")[0] > 140 || +String(v.bp).split("/")[0] < 100, "systolic 100–140"],
  ["spo2", "SpO₂", "%", (v) => v.spo2 < 94, "≥ 94"],
  ["rr", "Resp. rate", "/min", (v) => v.rr > 20 || v.rr < 10, "10–20"],
  ["temp", "Temperature", "°C", (v) => v.temp >= 38 || v.temp < 35.5, "35.5–37.9"],
];

const DRILLS = [
  ["heart", "Heart sounds", "♥"], ["lungs", "Lung sounds", "≋"], ["ecg", "ECG strips", "⌁"],
  ["vitals", "Vital signs", "◔"], ["labs", "Lab values", "⚗"], ["mix", "Mixed round", "🎲"],
];

const st = { drill: "heart", sets: [], current: null, scores: {} };

function loadScores() {
  try { st.scores = JSON.parse(localStorage.getItem("pico-trainer") || "{}"); } catch (_) { st.scores = {}; }
}
function score(drill, ok) {
  const s = st.scores[drill] || { right: 0, total: 0 };
  s.total += 1; s.right += ok ? 1 : 0;
  st.scores[drill] = s;
  try { localStorage.setItem("pico-trainer", JSON.stringify(st.scores)); } catch (_) {}
  renderDrills();
}

function renderDrills() {
  $("#drillList").innerHTML = DRILLS.map(([k, label, icon]) => {
    const s = st.scores[k];
    return `<button type="button" class="drill ${k === st.drill ? "on" : ""}" data-k="${k}"><span class="icon">${icon}</span>
      <span>${label}</span><small class="muted">${s ? `${s.right}/${s.total}` : ""}</small></button>`;
  }).join("");
  document.querySelectorAll(".drill").forEach((b) => b.addEventListener("click", () => { st.drill = b.dataset.k; renderDrills(); next(); }));
  const s = st.scores[st.drill];
  $("#scoreChip").textContent = s ? `${s.right} / ${s.total} right` : "0 / 0";
}

function reset(title, question) {
  window.Exam.stop();
  $("#drillTitle").textContent = title;
  $("#question").textContent = question;
  $("#exam").querySelector(".exam-stage").hidden = true;
  $("#custom").innerHTML = "";
  $("#answers").innerHTML = "";
  $("#explain").hidden = true;
  $("#nextBtn").hidden = true;
  $("#checkBtn").hidden = true;
  $("#replayBtn").hidden = true;
}

function next() {
  const kind = st.drill === "mix" ? pick(["heart", "lungs", "ecg", "vitals", "labs"]) : st.drill;
  if (SOUND_DRILLS[kind]) return soundQuestion(kind);
  if (kind === "vitals") return vitalsQuestion();
  return labsQuestion();
}

function finish(ok, html) {
  score(st.drill, ok);
  $("#explain").hidden = false;
  $("#explain").className = `explain ${ok ? "ok" : "bad"}`;
  $("#explain").innerHTML = `<b>${ok ? "Right." : "Not quite."}</b> ${html}`;
  $("#checkBtn").hidden = true;
  $("#nextBtn").hidden = false;
  $("#nextBtn").focus();
}

// ------------------------------------------------------------------ heart, lungs, ECG
function soundQuestion(kind) {
  const d = SOUND_DRILLS[kind];
  reset(d.title, d.question);
  const answer = pick(Object.keys(d.options));
  st.current = () => { st.started = true; d.play(answer); };
  if (st.started) st.current();  // browsers only allow sound after a first click
  $("#replayBtn").hidden = false;
  $("#answers").innerHTML = Object.entries(d.options).map(([k, [label]]) => `<button type="button" data-k="${k}">${label}</button>`).join("");
  document.querySelectorAll("#answers button").forEach((b) => b.addEventListener("click", () => {
    if (!$("#nextBtn").hidden) return;
    const ok = b.dataset.k === answer;
    b.classList.add(ok ? "right" : "wrong");
    document.querySelector(`#answers button[data-k="${answer}"]`).classList.add("right");
    finish(ok, `${ok ? "" : `It was <b>${d.options[answer][0]}</b>. `}${d.options[answer][1]}`);
  }));
}

// ------------------------------------------------------------------ vital signs (real cases)
function vitalsQuestion() {
  reset("Vital signs", "Tap every value that is abnormal (or none), then Check.");
  const abnormal = st.sets.filter((x) => VITALS.some(([, , , isAbn]) => isAbn(x.vitals)));
  const set = pick(Math.random() < 0.75 && abnormal.length ? abnormal : st.sets), v = set.vitals;  // mostly sets with something to find
  $("#custom").innerHTML = `<p class="muted small">${set.age}-year-old ${esc(set.sex)}</p><div class="monitor pick">${VITALS.map(([k, label, unit]) =>
    `<button type="button" class="vital in" data-k="${k}"><span>${label}</span><b>${esc(v[k])}</b><small>${unit}</small></button>`).join("")}</div>`;
  togglePicks();
  $("#checkBtn").hidden = false;
  st.check = () => {
    const picked = new Set([...document.querySelectorAll("#custom .vital.picked")].map((b) => b.dataset.k));
    const abn = new Set(VITALS.filter(([, , , isAbn]) => isAbn(v)).map(([k]) => k));
    let ok = picked.size === abn.size;
    document.querySelectorAll("#custom .vital").forEach((b) => {
      const a = abn.has(b.dataset.k);
      if (a !== picked.has(b.dataset.k)) ok = false;
      b.classList.add(a ? "abn" : "fine");
    });
    finish(ok, `${abn.size ? `Abnormal: <b>${[...abn].map((k) => VITALS.find((x) => x[0] === k)[1]).join(", ")}</b>.` : "All within normal limits."}
      <span class="muted small">Normal: ${VITALS.map(([, label, , , range]) => `${label} ${range}`).join(" · ")}</span>`);
  };
}

// ------------------------------------------------------------------ lab values (real cases)
function labsQuestion() {
  const sets = st.sets.filter((s) => s.bloods);
  reset("Lab values", "Tap every result outside its reference range (or none), then Check.");
  const set = pick(sets);
  $("#custom").innerHTML = `<p class="muted small">${set.age}-year-old ${esc(set.sex)} · blood results</p>
    <table class="lab pick">${set.bloods.map((i, n) => `<tr data-n="${n}"><td>${esc(i.name)}</td><td class="num"><b>${esc(i.value)}</b> ${esc(i.unit)}</td>
    <td class="muted">${esc(i.ref)}</td><td class="flag"></td></tr>`).join("")}</table>`;
  document.querySelectorAll("#custom tr").forEach((tr) => tr.addEventListener("click", () => {
    if ($("#nextBtn").hidden) tr.classList.toggle("picked");
  }));
  $("#checkBtn").hidden = false;
  st.check = () => {
    let ok = true;
    const abn = [];
    document.querySelectorAll("#custom tr").forEach((tr) => {
      const item = set.bloods[+tr.dataset.n], a = item.flag !== "normal";
      if (a !== tr.classList.contains("picked")) ok = false;
      if (a) abn.push(`${item.name} ${item.flag === "high" ? "↑" : "↓"}`);
      tr.classList.add(item.flag);
      tr.querySelector(".flag").textContent = item.flag === "high" ? "↑" : item.flag === "low" ? "↓" : "";
    });
    finish(ok, abn.length ? `Out of range: <b>${esc(abn.join(", "))}</b>.` : "Everything is within range.");
  };
}

function togglePicks() {
  document.querySelectorAll("#custom .vital").forEach((b) => b.addEventListener("click", () => {
    if ($("#nextBtn").hidden) b.classList.toggle("picked");
  }));
}

async function init() {
  loadScores();
  window.Exam.mount($("#exam"), null);
  try { st.sets = await (await fetch("/api/trainer")).json(); } catch (_) { st.sets = []; }
  renderDrills();
  $("#nextBtn").addEventListener("click", next);
  $("#checkBtn").addEventListener("click", () => st.check?.());
  $("#replayBtn").addEventListener("click", () => st.current?.());
  next();
}

init();
