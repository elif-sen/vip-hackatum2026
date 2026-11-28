"use strict";

/* VIP front end: one realtime voice call (WebRTC) or text chat, plus the live case chart.
 *
 * Voice turn flow:
 *   input_audio_buffer.committed      -> placeholder bubble for the student's words
 *   ...transcription.completed        -> fill that bubble
 *   response.output_audio_transcript  -> patient bubble (live captions)
 *   both texts known                  -> POST /api/turn (Director) -> stage-direction note, if any,
 *                                        appended as a system item. The session instructions are never
 *                                        rewritten, so the prompt cache keeps working and calls stay cheap.
 */

// USD per 1M tokens. Check https://openai.com/api/pricing; the mini audio rates are assumed.
const REALTIME_PRICES = {
  mini: { textIn: 0.6, textCached: 0.06, textOut: 2.4, audioIn: 10, audioCached: 0.3, audioOut: 20 },
  full: { textIn: 4, textCached: 0.4, textOut: 16, audioIn: 32, audioCached: 0.4, audioOut: 64 },
};
const TRANSCRIBE_PRICES = { audioIn: 3, textIn: 1.25, textOut: 5, perMinute: 0.003 };

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const st = {
  mode: "voice",
  session: null,
  pc: null, dc: null, mic: null,
  pending: [],          // student items not yet paired with a patient reply: {id, text, el}
  turns: [],            // {students: [...], patient, interrupted, sent}
  patientEl: null,
  patientSpeaking: false,
  interruptedNext: false,
  t0: null,
  latencies: [],
  queue: Promise.resolve(),
  lastFacts: {},
  raf: 0,
  cost: { voice: 0, text: 0, inTokens: 0, cachedTokens: 0 },
  avatar: null,
  options: null,
  level: "base",
  exams: [],            // examinations done this interview (advanced level)
  lastLedger: null,
};

// ------------------------------------------------------------------ helpers
async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.detail || r.statusText);
  return data;
}

function banner(text, kind = "") {
  const b = $("#banner");
  b.hidden = !text;
  b.className = "banner " + kind;
  b.textContent = text || "";
}

function setStatus(text, live = false) {
  const s = $("#status");
  s.textContent = text;
  s.classList.toggle("live", live);
}

function addMsg(role, text, pending = false) {
  $("#transcript .empty-chat")?.remove();
  const el = document.createElement("div");
  el.className = `msg ${role}${pending ? " pending" : ""}`;
  const who = role === "student" ? "You" : role === "exam" ? "Examination" : esc(st.session?.patient.name || "Patient");
  el.innerHTML = `<span class="who">${who}</span><span class="txt">${esc(text)}</span>`;
  $("#transcript").appendChild(el);
  $("#transcript").scrollTop = $("#transcript").scrollHeight;
  return el;
}
function setMsg(el, text, pending = false) {
  el.querySelector(".txt").textContent = text;
  el.classList.toggle("pending", pending);
  $("#transcript").scrollTop = $("#transcript").scrollHeight;
}

// ------------------------------------------------------------------ chart + trust
function renderLedger(v) {
  const cells = [0, 1, 2, 3, 4].map((i) => {
    const cls = v.trust >= i + 1 ? "on" : v.trust >= i + 0.5 ? "half" : "";
    return `<span class="cell ${cls}"></span>`;
  }).join("");
  $("#trustCells").innerHTML = cells;
  $("#trustCells").title = `${v.trust} / 5`;
  $("#coverage").textContent = `${v.found} / ${v.total} facts`;
  st.avatar?.setTrust(v.trust);
  st.lastLedger = v;
  renderNotes();

  const sections = [];
  for (const f of v.facts) {
    let sec = sections.find((s) => s.title === f.section_title);
    if (!sec) sections.push(sec = { title: f.section_title, facts: [] });
    sec.facts.push(f);
  }
  $("#chart").innerHTML = sections.map((s) => `<div class="sec"><b>${esc(s.title)}</b>${s.facts.map((f) => {
    const changed = st.lastFacts[f.id] && st.lastFacts[f.id] !== f.state;
    const flag = f.red_flag ? '<span class="flag">red flag</span>' : "";
    let text;
    if (f.state === "on") text = esc(f.label) + flag;
    else if (f.state === "surface") text = `Said “${esc(f.surface)}”. Truth not uncovered yet.`;
    else if (f.state === "locked") text = `Locked until trust ≥ ${f.min_trust}`;
    else text = "Not uncovered yet" + flag;
    return `<div class="fact ${f.state}${changed ? " flash" : ""}"><i></i><span>${text}</span></div>`;
  }).join("")}</div>`).join("");
  st.lastFacts = Object.fromEntries(v.facts.map((f) => [f.id, f.state]));

  const pill = (n, label) => `<span class="pill ${n ? "bad" : "good"}">${label}: ${n}</span>`;
  $("#quality").innerHTML =
    pill(v.leaks.length, "leaks") + pill(v.inventions.length, "inventions") +
    pill(v.contradictions.length, "contradictions") + pill(v.patient_jargon.length, "patient jargon") +
    pill(v.out_of_character, "out of character");
}

