"use strict";

/* Supervisor lab: charts of a Patient CI run, one bar per supervision strategy. */

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const ORDER = ["none", "director", "gate", "router"];

// metric, label, higher-is-better, formatter
const METRICS = [
  ["recall", "Recall: answers what was asked", true, (v) => v.toFixed(2)],
  ["leak_rate", "Leak rate: tells unasked facts", false, (v) => v.toFixed(2)],
  ["inventions", "Invented medical facts (total)", false, (v) => v],
  ["contradictions", "Contradictions (total)", false, (v) => v],
  ["jargon_unprompted", "Patient used jargon (total)", false, (v) => v],
  ["reply_ms", "Time until reply is ready (ms)", false, (v) => v ?? "—"],
  ["cost_per_interview", "Cost per interview (USD)", false, (v) => "$" + v.toFixed(4)],
];

async function api(path) {
  const r = await fetch(path);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.detail || r.statusText);
  return d;
}

function render(run) {
  const strategies = ORDER.filter((k) => run.summary[k]);
  $("#charts").innerHTML = METRICS.map(([key, label, higher, fmt]) => {
    const vals = strategies.map((s) => run.summary[s][key] ?? 0);
    const max = Math.max(...vals, key === "recall" || key === "leak_rate" ? 1 : 0.0001);
    const best = higher ? Math.max(...vals) : Math.min(...vals);
    return `<div class="card"><h3>${esc(label)}</h3><div class="bars" style="margin-top:.6rem">${strategies.map((s, i) => `
      <div class="bar-row"><span>${esc(s)}${vals[i] === best && strategies.length > 1 ? " ★" : ""}</span>
        <div class="bar-track"><div class="bar-fill ${!higher && vals[i] > best ? "bad" : ""}" style="width:${(vals[i] / max) * 100}%"></div></div>
        <span class="num">${fmt(run.summary[s][key])}</span></div>`).join("")}</div>
      <p class="muted" style="font-size:.75rem;margin:.4rem 0 0">${higher ? "higher is better" : "lower is better"} · ${strategies.map((s) => `${s}: n=${run.summary[s].interviews}`).join(" · ")}</p></div>`;
  }).join("");

  const rows = [...run.rows].sort((a, b) => (a.case + a.strategy + a.style).localeCompare(b.case + b.strategy + b.style));
  $("#rowsTable").innerHTML = `<thead><tr><th>case</th><th>strategy</th><th>student</th><th>recall</th><th>leak</th><th>inv.</th><th>contr.</th><th>ms</th><th>transcript</th></tr></thead><tbody>` +
    rows.map((r) => `<tr><td>${esc(r.case)}</td><td>${esc(r.strategy)}</td><td>${esc(r.style)}</td><td class="num">${r.recall}</td>
      <td class="num">${r.leak_rate}</td><td class="num">${r.inventions.length}</td><td class="num">${r.contradictions.length}</td>
      <td class="num">${r.reply_ms ?? "—"}</td>
      <td><details class="transcript-box"><summary>${r.transcript.length} lines${r.leaks?.length ? " · leaks: " + esc(r.leaks.join(", ")) : ""}</summary><pre>${esc(r.transcript.join("\n"))}</pre></details></td></tr>`).join("") + "</tbody>";
}

async function load(name) {
  try { render(await api(`/api/results/${encodeURIComponent(name)}`)); } catch (e) { banner(e.message); }
}

function banner(t) { const b = $("#banner"); b.hidden = !t; b.textContent = t || ""; }

async function init() {
  const files = await api("/api/results");
  if (!files.length) return banner("No Patient CI runs yet. Run the command above, then reload.");
  $("#runSel").innerHTML = files.map((f) => `<option>${esc(f)}</option>`).join("");
  $("#runSel").addEventListener("change", () => load($("#runSel").value));
  load(files[0]);
}

init();
