"use strict";

/* My progress: patterns across the sessions a student saved in this browser. */

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const load = () => { try { return JSON.parse(localStorage.getItem("vip-progress") || "[]"); } catch (_) { return []; } };
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);

function banner(t, kind = "") { const b = $("#banner"); b.hidden = !t; b.className = "banner " + kind; b.textContent = t || ""; }

function trend(values) {
  if (values.length < 2) return '<p class="muted small">Save at least two sessions to see a trend.</p>';
  const w = 500, h = 120, n = values.length - 1;
  const pts = values.map((v, i) => [10 + (i / n) * (w - 20), h - 10 - (v / 10) * (h - 20)]);
  return `<svg class="trend" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    <line x1="0" x2="${w}" y1="${h - 10 - 0.5 * (h - 20)}" y2="${h - 10 - 0.5 * (h - 20)}" stroke-dasharray="4 4"/>
    <path d="M${pts.map((p) => p.join(",")).join(" L")}"/>${pts.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4"/>`).join("")}</svg>
    <p class="muted small">Dashed line = 5/10 (borderline pass).</p>`;
}

function render() {
  const all = load();
  if (!all.length) {
    banner("No saved sessions yet. In an interview, tick 'Save to my progress' before getting feedback.");
  }
  const avg = (arr) => (arr.length ? (arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1) : "—");
  const dxRight = all.filter((s) => s.diagnosis === "correct").length;
  const dxTried = all.filter((s) => s.diagnosis && s.diagnosis !== "skipped").length;
  const specs = [...new Set(all.map((s) => s.specialty))];
  $("#stats").innerHTML = [
    ["Sessions", all.length], ["Average score", avg(all.map((s) => s.overall))],
    ["Last 3 average", avg(all.slice(-3).map((s) => s.overall))],
    ["Diagnosis right", dxTried ? `${dxRight}/${dxTried}` : "—"], ["Rotations", specs.length ? specs.join(", ") : "—"],
  ].map(([k, v]) => `<div class="stat"><span>${k}</span><b>${esc(v)}</b></div>`).join("");
  $("#trend").innerHTML = trend(all.map((s) => s.overall));

  // how often each communication criterion was passed
  const ids = {};
  for (const s of all) for (const f of s.failed) ids[f] = (ids[f] || 0) + 1;
  const names = [...new Set(all.flatMap((s) => s.failed))];
  $("#criteria").innerHTML = names.length ? names.sort((a, b) => ids[b] - ids[a]).map((n) => {
    const passRate = pct(all.length - ids[n], all.length);
    return `<div class="bar-row" style="grid-template-columns: minmax(0,1fr) 120px 48px"><span title="${esc(n)}">${esc(n.length > 60 ? n.slice(0, 58) + "…" : n)}</span>
      <div class="bar-track"><div class="bar-fill ${passRate < 50 ? "bad" : ""}" style="width:${passRate}%"></div></div><span class="num">${passRate}%</span></div>`;
  }).join("") : '<p class="muted small">Nothing failed yet. 🎉</p>';

  // recurring = failed in at least half of the last 5 sessions; improved = failed before, passed in the last 2
  const recent = all.slice(-5), last2 = all.slice(-2), earlier = all.slice(0, -2);
  const failedIn = (list, n) => list.filter((s) => s.failed.includes(n)).length;
  const recurring = names.filter((n) => recent.length >= 2 && failedIn(recent, n) >= Math.ceil(recent.length / 2));
  const improved = names.filter((n) => earlier.length && failedIn(earlier, n) >= 1 && last2.length === 2 && failedIn(last2, n) === 0);
  const missed = {};
  for (const s of recent) for (const m of s.missed_checklist) missed[m] = (missed[m] || 0) + 1;
  const missedTop = Object.entries(missed).filter(([, c]) => c >= 2).map(([m, c]) => `Case checklist: “${m}” missed ${c}×`);
  $("#recurring").innerHTML = [...recurring.map((n) => `${n} <span class="tag bad">${failedIn(recent, n)}/${recent.length} recent</span>`), ...missedTop.map(esc)]
    .map((x) => `<li>${x}</li>`).join("") || '<li class="muted">No clear pattern yet.</li>';
  $("#improved").innerHTML = improved.map((n) => `<li>${esc(n)} <span class="tag good">passed in the last 2</span></li>`).join("")
    || '<li class="muted">Nothing to show yet.</li>';

  $("#sessions").innerHTML = `<thead><tr><th>date</th><th>patient</th><th>rotation</th><th>score</th><th>comm.</th><th>content</th><th>diagnosis</th><th>tips</th></tr></thead><tbody>` +
    [...all].reverse().map((s) => `<tr><td>${new Date(s.date).toLocaleString()}</td><td>${esc(s.patient)}${s.advanced ? " · exam" : ""}</td>
      <td>${esc(s.specialty)}</td><td class="num">${s.overall}/10</td><td class="num">${s.scores?.communication ?? "—"}%</td>
      <td class="num">${s.scores?.content ?? "—"}%</td><td>${esc(s.diagnosis)}</td><td class="small">${esc((s.next_time || []).join(" · "))}</td></tr>`).join("") + "</tbody>";
}

async function askCoach() {
  const all = load();
  if (!all.length) return banner("No saved sessions yet.");
  const btn = $("#coachBtn");
  btn.disabled = true; btn.textContent = "Thinking…";
  try {
    const r = await fetch("/api/progress/coach", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessions: all }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.detail || r.statusText);
    const li = (a) => a.map((x) => `<li>${esc(x)}</li>`).join("");
    $("#coach").innerHTML = `<p>${esc(d.summary)}</p><b>Keeps coming back</b><ul>${li(d.recurring)}</ul>
      <b>Got better</b><ul>${li(d.improved)}</ul><b>Practise next</b><ul>${li(d.next_focus)}</ul>`;
  } catch (e) { banner(e.message, "error"); }
  finally { btn.disabled = false; btn.textContent = "Ask the coach again"; }
}

$("#coachBtn").addEventListener("click", askCoach);
let armed = false;  // two clicks instead of a blocking confirm() dialog
$("#resetBtn").addEventListener("click", (e) => {
  const b = e.target;
  if (!armed) {
    armed = true; b.textContent = "Sure? Click again to delete all"; b.classList.add("armed");
    setTimeout(() => { armed = false; b.textContent = "Reset progress"; b.classList.remove("armed"); }, 4000);
    return;
  }
  localStorage.removeItem("vip-progress");
  armed = false; b.textContent = "Reset progress"; b.classList.remove("armed");
  $("#coach").innerHTML = "";
  render();
  banner("Progress reset: all saved sessions were deleted from this browser.");
});
render();