function setEmotion(name) {
  if (!name) return;
  st.avatar?.setEmotion(name);
  $("#emotion").textContent = name;
}

// Auto-notes: only what the student has actually uncovered, as short clinical notes (no placeholders,
// so the panel never shows what is still missing).
function renderNotes() {
  const v = st.lastLedger;
  const groups = [];
  for (const f of v?.facts || []) {
    if (f.state !== "on" && f.state !== "surface") continue;
    let g = groups.find((x) => x.title === f.section_title);
    if (!g) groups.push(g = { title: f.section_title, items: [] });
    g.items.push(f.state === "on" ? esc(f.label) : `<span class="vague">said “${esc(f.surface)}” (not quantified yet)</span>`);
  }
  if (st.exams.length) groups.push({ title: "Examination", items: st.exams.map((e) => `<b>${esc(e.name)}:</b> ${esc(e.summary)}`) });
  $("#notes").innerHTML = groups.length
    ? groups.map((g) => `<div class="note-group"><b>${esc(g.title)}</b><ul>${g.items.map((i) => `<li>${i}</li>`).join("")}</ul></div>`).join("")
    : '<p class="muted small">Facts you uncover appear here as short clinical notes.</p>';
  $("#notes").scrollTop = $("#notes").scrollHeight;
}

// ------------------------------------------------------------------ examination (advanced level)
async function examine(part) {
  if (!st.session || !$("#startBtn").hidden) { banner("Start the interview first."); return null; }
  const r = await api("/api/exam", { session_id: st.session.session_id, part });
  st.exams.push({ name: r.name, summary: r.summary });
  addMsg("exam", `${r.name}: ${r.summary}`);
  renderNotes();
  if (r.reaction) {
    addMsg("patient", r.reaction);
    if (r.audio_url) playPatient(r.audio_url); else st.avatar?.speak(r.reaction);
  } else if (r.note && st.dc?.readyState === "open") {
    sendSystemNote(r.note);
    st.dc.send(JSON.stringify({ type: "response.create" }));
  }
  if (r.text_cost) setTextCost(r.text_cost);
  return r;
}

function setLevel(level) {
  st.level = level;
  document.querySelectorAll("#levelSeg button").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.level === level)));
  $("#examCard").hidden = level !== "advanced";
}

function logDirector(audit, delta, note, extra = {}) {
  setEmotion(audit.patient_emotion);
  const parts = [`act: ${audit.student_act}`, `trust ${delta.trust_delta >= 0 ? "+" : ""}${delta.trust_delta}`];
  if (extra.routed?.length) parts.push(`router → ${extra.routed.join(", ")}`);
  if (extra.rewritten) parts.push(`GATE rewrote draft (${extra.rewritten.problems.join("; ")})`);
  if (delta.revealed.length) parts.push(`revealed: ${delta.revealed.join(", ")}`);
  if (delta.surface.length) parts.push(`surface only: ${delta.surface.join(", ")}`);
  if (audit.jargon_terms.length) parts.push(`jargon: ${audit.jargon_terms.join(", ")}`);
  const warn = [...delta.leaks.map((l) => `LEAK ${l}`), ...audit.inventions.map((i) => `INVENTED ${i}`),
                ...audit.contradictions.map((c) => `CONTRADICTION ${c}`), ...(audit.out_of_character ? ["OUT OF CHARACTER"] : [])];
  if (note) parts.push("note sent to patient");
  const row = document.createElement("div");
  row.textContent = parts.concat(warn).join(" · ");
  if (note) row.title = note;
  if (warn.length) row.className = "warn";
  $("#dirlog").prepend(row);
}

// ------------------------------------------------------------------ rotations
// The patient list shows only name and age: specialty and personality would give the case away.
const RANDOM = "__random";
const rotationCases = () => st.cases.filter((c) => !$("#rotSel").value || c.specialty === $("#rotSel").value);

function fillPatients() {
  $("#caseSel").innerHTML = `<option value="${RANDOM}">🎲 Random patient</option>` +
    rotationCases().map((c) => `<option value="${esc(c.id)}">${esc(c.name)}, ${c.age}</option>`).join("");
}

function pickCase() {
  const chosen = $("#caseSel").value;
  if (chosen !== RANDOM) return chosen;
  const pool = rotationCases();
  const fresh = pool.filter((c) => c.id !== st.lastCaseId);  // don't serve the same patient twice in a row
  const list = fresh.length ? fresh : pool;
  return list[Math.floor(Math.random() * list.length)].id;
}

function showMystery() {
  st.avatar?.destroy(); st.avatar = null;
  $("#avatar").innerHTML = '<div class="mystery">?</div>';
  const rot = $("#rotSel").value;
  $("#pName").textContent = "Random patient";
  $("#pMeta").textContent = rot ? `Someone on the ${rot} ward is waiting for you.` : "Someone is waiting in the consultation room.";
}

