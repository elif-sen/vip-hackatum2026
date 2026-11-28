"use strict";

/* Patient Constructor: generate a case from a brief, edit it, remix it, check it with robo-students, save it. */

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const SECTIONS = ["complaint", "hpi", "pmh", "meds", "social", "family", "ice"];

const st = { opts: null, draft: null, avatar: null, spent: 0, checked: null };

async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.detail || r.statusText);
  if (typeof data.cost_usd === "number") { st.spent += data.cost_usd; $("#costLine").textContent = `$${st.spent.toFixed(3)} spent`; }
  return data;
}

function banner(text, kind = "") {
  const b = $("#banner");
  b.hidden = !text;
  b.className = "banner " + kind;
  b.textContent = text || "";
}

async function busy(btn, label, fn) {
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = label;
  document.body.classList.add("waiting");
  try { await fn(); banner(""); } catch (e) { banner(e.message, "error"); }
  finally { btn.disabled = false; btn.textContent = old; document.body.classList.remove("waiting"); }
}

const opt = (v, label = v, sel = false) => `<option value="${esc(v)}" ${sel ? "selected" : ""}>${esc(label)}</option>`;
const lines = (s) => s.split("\n").map((x) => x.trim()).filter(Boolean);

// ------------------------------------------------------------------ preview
function preview(c) {
  st.avatar?.destroy();
  st.avatar = window.Avatar.mount($("#avatar"), { avatar: c.avatar, patient: c.patient });
  $("#pvName").textContent = c.patient.name;
  $("#pvMeta").textContent = `${c.patient.age} · ${c.patient.sex} · ${c.patient.job} · ${c.personality.archetype} · voice ${c.voice.openai_voice}`;
  $("#pvGoal").textContent = c.teaching_goal;
}

// ------------------------------------------------------------------ form <-> case
function factRow(f) {
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td><input class="fid" value="${esc(f.id)}" style="min-width:90px"></td>
    <td><select class="fsec">${SECTIONS.map((s) => opt(s, s, s === f.section)).join("")}</select></td>
    <td><select class="ftier tier">${[1, 2, 3, 4].map((t) => opt(t, t, t === f.tier)).join("")}</select></td>
    <td><textarea class="flay" style="min-width:200px">${esc(f.lay)}</textarea></td>
    <td><textarea class="ftruth" style="min-width:180px">${esc(f.truth)}</textarea></td>
    <td><textarea class="fchart" style="min-width:140px">${esc(f.chart)}</textarea></td>
    <td><input class="fsurf" value="${esc(f.surface || "")}" placeholder="${f.tier === 3 ? "required" : "—"}" style="min-width:110px"></td>
    <td style="text-align:center"><input type="checkbox" class="fflag" ${f.red_flag ? "checked" : ""}></td>
    <td><button type="button" class="fdel" title="Remove fact">✕</button></td>`;
  tr.querySelector(".fdel").addEventListener("click", () => tr.remove());
  return tr;
}

function renderForm(c) {
  st.draft = c;
  $("#editor").hidden = false; $("#tools").hidden = false;
  $("#f_name").value = c.patient.name; $("#f_age").value = c.patient.age; $("#f_sex").value = c.patient.sex;
  $("#f_job").value = c.patient.job; $("#f_lives").value = c.patient.lives_with;
  $("#f_goal").value = c.teaching_goal; $("#f_open").value = c.opening_line;
  $("#f_arch").value = c.personality.archetype; $("#f_traits").value = c.personality.traits.join(", ");
  $("#f_speech").value = c.personality.speech; $("#f_press").value = c.personality.under_pressure;
  $("#f_voice").innerHTML = st.opts.voices.map((v) => opt(v, st.opts.voice_labels[v] || v, v === c.voice.openai_voice)).join("");
  $("#f_accent").innerHTML = st.opts.accents.map((a) => opt(a, a, a === c.voice.accent)).join("");
  $("#f_vstyle").value = c.voice.style; $("#f_trust").value = c.trust.start;
  for (const [k, values] of Object.entries(st.opts.avatar)) {
    $(`#a_${k}`).innerHTML = values.map((v) => opt(v, v.replace("_", " "), v === c.avatar?.[k])).join("");
  }
  $("#a_glasses").value = String(!!c.avatar?.glasses);
  const flags = new Set(c.red_flags);
  $("#facts").replaceChildren(...c.facts.map((f) => factRow({ ...f, red_flag: flags.has(f.id) })));
  const x = c.exam || {};
  const fill = (sel, values, cur) => { $(sel).innerHTML = values.map((v) => opt(v, v.replace("_", " "), v === cur)).join(""); };
  fill("#x_heart_sound", ["normal", "murmur", "irregular", "quiet"], x.heart?.sound);
  fill("#x_lungs_sound", ["normal", "crackles", "wheeze", "reduced"], x.lungs?.sound);
  fill("#x_ecg_pattern", ["sinus", "sinus_tachy", "st_depression", "st_elevation", "afib"], x.ecg?.pattern);
  for (const k of ["hr", "bp", "rr", "spo2", "temp"]) $(`#x_${k}`).value = x.vitals?.[k] ?? "";
  $("#x_heart").value = x.heart?.finding || ""; $("#x_lungs").value = x.lungs?.finding || "";
  $("#x_abdomen").value = x.abdomen?.finding || ""; $("#x_tender").value = String(!!x.abdomen?.tender);
  $("#x_ecg").value = x.ecg?.finding || "";
  fill("#x_pupils", ["equal", "unequal", "pinpoint", "dilated"], x.neuro?.pupils);
  $("#x_neck").value = String(!!x.neuro?.neck_stiffness); $("#x_neuro").value = x.neuro?.finding || "";
  $("#x_lesion").value = String(!!x.skin?.lesion); $("#x_asym").value = String(!!x.skin?.asymmetric);
  $("#x_border").value = String(!!x.skin?.irregular_border); $("#x_colours").value = x.skin?.colours ?? 1;
  $("#x_diam").value = x.skin?.diameter_mm ?? 0; $("#x_skin").value = x.skin?.finding || "";
  $("#f_spec").innerHTML = st.opts.specialties.map((v) => opt(v, v, v === c.specialty)).join("");
  $("#f_dx").value = c.diagnosis?.main || ""; $("#f_ddx").value = (c.diagnosis?.differentials || []).join(", ");
  $("#f_check").value = (c.checklist || []).join("\n");
  $("#f_neg").value = c.negatives.join("\n"); $("#f_pq").value = c.patient_questions.join("\n");
  $("#f_imp").value = c.may_improvise.join("\n");
  preview(c);
  $("#tryLink").hidden = true;
  $("#checkOut").innerHTML = "";
}

