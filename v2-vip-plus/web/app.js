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

// "history" (index.html) or "bad_news" (bad-news.html). Pages leave out the panels they do not use, so a missing
// element becomes a detached stub instead of an error.
const TASK = document.body.dataset.task || "history";
const $ = (s) => document.querySelector(s) || document.createElement("div");
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const st = {
  mode: "voice",
  session: null,
  pc: null, dc: null, mic: null,
  pending: [],          // student items not yet paired with a patient reply: {id, text, el}
  turns: [],            // {students: [...], patient, interrupted, sent}
  patientSpeaking: false,
  interruptedNext: false,
  t0: null,
  latencies: [],
  queue: Promise.resolve(),
  lastFacts: {},
  raf: 0,
  cost: { voice: 0, text: 0, inTokens: 0, cachedTokens: 0 },
  reply: null,          // the patient reply being spoken (realtime voice)
  audioStart: null,
  wps: 2.6,             // speaking rate in words per second, learned per session
  avatar: null,
  options: null,
  level: "base",
  exams: [],            // examinations done this interview (advanced level)
  lastLedger: null,
  hints: [],            // hint texts shown this interview
  timer: null,          // {limit (s), start (ms), id}
};

// ------------------------------------------------------------------ OSCE timer
const fmt = (s) => `${Math.floor(Math.abs(s) / 60)}:${String(Math.floor(Math.abs(s) % 60)).padStart(2, "0")}`;

function startTimer() {
  stopTimer();
  const min = +$("#timerSel").value;
  st.timer = { limit: min * 60, start: Date.now(), used: 0, warned: false, over: false };
  $("#timer").hidden = !min;
  if (!min) return;
  const tick = () => {
    const t = st.timer, used = (Date.now() - t.start) / 1000, left = t.limit - used;
    t.used = used;
    $("#timer").textContent = left >= 0 ? `⏱ ${fmt(left)}` : `⏱ +${fmt(left)}`;
    $("#timer").className = "chip timer" + (left < 0 ? " over" : left <= 60 ? " last" : left <= 120 ? " soon" : "");
    if (left <= 60 && !t.warned) { t.warned = true; banner("One minute left: summarise, ask if they have questions and close."); }
    if (left <= 0 && !t.over) { t.over = true; banner("Time is up. Finish your sentence and hang up.", "error"); }
  };
  tick();
  st.timer.id = setInterval(tick, 500);
}

function stopTimer() {
  if (st.timer?.id) clearInterval(st.timer.id);
  if (st.timer) st.timer.id = null;
}

// ------------------------------------------------------------------ hints
// Generic nudges from what is still uncovered. They name a topic, never a fact, so they do not give the case away.
const HINTS = [
  ["hpi", "Explore the main complaint more: when it started, what it feels like, what makes it better or worse, how bad it is."],
  ["pmh", "You have not asked about past illnesses or operations yet."],
  ["meds", "Ask about medication: what they take, how regularly, and any allergies."],
  ["social", "Ask about smoking and alcohol (with amounts), work and home."],
  ["family", "Ask about illnesses in the family."],
  ["ice", "Ask what the patient thinks is going on, what worries them and what they hope for today."],
];

function nextHint() {
  const facts = st.lastLedger?.facts || [];
  const seen = (sec) => facts.some((f) => f.section === sec && (f.state === "on" || f.state === "surface"));
  const vague = facts.find((f) => f.state === "surface" && !f.concealed);
  if (vague && !st.hints.some((h) => h.includes(vague.surface)))
    return `The patient said “${vague.surface}”. That is vague: ask for the specifics.`;
  const hpi = facts.filter((f) => f.section === "hpi");
  for (const [sec, text] of HINTS) {
    if (sec === "hpi" ? hpi.length && hpi.filter((f) => f.state === "on").length < hpi.length / 2 : !seen(sec)) {
      if (!st.hints.includes(text)) return text;
    }
  }
  return "You have covered the main areas. Summarise what you heard and ask if there is anything else.";
}