// ------------------------------------------------------------------ avatar
async function showPatient(caseId) {
  if (caseId === RANDOM) return showMystery();
  try {
    const c = await api(`/api/cases/${encodeURIComponent(caseId)}`);
    mountAvatar(c.avatar, c.patient);
    $("#pName").textContent = c.patient.name;
    $("#pMeta").textContent = `${c.patient.age} · ${c.patient.job}`;
  } catch (e) { banner(e.message, "error"); }
}

function mountAvatar(avatar, patient) {
  st.avatar?.destroy();
  st.avatar = window.Avatar.mount($("#avatar"), { avatar, patient });
  $("#emotion").textContent = "neutral";
}

function attachMouth(stream) {
  try {
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Uint8Array(analyser.fftSize);
    const loop = () => {
      analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (const x of buf) sum += (x - 128) ** 2;
      const rms = Math.sqrt(sum / buf.length) / 128;
      st.avatar?.setLevel(Math.min(1, rms * 6));
      st.raf = requestAnimationFrame(loop);
    };
    loop();
  } catch (e) { console.warn("mouth animation off", e); }
}

// ------------------------------------------------------------------ latency HUD
function pct(arr, q) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.round(q * (s.length - 1)))]);
}
function recordLatency(ms) {
  st.latencies.push(ms);
  const last = $("#latLast");
  last.textContent = `${Math.round(ms)} ms`;
  last.className = ms > 1600 ? "slow" : "ok";
  $("#latStats").textContent = `p50 ${pct(st.latencies, 0.5)} · p95 ${pct(st.latencies, 0.95)} · n ${st.latencies.length}`;
}

// ------------------------------------------------------------------ cost meter
function addRealtimeCost(u) {
  if (!u) return;
  const p = /mini/.test(st.session?.realtime_model || "") ? REALTIME_PRICES.mini : REALTIME_PRICES.full;
  const inD = u.input_token_details || {}, cachedD = inD.cached_tokens_details || {}, outD = u.output_token_details || {};
  const cText = cachedD.text_tokens || 0, cAudio = cachedD.audio_tokens || 0;
  const fText = (inD.text_tokens || 0) - cText, fAudio = (inD.audio_tokens || 0) - cAudio;
  st.cost.voice += (fText * p.textIn + cText * p.textCached + fAudio * p.audioIn + cAudio * p.audioCached +
    (outD.text_tokens || 0) * p.textOut + (outD.audio_tokens || 0) * p.audioOut) / 1e6;
  st.cost.inTokens += u.input_tokens || 0;
  st.cost.cachedTokens += inD.cached_tokens || 0;
  renderCost();
}

function addTranscribeCost(u) {
  if (!u) return;
  if (u.type === "duration") st.cost.voice += (u.seconds / 60) * TRANSCRIBE_PRICES.perMinute;
  else {
    const d = u.input_token_details || {};
    st.cost.voice += ((d.audio_tokens || 0) * TRANSCRIBE_PRICES.audioIn + (d.text_tokens || 0) * TRANSCRIBE_PRICES.textIn +
      (u.output_tokens || 0) * TRANSCRIBE_PRICES.textOut) / 1e6;
  }
  renderCost();
}

function setTextCost(usd) {
  if (typeof usd === "number") { st.cost.text = usd; renderCost(); }
}

function renderCost() {
  const c = st.cost;
  const cache = c.inTokens ? ` · cache ${Math.round((c.cachedTokens / c.inTokens) * 100)}%` : "";
  $("#costLine").textContent = `$${(c.voice + c.text).toFixed(3)} (voice $${c.voice.toFixed(3)} + text $${c.text.toFixed(3)})${cache}`;
}

// ------------------------------------------------------------------ voice
async function startVoice(s) {
  const pc = new RTCPeerConnection();
  st.pc = pc;
  const audio = $("#remoteAudio");
  pc.ontrack = (e) => { audio.srcObject = e.streams[0]; attachMouth(e.streams[0]); };

  st.mic = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  pc.addTrack(st.mic.getTracks()[0]);

  const dc = pc.createDataChannel("oai-events");
  st.dc = dc;
  dc.onopen = () => {
    setStatus("connected · patient is greeting you", true);
    sendSystemNote(s.greeting_note);
    dc.send(JSON.stringify({ type: "response.create" }));
  };
  dc.onmessage = (m) => onRealtimeEvent(JSON.parse(m.data));

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  const r = await fetch("https://api.openai.com/v1/realtime/calls", {
    method: "POST",
    body: offer.sdp,
    headers: { Authorization: `Bearer ${s.client_secret}`, "Content-Type": "application/sdp" },
  });
  if (!r.ok) throw new Error(`Realtime call failed (${r.status}): ${await r.text()}`);
  await pc.setRemoteDescription({ type: "answer", sdp: await r.text() });
}