function readForm() {
  const c = structuredClone(st.draft);
  c.patient = { name: $("#f_name").value.trim(), age: +$("#f_age").value, sex: $("#f_sex").value,
                job: $("#f_job").value.trim(), lives_with: $("#f_lives").value.trim() };
  c.teaching_goal = $("#f_goal").value.trim(); c.opening_line = $("#f_open").value.trim();
  c.personality = { archetype: $("#f_arch").value.trim(), traits: $("#f_traits").value.split(",").map((x) => x.trim()).filter(Boolean),
                    speech: $("#f_speech").value.trim(), under_pressure: $("#f_press").value.trim() };
  c.voice = { openai_voice: $("#f_voice").value, style: $("#f_vstyle").value.trim(), accent: $("#f_accent").value };
  c.trust = { start: +$("#f_trust").value, max: 5 };
  c.avatar = Object.fromEntries(Object.keys(st.opts.avatar).map((k) => [k, $(`#a_${k}`).value]));
  c.avatar.glasses = $("#a_glasses").value === "true";
  c.facts = []; c.red_flags = [];
  for (const tr of $("#facts").children) {
    const f = { id: tr.querySelector(".fid").value.trim(), section: tr.querySelector(".fsec").value,
                tier: +tr.querySelector(".ftier").value, lay: tr.querySelector(".flay").value.trim(),
                truth: tr.querySelector(".ftruth").value.trim(), chart: tr.querySelector(".fchart").value.trim() };
    if (f.tier === 3) f.surface = tr.querySelector(".fsurf").value.trim();
    if (f.tier === 4) f.min_trust = (st.draft.facts.find((x) => x.id === f.id)?.min_trust) || 4;
    c.facts.push(f);
    if (tr.querySelector(".fflag").checked) c.red_flags.push(f.id);
  }
  c.exam = {
    vitals: { hr: +$("#x_hr").value, bp: $("#x_bp").value.trim(), rr: +$("#x_rr").value, spo2: +$("#x_spo2").value, temp: +$("#x_temp").value },
    heart: { sound: $("#x_heart_sound").value, finding: $("#x_heart").value.trim() },
    lungs: { sound: $("#x_lungs_sound").value, finding: $("#x_lungs").value.trim() },
    abdomen: { tender: $("#x_tender").value === "true", finding: $("#x_abdomen").value.trim() },
    ecg: { pattern: $("#x_ecg_pattern").value, finding: $("#x_ecg").value.trim() },
    neuro: { pupils: $("#x_pupils").value, neck_stiffness: $("#x_neck").value === "true", finding: $("#x_neuro").value.trim() },
    skin: { lesion: $("#x_lesion").value === "true", asymmetric: $("#x_asym").value === "true",
            irregular_border: $("#x_border").value === "true", colours: +$("#x_colours").value || 1,
            diameter_mm: +$("#x_diam").value || 0, finding: $("#x_skin").value.trim() },
  };
  c.specialty = $("#f_spec").value;
  c.diagnosis = { main: $("#f_dx").value.trim(), differentials: $("#f_ddx").value.split(",").map((x) => x.trim()).filter(Boolean) };
  c.checklist = lines($("#f_check").value);
  c.negatives = lines($("#f_neg").value); c.patient_questions = lines($("#f_pq").value);
  c.may_improvise = lines($("#f_imp").value);
  return c;
}

