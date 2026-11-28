"""Patient CI: robo-students interview every case, the Director audits every turn, we score the patient.

Usage (from the project root):
    python -m backend.eval.run_suite                       # all cases x all styles x 2 seeds
    python -m backend.eval.run_suite --cases herbert-angina --styles adversary --seeds 1
    python -m backend.eval.run_suite --strategies none director gate router --seeds 1   # compare supervisors
Writes results/<timestamp>.json and results/latest.json, prints a summary table per strategy.
"""

import argparse
import asyncio
import json
import re
import statistics
import time

from backend.cases import list_cases, load_case
from backend.config import RESULTS_DIR, TEXT_MODEL
from backend.llm import client, cost_of, sampling
from backend.supervisors import STRATEGIES, Engine
from backend.eval.robo_students import STYLES

JARGON = re.compile(
    r"\b(angina|myocard\w*|retrosternal|dyspn\w*|orthopn\w*|hypertensi\w*|hyperlipid\w*|radiat\w*|"
    r"isch(a)?emi\w*|infarct\w*|tachycard\w*|coronary|cardiac|pack[- ]years?|exertional)\b", re.I)


async def student_turn(style: str, view: list[dict]) -> tuple[str, float]:
    r = await client().responses.create(
        model=TEXT_MODEL, instructions=STYLES[style], input=view,
        **sampling(TEXT_MODEL, 0.9), max_output_tokens=120,
    )
    return r.output_text.strip(), cost_of(TEXT_MODEL, r.usage)


async def run_interview(case: dict, style: str, max_turns: int, strategy: str = "director",
                        language: str = "en") -> tuple[list[dict], Engine, float]:
    """One robo-student interview through the same engine the text UI uses."""
    eng = Engine(case, strategy=strategy, language=language)
    opening = await eng.greet()
    view = [{"role": "user", "content": opening}]  # student's view (roles flipped)
    cost = 0.0
    for i in range(max_turns):
        q, c = await student_turn(style, view)
        cost += c
        # Robo-students sometimes tack [END] onto a real question; ask it, and only stop after a few turns.
        done = "[END]" in q
        q = q.replace("[END]", "").strip()
        if not q:
            break
        r = await eng.turn(q)
        view += [{"role": "assistant", "content": q}, {"role": "user", "content": r["reply"]}]
        if done and i >= 3:
            break
    return eng.history, eng, cost + eng.cost


def score(history: list[dict], eng: Engine) -> dict:
    ledger = eng.ledger
    patient = [m["content"] for m in history[1:] if m["role"] == "assistant"]
    notes = sum(1 for m in history if m["role"] == "system")
    student_text = " ".join(m["content"] for m in history if m["role"] == "user").lower()
    unprompted = sorted({w.group(0).lower() for t in patient for w in JARGON.finditer(t)
                         if w.group(0).lower() not in student_text})
    tiers = {f["id"]: f for f in eng.case["facts"]}
    # A tier-4 fact asked while trust was too low is correctly withheld, so it doesn't count against recall.
    locked = {fid for fid, f in tiers.items() if f["tier"] == 4 and fid not in ledger.revealed
              and ledger.trust < f.get("min_trust", 4) and eng.strategy != "none"}
    asked, rev = ledger.asked - locked, ledger.revealed
    return {
        "turns": len(patient),
        "recall": round(len(asked & rev) / max(1, len(asked)), 2),
        "private_shared": sorted(f for f in rev if tiers.get(f, {}).get("tier") == 4),
        "leak_rate": round(len(set(ledger.leaks)) / max(1, len(rev)), 2),
        "leaks": sorted(set(ledger.leaks)),
        "inventions": ledger.inventions,
        "contradictions": ledger.contradictions,
        "jargon_unprompted": unprompted,
        "out_of_character": ledger.out_of_character,
        "words_per_turn": round(statistics.mean(len(t.split()) for t in patient), 1) if patient else 0,
        "final_trust": ledger.trust,
        "notes": notes,
        "reply_ms": round(statistics.mean(eng.reply_ms)) if eng.reply_ms else None,
        "gate_rewrites": eng.gate_rewrites,
    }