function onRealtimeEvent(ev) {
  switch (ev.type) {
    case "input_audio_buffer.speech_started":
      if (st.patientSpeaking) st.interruptedNext = true;
      setStatus("listening…", true);
      break;
    case "input_audio_buffer.speech_stopped":
      st.t0 = performance.now();
      setStatus("thinking…", true);
      break;
    case "input_audio_buffer.committed":
      st.pending.push({ id: ev.item_id, text: null, el: addMsg("student", "…", true) });
      break;
    case "conversation.item.input_audio_transcription.completed":
      fillStudent(ev.item_id, (ev.transcript || "").trim() || "[inaudible]");
      addTranscribeCost(ev.usage);
      break;
    case "response.done":
      addRealtimeCost(ev.response?.usage);
      break;
    case "conversation.item.input_audio_transcription.failed":
      fillStudent(ev.item_id, "[inaudible]");
      break;
    case "response.output_audio_transcript.delta":
    case "response.audio_transcript.delta":
      if (!st.patientEl) st.patientEl = addMsg("patient", "");
      setMsg(st.patientEl, st.patientEl.querySelector(".txt").textContent + ev.delta);
      break;
    case "response.output_audio_transcript.done":
    case "response.audio_transcript.done":
      finishPatient(ev.transcript || st.patientEl?.querySelector(".txt").textContent || "");
      break;
    case "output_audio_buffer.started":
      st.patientSpeaking = true;
      setStatus("patient speaking", true);
      if (st.t0 != null) { recordLatency(performance.now() - st.t0); st.t0 = null; }
      break;
    case "output_audio_buffer.stopped":
    case "output_audio_buffer.cleared":
      st.patientSpeaking = false;
      setStatus("your turn", true);
      break;
    case "error":
      banner(`Realtime error: ${ev.error?.message || JSON.stringify(ev.error)}`, "error");
      break;
  }
}

function fillStudent(id, text) {
  const item = st.pending.find((p) => p.id === id) ||
    st.turns.flatMap((t) => t.students).find((p) => p.id === id);
  if (!item) return;
  item.text = text;
  setMsg(item.el, text);
  flushTurns();
}

function finishPatient(text) {
  if (st.patientEl) setMsg(st.patientEl, text);
  st.patientEl = null;
  if (!st.pending.length) return; // the greeting, or a reply with no student turn
  st.turns.push({ students: st.pending, patient: text, interrupted: st.interruptedNext, sent: false });
  st.pending = [];
  st.interruptedNext = false;
  flushTurns();
}

function flushTurns() {
  for (const t of st.turns) {
    if (t.sent) continue;
    if (t.students.some((s) => s.text == null)) break; // keep order
    t.sent = true;
    st.queue = st.queue.then(() => sendTurn(t)).catch((e) => banner(e.message, "error"));
  }
}

async function sendTurn(t) {
  const r = await api("/api/turn", {
    session_id: st.session.session_id,
    student: t.students.map((s) => s.text).join(" "),
    patient: t.patient,
    interrupted: t.interrupted,
  });
  renderLedger(r.ledger);
  logDirector(r.audit, r.delta, r.note);
  setTextCost(r.text_cost);
  if (r.note && st.dc?.readyState === "open") sendSystemNote(r.note);
}

function sendSystemNote(text) {
  st.dc.send(JSON.stringify({
    type: "conversation.item.create",
    item: { type: "message", role: "system", content: [{ type: "input_text", text }] },
  }));
}

function sendTypedInVoice(text) {
  const id = "typed-" + Date.now();
  st.pending.push({ id, text, el: addMsg("student", text) });
  st.dc.send(JSON.stringify({
    type: "conversation.item.create",
    item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
  }));
  st.dc.send(JSON.stringify({ type: "response.create" }));
  st.t0 = performance.now();
}

// ------------------------------------------------------------------ cascade voice ("Voice+")
// Mic -> simple energy VAD -> MediaRecorder clip -> /api/cascade/turn (STT -> engine -> TTS) -> play the mp3.
const VAD = { threshold: 0.03, bargeIn: 0.09, silenceMs: 750, minSpeechMs: 350 };

function patientAudio() {
  if (!st.patAudio) {
    st.patAudio = new Audio();
    st.patAudio.addEventListener("playing", () => {
      st.playing = true;
      setStatus("patient speaking", true);
      if (st.t0 != null) { recordLatency(performance.now() - st.t0); st.t0 = null; }
    });
    st.patAudio.addEventListener("ended", () => { st.playing = false; setStatus("your turn", true); });
    try {  // lip-sync: route the TTS audio through an analyser
      st.actx = st.actx || new AudioContext();
      const an = st.actx.createAnalyser(); an.fftSize = 512;
      const src = st.actx.createMediaElementSource(st.patAudio);
      src.connect(an); an.connect(st.actx.destination);
      const buf = new Uint8Array(an.fftSize);
      const loop = () => {
        an.getByteTimeDomainData(buf);
        let sum = 0; for (const x of buf) sum += (x - 128) ** 2;
        st.avatar?.setLevel(st.playing ? Math.min(1, (Math.sqrt(sum / buf.length) / 128) * 6) : 0);
        st.lipRaf = requestAnimationFrame(loop);
      };
      loop();
    } catch (e) { console.warn("lip-sync off", e); }
  }
  return st.patAudio;
}