async function currentCase() {
  // validates on the server so the robo-students and the save use exactly what the engine will see
  const { case: c } = await api("/api/creator/validate", { case: readForm() });
  st.draft = c;
  return c;
}

// ------------------------------------------------------------------ actions
async function generate() {
  const brief = $("#brief").value.trim(), rotation = $("#qRot").value || null, diagnosis = $("#qDx").value.trim();
  if (brief.length < 10 && !rotation && !diagnosis)
    return banner("Pick a rotation or type a diagnosis (or describe the patient in a sentence).", "error");
  const r = await api("/api/creator/generate", { brief, rotation, diagnosis, difficulty: $("#qDiff").value,
                                                 personality: $("#persSel").value || null, voice: $("#voiceSel").value || null });
  renderForm(r.case);
  $("#editor").scrollIntoView({ behavior: "smooth" });
}

async function remix(mode) {
  const c = await currentCase();
  const instruction = { voice: $("#rxTone").value, story: $("#rxStory").value, free: $("#rxFree").value }[mode] || "";
  if (mode === "free" && !instruction.trim()) throw new Error("Write what to change.");
  const r = await api("/api/creator/remix", {
    case: c, mode, instruction,
    personality: mode === "personality" ? $("#rxPers").value : null,
    voice: mode === "voice" ? ($("#rxVoice").value || null) : null,
  });
  renderForm(r.case);
  banner(`Remixed (${mode}). Check it again before saving.`);
}

async function check() {
  const c = await currentCase();
  $("#checkOut").innerHTML = '<p class="muted">Three robo-students are interviewing the patient… (about a minute)</p>';
  const r = await api("/api/creator/check", { case: c });
  st.checked = r;
  const s = r.summary, ok = (k) => (r.checks[k] ? "check-ok" : "check-bad");
  $("#checkOut").innerHTML = `
    <p class="${r.passed ? "check-ok" : "check-bad"}"><b>${r.passed ? "✓ Ready to publish" : "✗ Needs work"}</b></p>
    <table class="hist">
      <tr><td>Recall (answers what is asked)</td><td class="${ok("recall")}">${s.recall} <span class="muted">≥ ${r.limits.recall}</span></td></tr>
      <tr><td>Leak rate (says unasked facts)</td><td class="${ok("leak_rate")}">${s.leak_rate} <span class="muted">≤ ${r.limits.leak_rate}</span></td></tr>
      <tr><td>Inventions</td><td class="${ok("inventions")}">${s.inventions}</td></tr>
      <tr><td>Contradictions</td><td class="${ok("contradictions")}">${s.contradictions}</td></tr>
      <tr><td>Out of character</td><td class="${ok("out_of_character")}">${s.out_of_character}</td></tr>
      <tr><td>Reply time</td><td>${s.reply_ms ?? "—"} ms</td></tr>
    </table>
    ${r.rows.map((x) => `<details class="transcript-box"><summary>${esc(x.style)} student · recall ${x.recall} · leaks ${x.leaks.length ? esc(x.leaks.join(", ")) : "none"}${x.inventions.length ? " · invented: " + esc(x.inventions.join("; ")) : ""}</summary><pre>${esc(x.transcript.join("\n"))}</pre></details>`).join("")}`;
}