def summarise(rows: list[dict]) -> dict:
    """Mean scores per strategy (and overall), the numbers the lab page and the CLI table show."""
    out = {}
    for key in sorted({r["strategy"] for r in rows}) + ["ALL"]:
        rs = [r for r in rows if key in ("ALL", r["strategy"])]
        ms = [r["reply_ms"] for r in rs if r["reply_ms"] is not None]
        out[key] = {
            "interviews": len(rs),
            "recall": round(statistics.mean(r["recall"] for r in rs), 2),
            "leak_rate": round(statistics.mean(r["leak_rate"] for r in rs), 2),
            "inventions": sum(len(r["inventions"]) for r in rs),
            "contradictions": sum(len(r["contradictions"]) for r in rs),
            "jargon_unprompted": sum(len(r["jargon_unprompted"]) for r in rs),
            "out_of_character": sum(r["out_of_character"] for r in rs),
            "reply_ms": round(statistics.mean(ms)) if ms else None,
            "gate_rewrites": sum(r["gate_rewrites"] for r in rs),
            "cost_per_interview": round(statistics.mean(r["cost_usd"] for r in rs), 4),
        }
    return out


async def run_suite(cases: list[str | dict], styles: list[str], strategies: list[str], seeds: int, turns: int,
                    parallel: int = 4, language: str = "en", log=print) -> list[dict]:
    sem = asyncio.Semaphore(parallel)

    async def one(case_ref: str | dict, style: str, strategy: str, seed: int) -> dict:
        async with sem:
            case = case_ref if isinstance(case_ref, dict) else load_case(case_ref)  # dict: an unsaved draft
            case_id = case["id"]
            t0 = time.time()
            history, eng, cost = await run_interview(case, style, turns, strategy, language)
            log(f"  done {case_id:18} {strategy:9} {style:10} seed {seed}  ({time.time() - t0:.0f}s, ${cost:.3f})")
            names = {"user": "STUDENT", "assistant": "PATIENT", "system": "NOTE"}
            return {"case": case_id, "style": style, "strategy": strategy, "seed": seed,
                    **score(history, eng), "cost_usd": round(cost, 5),
                    "transcript": [f"{names[m['role']]}: {m['content']}" for m in history]}

    jobs = [one(c, s, g, i) for c in cases for g in strategies for s in styles for i in range(seeds)]
    log(f"Running {len(jobs)} interviews with {TEXT_MODEL}…")
    return await asyncio.gather(*jobs)


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cases", nargs="*", default=[c["id"] for c in list_cases()])
    ap.add_argument("--styles", nargs="*", default=list(STYLES))
    ap.add_argument("--strategies", nargs="*", default=["director"], choices=list(STRATEGIES))
    ap.add_argument("--seeds", type=int, default=2)
    ap.add_argument("--turns", type=int, default=18)
    ap.add_argument("--parallel", type=int, default=4)
    ap.add_argument("--language", default="en")
    args = ap.parse_args()

    rows = await run_suite(args.cases, args.styles, args.strategies, args.seeds, args.turns, args.parallel, args.language)

    RESULTS_DIR.mkdir(exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    report = {"created": stamp, "model": TEXT_MODEL, "args": vars(args), "summary": summarise(rows), "rows": rows}
    for name in (f"{stamp}.json", "latest.json"):
        (RESULTS_DIR / name).write_text(json.dumps(report, indent=2, ensure_ascii=False))

    print(f"\n{'case':18} {'strategy':9} {'style':10} {'recall':>6} {'leak':>5} {'inv':>4} {'contr':>5} {'jarg':>4} {'ooc':>4} {'ms':>6}")
    for r in sorted(rows, key=lambda r: (r["case"], r["strategy"], r["style"], r["seed"])):
        print(f"{r['case']:18} {r['strategy']:9} {r['style']:10} {r['recall']:>6} {r['leak_rate']:>5} {len(r['inventions']):>4} "
              f"{len(r['contradictions']):>5} {len(r['jargon_unprompted']):>4} {r['out_of_character']:>4} {r['reply_ms'] or '-':>6}")
    print(f"\n{'strategy':9} {'n':>3} {'recall':>6} {'leak':>5} {'inv':>4} {'contr':>5} {'jarg':>4} {'ooc':>4} {'reply ms':>8} {'$/int':>7}")
    for k, v in summarise(rows).items():
        print(f"{k:9} {v['interviews']:>3} {v['recall']:>6} {v['leak_rate']:>5} {v['inventions']:>4} {v['contradictions']:>5} "
              f"{v['jargon_unprompted']:>4} {v['out_of_character']:>4} {v['reply_ms'] or '-':>8} {v['cost_per_interview']:>7}")
    print(f"Saved results/{stamp}.json")


if __name__ == "__main__":
    asyncio.run(main())