function playPatient(url) {
  if (!url) return;
  const a = patientAudio();
  a.src = url;  // streamed mp3: playback starts with the first chunk
  st.actx?.resume();
  a.play().catch((e) => banner(`Click anywhere to allow audio (${e.message})`));
}

function stopPatientAudio() {
  if (st.patAudio && !st.patAudio.paused) { st.patAudio.pause(); st.playing = false; }
}

async function startCascade(s) {
  addMsg("patient", s.opening_line);
  playPatient(s.audio_url);
  st.mic = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  st.actx = st.actx || new AudioContext();
  const an = st.actx.createAnalyser(); an.fftSize = 1024;
  st.actx.createMediaStreamSource(st.mic).connect(an);
  const buf = new Uint8Array(an.fftSize);
  let rec = null, chunks = [], speechStart = 0, lastVoice = 0;
  const loop = () => {
    an.getByteTimeDomainData(buf);
    let sum = 0; for (const x of buf) sum += (x - 128) ** 2;
    const rms = Math.sqrt(sum / buf.length) / 128;
    const now = performance.now();
    const micOn = st.mic?.getTracks()[0]?.enabled;
    // while the patient talks, only a clearly louder voice counts (barge-in), so the speaker's echo doesn't
    const loud = micOn && rms > (st.playing ? VAD.bargeIn : VAD.threshold);
    if (loud) {
      lastVoice = now;
      if (!rec) {
        stopPatientAudio();
        chunks = [];
        rec = new MediaRecorder(st.mic);
        rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
        rec.start();
        speechStart = now;
        setStatus("listening…", true);
      }
    } else if (rec && now - lastVoice > VAD.silenceMs) {
      const r = rec, spoken = lastVoice - speechStart;
      rec = null;
      r.onstop = () => {
        if (spoken < VAD.minSpeechMs) return setStatus("your turn", true);
        st.t0 = performance.now();
        setStatus("thinking…", true);
        const blob = new Blob(chunks, { type: r.mimeType });
        st.queue = st.queue.then(() => sendCascade({ blob })).catch((e) => banner(e.message, "error"));
      };
      r.stop();
    }
    st.cascadeRaf = requestAnimationFrame(loop);
  };
  loop();
}

const toB64 = (blob) => new Promise((res) => {
  const fr = new FileReader();
  fr.onload = () => res(String(fr.result).split(",")[1]);
  fr.readAsDataURL(blob);
});

async function sendCascade({ blob, text }) {
  const body = { session_id: st.session.session_id };
  let studentEl = null;
  if (blob) { body.audio_b64 = await toB64(blob); body.mime = blob.type || "audio/webm"; studentEl = addMsg("student", "…", true); }
  else { body.text = text; studentEl = addMsg("student", text); st.t0 = performance.now(); }
  const wait = addMsg("patient", "…", true);
  const r = await api("/api/cascade/turn", body);
  if (r.skipped) { studentEl.remove(); wait.remove(); setStatus("your turn", true); return; }
  setMsg(studentEl, r.student);
  setMsg(wait, r.reply);
  playPatient(r.audio_url);
  const t = r.timing;
  $("#latStats").title = `speech-to-text ${t.stt_s ?? "–"} s · reply ${t.reply_s} s · then streamed speech`;
  // the Director's audit lands a moment later: chart, trust, the avatar's emotion, correction notes
  const a = await api("/api/cascade/settle", { session_id: st.session.session_id });
  renderLedger(a.ledger);
  logDirector(a.audit, a.delta, a.note, r);
  setTextCost(a.text_cost);
}

// ------------------------------------------------------------------ text mode
function sendText(text) {
  // questions typed while the patient is still answering are queued, never dropped
  addMsg("student", text);
  st.queue = st.queue.then(async () => {
    const wait = addMsg("patient", "…", true);
    const t0 = performance.now();
    try {
      const r = await api("/api/chat", { session_id: st.session.session_id, text });
      setMsg(wait, r.reply);
      st.avatar?.speak(r.reply);
      recordLatency(performance.now() - t0);  // what the student felt: request to reply on screen
      const a = await api("/api/settle", { session_id: st.session.session_id });  // the Director's audit
      renderLedger(a.ledger);
      logDirector(a.audit, a.delta, a.note, r);
      setTextCost(a.text_cost);
    } catch (e) {
      setMsg(wait, "(no reply)");
      banner(e.message, "error");
    }
  });
}