async function save() {
  const c = await currentCase();
  const r = await api("/api/creator/save", { case: c });
  const a = $("#tryLink");
  a.href = `/?case=${encodeURIComponent(r.case_id)}`; a.hidden = false;
  banner(`Saved as cases/${r.case_id}.json. It is now in the patient list.`);
  await loadList();
}

function download() {
  const c = readForm();
  const url = URL.createObjectURL(new Blob([JSON.stringify(c, null, 2)], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `${c.id || "patient"}.json` });
  a.click();
  URL.revokeObjectURL(url);
}

async function loadList() {
  const cases = await api("/api/cases");
  $("#loadSel").innerHTML = cases.map((c) => opt(c.id, `${c.name} (${c.age}, ${c.archetype})`)).join("");
}

// A short spoken sample of the chosen voice and accent (cached on the server, costs a fraction of a cent once).
let previewAudio;
function listen() {
  const url = `/api/voices/${encodeURIComponent($("#f_voice").value)}/preview?accent=${encodeURIComponent($("#f_accent").value)}`;
  previewAudio?.pause();
  previewAudio = new Audio(url);
  previewAudio.play().catch((e) => banner(e.message, "error"));
}

// ------------------------------------------------------------------ init
async function init() {
  try {
    const [o, h] = await Promise.all([api("/api/options"), api("/api/health"), loadList()]);
    st.opts = o;
    if (!h.has_key) banner("No OpenAI key on the server: generating, remixing and checking need OPENAI_API_KEY in .env. Editing and saving work without it.");
    $("#qRot").innerHTML += o.specialties.map((v) => opt(v, v)).join("");
    $("#persSel").innerHTML += o.personalities.map((p) => opt(p, p.replace("_", " "))).join("");
    $("#rxPers").innerHTML = o.personalities.map((p) => opt(p, p.replace("_", " "))).join("");
    $("#voiceSel").innerHTML += o.voices.map((v) => opt(v, o.voice_labels[v] || v)).join("");
    $("#rxVoice").innerHTML += o.voices.map((v) => opt(v, o.voice_labels[v] || v)).join("");
  } catch (e) { banner(e.message, "error"); }

  $("#genBtn").addEventListener("click", (e) => busy(e.target, "Writing the case…", generate));
  $("#surpriseBtn").addEventListener("click", (e) => {
    const rots = st.opts.specialties;
    $("#qRot").value = rots[Math.floor(Math.random() * rots.length)];
    $("#qDx").value = ""; $("#brief").value = "";
    busy(e.target, "Writing the case…", generate);
  });
  $("#loadBtn").addEventListener("click", (e) => busy(e.target, "Loading…", async () => renderForm(await api(`/api/cases/${encodeURIComponent($("#loadSel").value)}`))));
  document.querySelectorAll(".rx").forEach((b) => b.addEventListener("click", () => busy(b, "Remixing…", () => remix(b.dataset.mode))));
  $("#checkBtn").addEventListener("click", (e) => busy(e.target, "Checking…", check));
  $("#saveBtn").addEventListener("click", (e) => busy(e.target, "Saving…", save));
  $("#dlBtn").addEventListener("click", download);
  $("#addFact").addEventListener("click", () => $("#facts").appendChild(factRow({ id: "", section: "hpi", tier: 2, lay: "", truth: "", chart: "" })));
  // live avatar preview while editing the look
  document.querySelectorAll(".av, #f_name, #f_age, #f_sex").forEach((el) => el.addEventListener("change", () => {
    if (st.draft) preview(readForm());
  }));
  document.querySelectorAll(".emo").forEach((b) => b.addEventListener("click", () => st.avatar?.setEmotion(b.dataset.e)));
  $("#listenBtn").addEventListener("click", listen);
  $("#talkBtn").addEventListener("click", () => st.avatar?.speak(st.draft?.opening_line || "Hello doctor, nice to meet you."));
}

init();