function showHint() {
  if (!st.session) return;
  const h = nextHint();
  st.hints.push(h);
  const el = document.createElement("div");
  el.className = "msg hint";
  el.innerHTML = `<span class="who">Hint ${st.hints.length}</span><span class="txt">${esc(h)}</span>`;
  $("#transcript").appendChild(el);
  $("#transcript").scrollTop = $("#transcript").scrollHeight;
}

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
    else if (f.state === "surface") text = `Said “${esc(f.surface)}”. ${f.concealed ? "Not true (hidden)." : "Truth not uncovered yet."}`;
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
    // a concealed fact's cover story is noted as said, with no hint that it is false
    g.items.push(f.state === "on" ? esc(f.label) : f.concealed ? `said “${esc(f.surface)}”`
      : `<span class="vague">said “${esc(f.surface)}” (not quantified yet)</span>`);
  }
  if (st.exams.length) groups.push({ title: "Examination & tests", items: st.exams.map((e) => `<b>${esc(e.name)}:</b> ${esc(e.summary)}`) });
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
    st.avatar?.speak(r.reaction);
  } else if (r.note && st.dc?.readyState === "open") {
    sendSystemNote(r.note);  // the patient knows what happened; it only answers when it hurts
    if (r.respond) st.dc.send(JSON.stringify({ type: "response.create" }));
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
  (audit.spikes_steps || []).forEach(markStep);
  const parts = [`act: ${audit.student_act}`, ...(audit.spikes_steps ? [`step: ${audit.spikes_steps.join(" + ")}`] : []),
                 ...(audit.false_reassurance ? ["FALSE REASSURANCE"] : []), ...(audit.info_dump ? ["TOO MUCH AT ONCE"] : []), `trust ${delta.trust_delta >= 0 ? "+" : ""}${delta.trust_delta}`];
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

// ------------------------------------------------------------------ breaking bad news
function markStep(step) {
  document.querySelector(`#spikes li[data-step="${step}"]`)?.classList.add("done");
}

function renderBrief(c) {
  const bn = c.bad_news;
  if (!bn) return;
  $("#brief").innerHTML = `<h3>Before you go in</h3><p class="setting">${esc(bn.setting)}</p>
    <div class="results">${bn.results.map((r) => `<div class="result-doc"><b>${esc(r.name)}</b>${esc(r.text)}</div>`).join("")}</div>`;
}

// ------------------------------------------------------------------ patient records
function renderRecords(list) {
  $("#recordsCard").hidden = !list?.length;
  $("#records").innerHTML = (list || []).map((r, i) => `<details class="record" data-i="${i}">
    <summary><span>${esc(r.title)}</span><small class="muted">${esc(r.date)}</small></summary><p class="small">…</p></details>`).join("");
  document.querySelectorAll("#records details").forEach((d) => d.addEventListener("toggle", async () => {
    if (!d.open || d.dataset.loaded) return;
    try {
      const r = await api("/api/records", { session_id: st.session.session_id, index: +d.dataset.i });
      d.querySelector("p").textContent = r.text;
      d.dataset.loaded = "1";
    } catch (e) { banner(e.message, "error"); }
  }));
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
  if (caseId === RANDOM) { $("#brief").innerHTML = '<p class="muted small">The results appear when you go in.</p>'; return showMystery(); }
  try {
    const c = await api(`/api/cases/${encodeURIComponent(caseId)}`);
    mountAvatar(c.avatar, c.patient);
    if (TASK === "bad_news") renderBrief(c);
    $("#pName").textContent = c.patient.name;
    $("#pMeta").textContent = `${c.patient.age} years`;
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

  pc.addTrack(st.mic.getTracks()[0]);  // the mic was opened in start(), right on the click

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
      if (st.patientSpeaking) { st.interruptedNext = true; interruptReply(); }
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
      // no audio ever played (e.g. an error): show the text so nothing is lost
      if (st.reply && !st.reply.audioStart && !st.reply.finalized) finalizeReply(false);
      break;
    case "conversation.item.input_audio_transcription.failed":
      fillStudent(ev.item_id, "[inaudible]");
      break;
    case "response.output_audio_transcript.delta":
    case "response.audio_transcript.delta":
      replyFor(ev.item_id).text += ev.delta;  // shown word by word in step with the voice (revealLoop)
      break;
    case "response.output_audio_transcript.done":
    case "response.audio_transcript.done":
      if (ev.transcript && st.reply && st.reply.itemId === ev.item_id && !st.reply.finalized) st.reply.text = ev.transcript;
      if (st.reply?.itemId === ev.item_id) st.reply.done = true;
      break;
    case "output_audio_buffer.started":
      st.patientSpeaking = true;
      st.audioStart = performance.now();
      if (st.reply && !st.reply.audioStart) st.reply.audioStart = st.audioStart;
      setStatus("patient speaking", true);
      if (st.t0 != null) { recordLatency(performance.now() - st.t0); st.t0 = null; }
      break;
    case "output_audio_buffer.stopped":
      st.patientSpeaking = false;
      if (st.reply && !st.reply.finalized) finalizeReply(false);  // finished talking: show everything
      setStatus("your turn", true);
      break;
    case "output_audio_buffer.cleared":
      st.patientSpeaking = false;
      if (st.reply && !st.reply.finalized) finalizeReply(true);   // cut off: keep what was said
      setStatus("your turn", true);
      break;
    case "error":
      if (/truncat/i.test(ev.error?.message || "")) break;  // the server had already trimmed the reply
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

// ------------------------------------------------------------------ patient replies in step with the voice
// The realtime model sends the reply's text much faster than it speaks it. Showing it all at once would put
// words on screen the student never heard (and that vanish when they interrupt). So the text is revealed
// word by word at the voice's speaking rate, and an interruption keeps only what was actually said.
function replyFor(itemId) {
  if (!st.reply || st.reply.itemId !== itemId) {
    st.reply = { itemId, text: "", audioStart: st.patientSpeaking ? st.audioStart : null, finalized: false,
                 el: addMsg("patient", "…", true) };
    revealLoop();
  }
  return st.reply;
}

function spokenWords(r, now = performance.now()) {
  const words = r.text.trim().split(/\s+/).filter(Boolean);
  if (!r.audioStart) return [];
  return words.slice(0, Math.min(words.length, Math.floor(((now - r.audioStart) / 1000) * st.wps) + 1));
}

function revealLoop() {
  const r = st.reply;
  if (!r || r.finalized) return;
  const shown = spokenWords(r);
  if (shown.length) setMsg(r.el, shown.join(" "), false);
  st.revealTimer = setTimeout(revealLoop, 120);
}

function interruptReply() {
  const r = st.reply;
  if (!r || r.finalized || !r.audioStart) return;
  const heardMs = Math.max(0, Math.round(performance.now() - r.audioStart));
  // tell the model what the student actually heard, so it can say the rest later if it still matters
  st.dc?.send(JSON.stringify({ type: "conversation.item.truncate", item_id: r.itemId, content_index: 0, audio_end_ms: heardMs }));
  finalizeReply(true);
}

function finalizeReply(interrupted) {
  const r = st.reply;
  if (!r || r.finalized) return;
  r.finalized = true;
  clearTimeout(st.revealTimer);
  const all = r.text.trim();
  let said = all;
  if (interrupted) {
    said = spokenWords(r).join(" ");
    setMsg(r.el, said ? `${said} —` : "—", false);
    r.el.classList.add("cut");
  } else {
    setMsg(r.el, all || "…", false);
    if (r.audioStart) {  // learn this voice's speaking rate from replies that played to the end
      const secs = (performance.now() - r.audioStart) / 1000, n = all.split(/\s+/).length;
      if (secs > 1.5 && n > 3) st.wps = Math.min(4, Math.max(1.6, 0.7 * st.wps + 0.3 * (n / secs)));
    }
  }
  finishPatient(said);
}

function finishPatient(text) {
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
  $("#presentInput").value = ""; $("#presentReport").innerHTML = ""; $("#presentBtn").textContent = "Check my presentation";
  document.querySelectorAll("#spikes li").forEach((li) => li.classList.toggle("done", false));
  renderRecords([]);
  st.pending = []; st.turns = []; st.latencies = []; st.lastFacts = {}; st.t0 = null; st.exams = []; st.hints = [];
  st.reply = null; st.audioStart = null; st.patientSpeaking = false;
  $("#myNotes").value = "";
  window.Exam?.stop();
  st.cost = { voice: 0, text: 0, inTokens: 0, cachedTokens: 0 };
  renderCost();
  $("#latLast").textContent = "—"; $("#latStats").textContent = "p50 — · p95 — · n 0";
  $("#startBtn").disabled = true;
  setStatus("connecting…");
  if (st.mode === "voice") {
    // Ask for the microphone first, directly on the click: phones (iOS Safari especially) refuse it after
    // an await, and a refused mic should not cost a voice session.
    $("#remoteAudio").play().catch(() => {});  // unlock audio playback while we still have the user gesture
    try {
      st.mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (e) {
      $("#startBtn").disabled = false;
      setStatus("idle");
      micHelp(e);
      return;
    }
  }
  try {
    const s = await api("/api/session", {
      random: $("#caseSel").value === RANDOM,
      case_id: (st.lastCaseId = pickCase()), mode: st.mode,
      language: $("#langSel").value, voice: $("#voiceSel").value || null, advanced: st.level === "advanced",
      task: TASK,
    });
    if (s.bad_news) renderBrief(s);
    st.session = s;
    const p = s.patient;
    $("#pName").textContent = p.name;
    $("#pMeta").textContent = `${p.age} years`;
    $("#stratTag").textContent = `${s.language} · ${st.options.voice_labels[s.voice] || s.voice}`;
    mountAvatar(s.avatar, s.patient);
    renderLedger(s.ledger);
    renderRecords(s.records);
    setTextCost(s.text_cost);
    if (st.mode === "voice") {
      await startVoice(s);
      $("#muteBtn").hidden = false;
    } else {
      addMsg("patient", s.opening_line);
      st.avatar?.speak(s.opening_line);
      setStatus("text mode · type your questions", true);
    }
    $("#typeInput").disabled = false; $("#sendBtn").disabled = false; $("#hintBtn").disabled = false;
    startTimer();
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

function micHelp(e) {
  const inApp = /Instagram|FBAN|FBAV|WhatsApp|Line\/|Discord|LinkedIn|Twitter/i.test(navigator.userAgent);
  const why = !window.isSecureContext ? "This page is not on https, so the browser blocks the microphone."
    : inApp ? "This link opened inside an app, which blocks the microphone. Open it in Safari or Chrome instead."
    : e?.name === "NotFoundError" ? "No microphone was found."
    : "The microphone was blocked. Allow it for this site (tap the lock / aA icon next to the address → Microphone → Allow) and press Start again.";
  const b = $("#banner");
  b.hidden = false; b.className = "banner error";
  b.innerHTML = `${esc(why)} <button type="button" id="toText">Use Text mode instead</button>`;
  $("#toText").addEventListener("click", () => {
    document.querySelector('.seg button[data-mode="text"]').click();
    banner("Text mode: press Start and type your questions.");
  });
}

function stopMedia() {
  if (st.reply && !st.reply.finalized) finalizeReply(st.patientSpeaking);  // hung up mid-sentence
  clearTimeout(st.revealTimer);
  cancelAnimationFrame(st.raf);
  st.avatar?.stopSpeaking();
  st.mic?.getTracks().forEach((t) => t.stop());
  st.dc?.close(); st.pc?.close();
  st.mic = st.dc = st.pc = null;
}

function hangUp() {
  stopMedia();
  window.Exam?.stop();
  setStatus("ended");
  $("#typeInput").disabled = true; $("#sendBtn").disabled = true; $("#hintBtn").disabled = true;
  stopTimer();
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
                                           voice_cost: st.cost.voice, diagnosis: $("#dxOn").checked ? $("#dxInput").value : null });
    setTextCost(r.cost_usd.text);
    if (TASK === "bad_news") { renderBadNewsReport(r); return; }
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
    red_flags_missed: r.coverage.red_flags_missed, diagnosis: r.diagnosis ? r.diagnosis.verdict : "skipped",
    next_time: r.next_time.slice(0, 2),
    hints: st.hints.length, minutes: st.timer?.limit ? Math.round(st.timer.used / 6) / 10 : null,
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

function station() {
  const t = st.timer, parts = [];
  if (t?.limit) parts.push(`Time ${fmt(t.used)} of ${fmt(t.limit)}${t.used > t.limit ? ` <b class="warn">(+${fmt(t.used - t.limit)} over)</b>` : ""}`);
  if (st.hints.length) parts.push(`${st.hints.length} hint${st.hints.length > 1 ? "s" : ""} used`);
  return parts.length ? `<p class="small station">${parts.join(" · ")}</p>` : "";
}

function renderReport(r) {
  const c = r.coverage, m = r.communication, q = r.patient_quality, l = r.latency_ms, sc = r.scores || {};
  const li = (arr) => arr.length ? `<ul>${arr.map((x) => `<li>${x}</li>`).join("")}</ul>` : '<p class="muted small">None</p>';
  const bar = (label, v) => `<div class="bar-row"><span>${label}</span><div class="bar-track"><div class="bar-fill" style="width:${v ?? 0}%"></div></div><span class="num">${v ?? "—"}%</span></div>`;
  const band = r.overall_score >= 7 ? ["Good", "pass"] : r.overall_score >= 5 ? ["Borderline pass", "partly"] : ["Not there yet", "fail"];
  // a criteria list: missed items first and open, passed items folded away
  const crit = (rows, ok, label, text, extra = "") => {
    const miss = rows.filter((x) => !ok(x)), hit = rows.filter(ok);
    const row = (x) => `<li class="${ok(x) ? "pass" : "fail"}"><span class="mark">${ok(x) ? "✓" : "✗"}</span>
      <div><b>${esc(label(x))}</b><span class="muted small">${esc(text(x))}</span></div></li>`;
    return `${extra}<ul class="crit">${miss.map(row).join("")}</ul>
      ${hit.length ? `<details class="fold"><summary>${hit.length} done well</summary><ul class="crit">${hit.map(row).join("")}</ul></details>` : ""}`;
  };
  const d = r.diagnosis;
  const dx = d ? (() => {
    const cls = { correct: "pass", partly: "partly", incorrect: "fail", "not given": "fail" }[d.verdict];
    return `<div class="rbox dx-box ${cls}"><h3>Your diagnosis</h3>
      <p class="verdict">${esc(d.verdict === "partly" ? "partly right" : d.verdict)}</p>
      <p><span class="muted">You:</span> ${esc(d.student || "—")}<br><span class="muted">Case:</span> <b>${esc(d.expected?.main || "")}</b>
      ${d.expected?.differentials?.length ? `<br><span class="muted">Differentials:</span> ${esc(d.expected.differentials.join(", "))}` : ""}</p>
      <p class="small">${esc(d.comment)}</p></div>`;
  })() : "";
  const hist = Object.entries(r.history).map(([k, v]) =>
    `<tr class="${v === "not covered" ? "nc" : ""}"><td>${esc(k.replaceAll("_", " "))}</td><td>${esc(v)}</td></tr>`).join("");
  const nCase = r.case_checklist.length, nCaseOk = r.case_checklist.filter((x) => x.done).length;
  const nCom = r.rubric.length, nComOk = r.rubric.filter((x) => x.passed).length;

  $("#report").innerHTML = `
  <div class="fb-top">
    <div class="rbox fb-score ${band[1]}">
      <div class="score"><b>${r.overall_score}</b><span>/ 10</span></div>
      <p class="band">${band[0]}</p>
      ${bar("History content", sc.content)}${bar("Communication", sc.communication)}
      ${station()}
      <p class="muted small">${c.found} of ${c.total} facts uncovered${c.red_flags_missed.length ? ` · <b class="warn">${c.red_flags_missed.length} red flag${c.red_flags_missed.length > 1 ? "s" : ""} missed</b>` : " · all red flags found"}</p>
    </div>
    <div class="rbox fb-next"><h3>Work on next time</h3>
      <ol>${r.next_time.map((x) => `<li>${esc(x)}</li>`).join("")}</ol></div>
    <div class="rbox fb-good"><h3>What went well</h3>${li(r.strengths.map(esc))}</div>
  </div>
  ${dx}
  <div class="rgrid fb-lists">
    ${nCase ? `<div class="rbox"><h3>History checklist for ${esc(r.case.name)} <span class="count">${nCaseOk}/${nCase}</span></h3>
      <p class="muted small">What an examiner expects you to ask this patient.</p>
      ${crit(r.case_checklist, (x) => x.done, (x) => x.item, (x) => x.comment)}</div>` : ""}
    <div class="rbox"><h3>Communication <span class="count">${nComOk}/${nCom}</span></h3>
      <p class="muted small">The same criteria for every patient.</p>
      ${crit(r.rubric, (x) => x.passed, (x) => x.criterion, (x) => x.comment)}</div>
  </div>
  <div class="rgrid" style="margin-top:1rem">
    <div class="rbox"><h3>What the patient told you</h3>
      <b class="small">Red flags missed</b>${li(c.red_flags_missed.map(esc))}
      <b class="small">Vague answers you accepted</b>${li(c.surface_accepted.filter((s) => !s.concealed).map((s) => `“${esc(s.said)}” <span class="muted">(really: ${esc(s.truth)})</span>`))}
      ${c.surface_accepted.some((s) => s.concealed) ? `<b class="small">What the patient hid from you</b>${li(c.surface_accepted.filter((s) => s.concealed).map((s) => `“${esc(s.said)}” <span class="muted">(really: ${esc(s.truth)})</span>`))}` : ""}
      <details class="fold"><summary>Your history, as charted from the conversation</summary><table class="hist">${hist}</table></details>
    </div>
    <div class="rbox"><h3>How you talked</h3>
      <div class="stats-mini">
        <div><b>${m.open_questions}:${m.closed_questions}</b><span>open : closed</span></div>
        <div><b>${m.empathy}</b><span>empathy</span></div>
        <div><b>${m.summaries}</b><span>summaries</span></div>
        <div><b>${Math.round(m.student_talk_share * 100)}%</b><span>you talked</span></div>
      </div>
      <p class="small">Jargon: <b>${m.jargon_terms.length ? esc(m.jargon_terms.join(", ")) : "none"}</b> · Interruptions: <b>${m.interruptions}</b></p>
      <b class="small">Rapport over the interview</b> <span class="muted small">(dashed line: private worries unlock)</span>${sparkline(m.trust_history)}
    </div>
  </div>
  <div class="rbox xray-only" style="margin-top:1rem"><h3>Patient quality <span class="tag">team</span></h3>
    <p>Leaks <b>${q.leaks.length}</b> · Inventions <b>${q.inventions.length}</b> · Contradictions <b>${q.contradictions.length}</b> ·
    Patient jargon <b>${q.patient_jargon.length}</b> · Out of character <b>${q.out_of_character}</b><br>
    Latency p50 <b>${l.p50 ?? "—"} ms</b> · p95 <b>${l.p95 ?? "—"} ms</b> · n ${l.n} ·
    Session cost ≈ <b>$${r.cost_usd.total.toFixed(3)}</b> (voice $${r.cost_usd.voice.toFixed(3)}, text $${r.cost_usd.text.toFixed(3)})</p>
    ${q.inventions.length ? `<b>Inventions</b>${li(q.inventions.map(esc))}` : ""}
    ${q.contradictions.length ? `<b>Contradictions</b>${li(q.contradictions.map(esc))}` : ""}
  </div>
  <details class="fold sources"><summary>Where do these criteria come from?</summary>
    <p class="small">Like an OSCE station: a <b>case-specific checklist</b> (what to ask this patient) plus <b>communication criteria</b>
    that are the same for every patient. The communication criteria follow the Calgary-Cambridge guide (Kurtz &amp; Silverman 1996)
    and the Kalamazoo consensus statement (Makoul 2001); ideas, concerns and expectations follow Pendleton; the OSCE format follows
    Harden &amp; Gleeson (1979) and AMEE Guide 81 (Khan et al. 2013). Case checklists, diagnoses and findings were written with an AI
    model and still need review by a physician. Full list: <code>docs/assessment-references.md</code>.</p></details>`;
}

function renderBadNewsReport(r) {
  const m = r.communication;
  const band = r.overall_score >= 7 ? ["Good", "pass"] : r.overall_score >= 5 ? ["Borderline pass", "partly"] : ["Not there yet", "fail"];
  const nOk = r.rubric.filter((x) => x.passed).length, nCase = r.case_checklist.filter((x) => x.done).length;
  const rows = (arr, ok, label) => `<ul class="crit">${arr.map((x) => `<li class="${ok(x) ? "pass" : "fail"}"><span class="mark">${ok(x) ? "✓" : "✗"}</span>
      <div><b>${esc(label(x))}</b><span class="muted small">${esc(x.comment)}</span></div></li>`).join("")}</ul>`;
  const NAMES = { setting: "Setting", perception: "Perception", invitation: "Invitation", warning_shot: "Warning shot",
                  news: "News", emotions: "Emotions", strategy: "Strategy", summary: "Summary" };
  const path = r.steps.filter((x, i, a) => x !== "other" && x !== a[i - 1]);
  const b = r.better_line || {};
  $("#report").innerHTML = `
  <div class="fb-top">
    <div class="rbox fb-score ${band[1]}">
      <div class="score"><b>${r.overall_score}</b><span>/ 10</span></div>
      <p class="band">${band[0]}</p>
      <p class="muted small">SPIKES ${nOk}/${r.rubric.length} · case points ${nCase}/${r.case_checklist.length} · trust at the end ${m.final_trust}/5</p>
    </div>
    <div class="rbox fb-next"><h3>Work on next time</h3><ol>${r.next_time.map((x) => `<li>${esc(x)}</li>`).join("")}</ol></div>
    <div class="rbox fb-good"><h3>What went well</h3><ul>${r.strengths.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      ${r.best_moment ? `<p class="small"><span class="muted">Your best line:</span> <q>${esc(r.best_moment)}</q></p>` : ""}</div>
  </div>
  <div class="rbox" style="margin-bottom:1rem"><h3>Your path through the conversation</h3>
    <div class="path">${path.length ? path.map((x, i) => `${i ? "<i>→</i>" : ""}<span class="${x === "news" ? "k" : ""}">${esc(NAMES[x] || x)}</span>`).join("") : '<span class="muted small">—</span>'}</div>
    <p class="muted small">SPIKES order: Setting → Perception → Invitation → Warning shot → News → Emotions → Strategy → Summary.</p>
    ${b.you_said ? `<div class="better"><span class="small"><span class="muted">You said:</span> <q>${esc(b.you_said)}</q></span>
      <span class="small"><span class="muted">Try:</span> <q>${esc(b.try)}</q></span></div>` : ""}
  </div>
  <div class="rgrid fb-lists">
    <div class="rbox"><h3>SPIKES <span class="count">${nOk}/${r.rubric.length}</span></h3>${rows(r.rubric, (x) => x.passed, (x) => x.criterion)}</div>
    <div class="rbox"><h3>For ${esc(r.case.name)} <span class="count">${nCase}/${r.case_checklist.length}</span></h3>
      ${rows(r.case_checklist, (x) => x.done, (x) => x.item)}
      <b class="small">Trust over the conversation</b>${sparkline(m.trust_history)}
      <p class="small">Jargon: <b>${m.jargon_terms.length ? esc(m.jargon_terms.join(", ")) : "none"}</b> · Interruptions: <b>${m.interruptions}</b></p>
    </div>
  </div>
  <details class="fold"><summary>One way to say it</summary>
    <p class="small"><b>The news:</b> ${esc(r.news)}</p><p class="small"><b>The plan:</b> ${esc(r.plan)}</p></details>
  <details class="fold sources"><summary>Where do these criteria come from?</summary>
    <p class="small">SPIKES: Baile WF, Buckman R, Lenzi R, Glober G, Beale EA, Kudelka AP. SPIKES, a six-step protocol for delivering bad
    news: application to the patient with cancer. <i>The Oncologist</i> 2000;5(4):302–311. In Germany, breaking bad news is part of the
    NKLM communication objectives and is trained with simulated patients. Scenarios and results were written with an AI model and still need
    review by a physician.</p></details>
  <p class="muted small xray-only">Session cost ≈ $${r.cost_usd.total.toFixed(3)}</p>`;
}

// ------------------------------------------------------------------ case presentation
async function checkPresentation() {
  const btn = $("#presentBtn"), text = $("#presentInput").value.trim();
  if (!st.session || !text) { banner("Write or dictate your presentation first."); return; }
  btn.disabled = true; btn.textContent = "Listening as your senior…";
  try {
    const r = await api("/api/presentation", { session_id: st.session.session_id, text });
    const ok = r.items.filter((x) => x.done).length;
    $("#presentReport").innerHTML = `
      <div class="present-grid">
        <div><p class="score"><b>${r.score}</b><span>/ 10</span></p>
          <p class="muted small">${ok}/${r.items.length} points · ${r.words} words (~${Math.round(r.words / 2.4)} s spoken)</p>
          <p><b>Next time:</b> ${esc(r.tip)}</p>
          ${r.inaccurate.length ? `<p class="small"><b class="warn">Not what the patient said:</b></p><ul class="small">${r.inaccurate.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
        </div>
        <ul class="crit">${r.items.map((x) => `<li class="${x.done ? "pass" : "fail"}"><span class="mark">${x.done ? "✓" : "✗"}</span>
          <div><b>${esc(x.item)}</b><span class="muted small">${esc(x.comment)}</span></div></li>`).join("")}</ul>
      </div>
      <details class="fold" open><summary>A presentation of your interview</summary><p class="model-pres">${esc(r.model_presentation)}</p></details>`;
    setTextCost((st.cost.text || 0) + r.cost_usd);
  } catch (e) { banner(e.message, "error"); }
  finally { btn.disabled = false; btn.textContent = "Check again"; }
}

async function toggleDictation() {
  const btn = $("#dictateBtn");
  if (st.rec) { st.rec.stop(); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const rec = new MediaRecorder(stream), chunks = [];
    st.rec = rec;
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      st.rec = null;
      btn.textContent = "Transcribing…"; btn.disabled = true;
      try {
        const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
        const b64 = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(",")[1]); fr.readAsDataURL(blob); });
        const r = await api("/api/presentation/transcribe", { session_id: st.session.session_id, audio_b64: b64, mime: blob.type });
        $("#presentInput").value = ($("#presentInput").value.trim() + " " + r.text).trim();
      } catch (e) { banner(e.message, "error"); }
      finally { btn.disabled = false; btn.textContent = "🎙 Dictate"; btn.classList.remove("recording"); }
    };
    rec.start();
    btn.textContent = "■ Stop"; btn.classList.add("recording");
  } catch (e) { micHelp(e); }
}

// ------------------------------------------------------------------ init
async function init() {
  try {
    const h = await api("/api/health");
    if (!h.has_key) banner("No OpenAI key on the server. Copy .env.example to .env, add OPENAI_API_KEY, restart the server.");
    else if (h.public_demo) banner("Public demo of Pico: pick a rotation, press Start and talk (or switch to Text). Use headphones for voice.");
    const [cases, o] = await Promise.all([api("/api/cases"), api("/api/options")]);
    st.options = o;
    st.cases = TASK === "bad_news" ? cases.filter((c) => c.bad_news) : cases;
    $("#rotSel").innerHTML += o.specialties.filter((sp) => cases.some((c) => c.specialty === sp))
      .map((sp) => `<option value="${esc(sp)}">${esc(sp[0].toUpperCase() + sp.slice(1))}</option>`).join("");
    fillPatients();
    if (TASK === "bad_news" && st.cases.length) $("#caseSel").value = st.cases[0].id;  // show a patient's results right away
    $("#langSel").innerHTML = Object.entries(o.languages).map(([k, v]) =>
      `<option value="${k}">${k === "auto" ? "Auto (follow student)" : esc(v)}</option>`).join("");
    $("#voiceSel").innerHTML += o.voices.map((v) => `<option value="${v}">${esc(o.voice_labels[v] || v)}</option>`).join("");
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
  window.Exam?.mount($("#exam"), examine);
  $("#spikesLive").addEventListener("change", (e) => document.body.classList.toggle("spikes-off", !e.target.checked));
  $("#autoNotes").addEventListener("change", (e) => {
    $("#autoNotesBox").hidden = !e.target.checked;
    try { localStorage.setItem("vip-autonotes", e.target.checked ? "1" : "0"); } catch (_) {}
  });
  try { if (localStorage.getItem("vip-autonotes") === "0") { $("#autoNotes").checked = false; $("#autoNotesBox").hidden = true; } } catch (_) {}
  $("#startBtn").addEventListener("click", start);
  $("#hangBtn").addEventListener("click", hangUp);
  $("#muteBtn").addEventListener("click", toggleMute);
  $("#feedbackBtn").addEventListener("click", generateFeedback);
  $("#hintBtn").addEventListener("click", showHint);
  try { $("#timerSel").value = localStorage.getItem("vip-timer") || "0"; } catch (_) {}
  $("#timerSel").addEventListener("change", (e) => { try { localStorage.setItem("vip-timer", e.target.value); } catch (_) {} });
  $("#presentBtn").addEventListener("click", checkPresentation);
  $("#dictateBtn").addEventListener("click", toggleDictation);
  $("#dxOn").addEventListener("change", (e) => {
    $("#dxField").hidden = !e.target.checked;
    if (!$("#feedbackBtn").textContent.startsWith("Regenerate"))
      $("#feedbackBtn").textContent = e.target.checked ? "Check diagnosis & get feedback" : "Get feedback";
  });
  $("#typeForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = $("#typeInput").value.trim();
    if (!text || !st.session) return;
    $("#typeInput").value = "";
    if (st.mode === "voice" && st.dc?.readyState === "open") sendTypedInVoice(text);
    else if (st.mode === "text") sendText(text);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key.toLowerCase() === "m" && document.activeElement !== $("#typeInput")) toggleMute();
  });
}

init();