// ------------------------------------------------------------------ lifecycle
async function start() {
  banner("");
  $("#transcript").innerHTML = "";
  $("#dirlog").innerHTML = "";
  $("#report").innerHTML = "";
  $("#reportWrap").hidden = true;
  st.pending = []; st.turns = []; st.latencies = []; st.lastFacts = {}; st.t0 = null; st.exams = [];
  $("#myNotes").value = "";
  window.Exam?.stop();
  st.cost = { voice: 0, text: 0, inTokens: 0, cachedTokens: 0 };
  renderCost();
  $("#latLast").textContent = "—"; $("#latStats").textContent = "p50 — · p95 — · n 0";
  $("#startBtn").disabled = true;
  setStatus("connecting…");
  try {
    const wanted = $("#stratSel").value;
    const s = await api("/api/session", {
      case_id: (st.lastCaseId = pickCase()), mode: st.mode, strategy: wanted,
      language: $("#langSel").value, voice: $("#voiceSel").value || null, advanced: st.level === "advanced",
    });
    st.session = s;
    const p = s.patient;
    $("#pName").textContent = p.name;
    $("#pMeta").textContent = `${p.age} · ${p.job}`;
    $("#stratTag").textContent = `${s.strategy} · ${s.language} · voice ${s.voice}`;
    if (s.strategy !== wanted) banner(`Voice mode runs with the ${s.strategy} supervisor; ${wanted} works in text mode and the lab.`);
    mountAvatar(s.avatar, s.patient);
    renderLedger(s.ledger);
    setTextCost(s.text_cost);
    if (st.mode === "voice") {
      await startVoice(s);
      $("#muteBtn").hidden = false;
    } else if (st.mode === "cascade") {
      await startCascade(s);
      $("#muteBtn").hidden = false;
      setStatus("Voice+ · talk when you're ready", true);
    } else {
      addMsg("patient", s.opening_line);
      st.avatar?.speak(s.opening_line);
      setStatus("text mode · type your questions", true);
    }
    $("#typeInput").disabled = false; $("#sendBtn").disabled = false;
    $("#hangBtn").hidden = false; $("#startBtn").hidden = true;
    $("#typeInput").focus();
  } catch (e) {
    banner(e.message, "error");
    setStatus("idle");
    stopMedia();
  } finally {
    $("#startBtn").disabled = false;
  }
}

function stopMedia() {
  cancelAnimationFrame(st.raf);
  cancelAnimationFrame(st.cascadeRaf);
  stopPatientAudio();
  st.avatar?.stopSpeaking();
  st.mic?.getTracks().forEach((t) => t.stop());
  st.dc?.close(); st.pc?.close();
  st.mic = st.dc = st.pc = null;
}

function hangUp() {
  stopMedia();
  window.Exam?.stop();
  setStatus("ended");
  $("#typeInput").disabled = true; $("#sendBtn").disabled = true;
  $("#hangBtn").hidden = true; $("#muteBtn").hidden = true; $("#startBtn").hidden = false;
  $("#reportWrap").hidden = false;
  $("#reportWrap").scrollIntoView({ behavior: "smooth" });
}

function toggleMute() {
  const track = st.mic?.getTracks()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  $("#muteBtn").textContent = track.enabled ? "Mute mic (M)" : "Unmute mic (M)";
  setStatus(track.enabled ? "mic on" : "mic muted", track.enabled);
}

// ------------------------------------------------------------------ feedback report
async function generateFeedback() {
  const btn = $("#feedbackBtn");
  btn.disabled = true; btn.textContent = "Writing feedback…";
  try {
    // wait for any audits still in flight
    await st.queue;
    const r = await api("/api/feedback", { session_id: st.session.session_id, latencies: st.latencies,
                                           voice_cost: st.cost.voice, diagnosis: $("#dxInput").value });
    setTextCost(r.cost_usd.text);
    renderReport(r);
    if ($("#saveProgress").checked) saveProgress(r);
  } catch (e) {
    banner(e.message, "error");
  } finally {
    btn.disabled = false; btn.textContent = "Regenerate feedback";
  }
}

// My progress: stored only in this browser, and only when the student ticks "Save to my progress".
function saveProgress(r) {
  const rec = {
    date: new Date().toISOString(), case_id: r.case.id, patient: r.case.name, specialty: r.case.specialty,
    advanced: r.case.advanced, overall: r.overall_score, scores: r.scores,
    failed: r.rubric.filter((x) => !x.passed).map((x) => `${x.id} ${x.criterion}`),
    missed_checklist: r.case_checklist.filter((x) => !x.done).map((x) => x.item),
    red_flags_missed: r.coverage.red_flags_missed, diagnosis: r.diagnosis.verdict,
    next_time: r.next_time.slice(0, 2),
  };
  try {
    const all = JSON.parse(localStorage.getItem("vip-progress") || "[]");
    all.push(rec);
    localStorage.setItem("vip-progress", JSON.stringify(all.slice(-100)));
    banner(`Saved to My progress (${all.length} session${all.length > 1 ? "s" : ""} on this device).`);
  } catch (e) { banner("Could not save progress: " + e.message, "error"); }
}

function sparkline(values) {
  if (values.length < 2) return "";
  const w = 300, h = 60, n = values.length - 1;
  const pts = values.map((v, i) => `${(i / n) * w},${h - 4 - (v / 5) * (h - 8)}`);
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    <line x1="0" x2="${w}" y1="${h - 4 - 0.8 * (h - 8)}" y2="${h - 4 - 0.8 * (h - 8)}" stroke-dasharray="3 3"/>
    <path d="M${pts.join(" L")}"/></svg>`;
}

function renderReport(r) {
  const c = r.coverage, m = r.communication, q = r.patient_quality, l = r.latency_ms;
  const li = (arr) => arr.length ? `<ul>${arr.map((x) => `<li>${x}</li>`).join("")}</ul>` : '<p class="muted">None</p>';
  const hist = Object.entries(r.history).map(([k, v]) =>
    `<tr><td>${esc(k.replaceAll("_", " "))}</td><td>${esc(v)}</td></tr>`).join("");
  const d = r.diagnosis, sc = r.scores || {};
  const verdictClass = { correct: "pass", partly: "partly", incorrect: "fail", "not given": "fail" }[d.verdict];
  $("#report").innerHTML = `
  <div class="rgrid top-grid">
    <div class="rbox dx-box ${verdictClass}"><h3>Diagnosis</h3>
      <p class="verdict">${esc(d.verdict === "partly" ? "partly right" : d.verdict)}</p>
      <p><span class="muted">You:</span> ${esc(d.student || "—")}<br><span class="muted">Case:</span> <b>${esc(d.expected?.main || "")}</b>
      ${d.expected?.differentials?.length ? `<br><span class="muted">Differentials:</span> ${esc(d.expected.differentials.join(", "))}` : ""}</p>
      <p class="small">${esc(d.comment)}</p></div>
    <div class="rbox"><h3>OSCE score</h3>
      <div class="score"><b>${r.overall_score}</b><span>/ 10</span></div>
      <div class="bars" style="margin-top:.6rem">
        <div class="bar-row"><span>Communication</span><div class="bar-track"><div class="bar-fill" style="width:${sc.communication ?? 0}%"></div></div><span class="num">${sc.communication ?? "—"}%</span></div>
        <div class="bar-row"><span>Case content</span><div class="bar-track"><div class="bar-fill" style="width:${sc.content ?? 0}%"></div></div><span class="num">${sc.content ?? "—"}%</span></div>
      </div>
      <p class="muted small">Communication: the same 12 criteria for every patient. Case content: this patient's own checklist.</p></div>
  </div>
  ${r.case_checklist.length ? `<div class="rbox" style="margin:1rem 0"><h3>Case checklist <span class="muted small">· specific to ${esc(r.case.name)}</span></h3>
    <table class="hist rubric">${r.case_checklist.map((x) => `<tr class="${x.done ? "pass" : "fail"}"><td>${x.done ? "✓" : "✗"}</td>
      <td><b>${esc(x.item)}</b><br><span class="muted">${esc(x.comment)}</span></td></tr>`).join("")}</table></div>` : ""}
  <div class="rgrid">
    <div class="rbox"><h3>Coverage</h3>
      <div class="big">${c.found} / ${c.total}</div><p class="muted">facts uncovered</p>
      <b>Red flags missed</b>${li(c.red_flags_missed.map(esc))}
      <b>Vague answers you accepted</b>${li(c.surface_accepted.map((s) => `“${esc(s.said)}” (truth: ${esc(s.truth)})`))}
    </div>
    <div class="rbox"><h3>Communication</h3>
      <p>Open : closed questions <b>${m.open_questions} : ${m.closed_questions}</b><br>
      Empathy statements <b>${m.empathy}</b> · Summaries <b>${m.summaries}</b><br>
      Interruptions <b>${m.interruptions}</b> · Your talk share <b>${Math.round(m.student_talk_share * 100)}%</b><br>
      Jargon used <b>${m.jargon_terms.length ? esc(m.jargon_terms.join(", ")) : "none"}</b></p>
      <b>Trust over the interview</b> (dashed line = trust 4, where hidden worries unlock)${sparkline(m.trust_history)}
    </div>
    <div class="rbox"><h3>Next time</h3>${li(r.next_time.map(esc))}<h3>What went well</h3>${li(r.strengths.map(esc))}</div>
    <div class="rbox"><h3>Patient quality (for the team)</h3>
      <p>Leaks <b>${q.leaks.length}</b> · Inventions <b>${q.inventions.length}</b> · Contradictions <b>${q.contradictions.length}</b><br>
      Patient jargon <b>${q.patient_jargon.length}</b> · Out of character <b>${q.out_of_character}</b><br>
      Latency p50 <b>${l.p50 ?? "—"} ms</b> · p95 <b>${l.p95 ?? "—"} ms</b> · n ${l.n}<br>
      Session cost ≈ <b>$${r.cost_usd.total.toFixed(3)}</b> (voice $${r.cost_usd.voice.toFixed(3)}, text $${r.cost_usd.text.toFixed(3)})</p>
      ${q.inventions.length ? `<b>Inventions</b>${li(q.inventions.map(esc))}` : ""}
      ${q.contradictions.length ? `<b>Contradictions</b>${li(q.contradictions.map(esc))}` : ""}
    </div>
  </div>
  <div class="rbox" style="margin-top:1rem"><div class="rubric-head"><h3>Communication rubric <span class="muted small">· same for every patient</span></h3></div>
    <table class="hist rubric">${r.rubric.map((x) => `<tr class="${x.passed ? "pass" : "fail"}">
      <td>${x.passed ? "✓" : "✗"} ${esc(x.id)}</td><td><b>${esc(x.criterion)}</b><br><span class="muted">${esc(x.comment)}</span></td></tr>`).join("")}</table>
    <p class="muted">Supervisor used: ${esc(r.strategy)}</p></div>
  <div class="rbox" style="margin-top:1rem"><h3>Auto-generated history</h3><table class="hist">${hist}</table></div>`;
}

// ------------------------------------------------------------------ init
async function init() {
  try {
    const h = await api("/api/health");
    if (!h.has_key) banner("No OpenAI key on the server. Copy .env.example to .env, add OPENAI_API_KEY, restart the server.");
    const [cases, o] = await Promise.all([api("/api/cases"), api("/api/options")]);
    st.options = o;
    st.cases = cases;
    $("#rotSel").innerHTML += o.specialties.filter((sp) => cases.some((c) => c.specialty === sp))
      .map((sp) => `<option value="${esc(sp)}">${esc(sp[0].toUpperCase() + sp.slice(1))}</option>`).join("");
    fillPatients();
    $("#langSel").innerHTML = Object.entries(o.languages).map(([k, v]) =>
      `<option value="${k}">${k === "auto" ? "Auto (follow student)" : esc(v)}</option>`).join("");
    $("#voiceSel").innerHTML += o.voices.map((v) => `<option value="${v}">${v}</option>`).join("");
    $("#stratSel").innerHTML = Object.entries(o.strategies).map(([k, v]) =>
      `<option value="${k}" ${k === "director" ? "selected" : ""}>${esc(k)}: ${esc(v)}</option>`).join("");
    const wanted = new URLSearchParams(location.search).get("case");
    if (wanted && cases.some((c) => c.id === wanted)) $("#caseSel").value = wanted;
    if (cases.length) showPatient($("#caseSel").value);
  } catch (e) { banner(e.message, "error"); }
  $("#caseSel").addEventListener("change", () => { if (!st.pc) showPatient($("#caseSel").value); });
  $("#rotSel").addEventListener("change", () => { if (!st.pc) { fillPatients(); showPatient($("#caseSel").value); } });

  let xray = false;  // the case chart gives the case away: team view only
  try { xray = localStorage.getItem("vip-xray") === "1"; } catch (_) {}
  $("#xray").checked = xray;
  document.body.classList.toggle("xray-off", !xray);
  $("#xray").addEventListener("change", (e) => {
    document.body.classList.toggle("xray-off", !e.target.checked);
    try { localStorage.setItem("vip-xray", e.target.checked ? "1" : "0"); } catch (_) {}
  });

  document.querySelectorAll(".seg button[data-mode]").forEach((b) => b.addEventListener("click", () => {
    if (st.pc || (st.session && !$("#hangBtn").hidden)) return; // don't switch mid-interview
    st.mode = b.dataset.mode;
    document.querySelectorAll(".seg button[data-mode]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  }));
  document.querySelectorAll("#levelSeg button").forEach((b) => b.addEventListener("click", () => {
    if (st.session && !$("#hangBtn").hidden) return;  // don't switch mid-interview
    setLevel(b.dataset.level);
  }));
  window.Exam.mount($("#exam"), examine);
  $("#autoNotes").addEventListener("change", (e) => {
    $("#autoNotesBox").hidden = !e.target.checked;
    try { localStorage.setItem("vip-autonotes", e.target.checked ? "1" : "0"); } catch (_) {}
  });
  try { if (localStorage.getItem("vip-autonotes") === "0") { $("#autoNotes").checked = false; $("#autoNotesBox").hidden = true; } } catch (_) {}
  $("#startBtn").addEventListener("click", start);
  $("#hangBtn").addEventListener("click", hangUp);
  $("#muteBtn").addEventListener("click", toggleMute);
  $("#feedbackBtn").addEventListener("click", generateFeedback);
  $("#typeForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = $("#typeInput").value.trim();
    if (!text || !st.session) return;
    $("#typeInput").value = "";
    if (st.mode === "voice" && st.dc?.readyState === "open") sendTypedInVoice(text);
    else if (st.mode === "cascade") st.queue = st.queue.then(() => sendCascade({ text })).catch((e) => banner(e.message, "error"));
    else if (st.mode === "text") sendText(text);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key.toLowerCase() === "m" && document.activeElement !== $("#typeInput")) toggleMute();
  });
}

init();
