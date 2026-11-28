"""After the call: computed metrics from the ledger plus an LLM-written history and tips."""

import json
import statistics
from collections import Counter

from backend.config import FEEDBACK_MODEL
from backend.ledger import Ledger
from backend.llm import client, cost_of, sampling
from backend.config import LANGUAGES
from backend.prompts import FEEDBACK_INSTRUCTIONS, rubric_for

HISTORY_FIELDS = ["presenting_complaint", "onset_and_timing", "character_and_site", "radiation",
                  "severity", "associated_symptoms", "past_medical_history", "medication",
                  "allergies", "family_history", "social_history", "ideas", "concerns", "expectations"]

def feedback_schema(criteria: list[str]) -> dict:
    return {
        "type": "object",
        "additionalProperties": False,
        "required": ["history", "strengths", "next_time", "rubric", "overall_score", "case_checklist", "diagnosis"],
        "properties": {
            "history": {
                "type": "object",
                "additionalProperties": False,
                "required": HISTORY_FIELDS,
                "properties": {k: {"type": "string"} for k in HISTORY_FIELDS},
            },
            "strengths": {"type": "array", "items": {"type": "string"}},
            "next_time": {"type": "array", "items": {"type": "string"}},
            "rubric": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["id", "passed", "comment"],
                    "properties": {
                        "id": {"type": "string", "enum": criteria},
                        "passed": {"type": "boolean"},
                        "comment": {"type": "string"},
                    },
                },
            },
            "overall_score": {"type": "integer"},
            "case_checklist": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["index", "done", "comment"],
                    "properties": {"index": {"type": "integer"}, "done": {"type": "boolean"}, "comment": {"type": "string"}},
                },
            },
            "diagnosis": {
                "type": "object",
                "additionalProperties": False,
                "required": ["verdict", "comment"],
                "properties": {"verdict": {"type": "string", "enum": ["correct", "partly", "incorrect", "not given"]},
                               "comment": {"type": "string"}},
            },
        },
    }


def _pct(values: list[float], q: float) -> float | None:
    if not values:
        return None
    s = sorted(values)
    return round(s[min(len(s) - 1, int(q * (len(s) - 1) + 0.5))])


def compute_metrics(case: dict, ledger: Ledger, transcript: list[dict], latencies: list[float]) -> dict:
    by_id = {f["id"]: f for f in case["facts"]}
    acts = Counter(ledger.acts)
    student_words = sum(len(t["text"].split()) for t in transcript if t["role"] == "student")
    patient_words = sum(len(t["text"].split()) for t in transcript if t["role"] == "patient")
    missed = [fid for fid in by_id if fid not in ledger.revealed]
    return {
        "coverage": {
            "found": len(ledger.revealed),
            "total": len(by_id),
            "missed": [{"id": f, "label": by_id[f].get("chart", by_id[f]["truth"]),
                        "red_flag": f in case.get("red_flags", [])} for f in missed],
            "red_flags_missed": [by_id[f].get("chart", f) for f in missed if f in case.get("red_flags", [])],
            "surface_accepted": [{"id": f, "said": by_id[f]["surface"], "truth": by_id[f].get("chart"),
                                  "concealed": bool(by_id[f].get("concealed"))}
                                 for f in sorted(ledger.surface)],
        },
        "communication": {
            "turns": len(ledger.acts),
            "acts": dict(acts),
            "open_questions": acts["open"],
            "closed_questions": acts["closed"],
            "empathy": acts["empathy"],
            "summaries": acts["summary"],
            "jargon_terms": sorted(set(ledger.student_jargon)),
            "interruptions": ledger.interruptions,
            "student_talk_share": round(student_words / max(1, student_words + patient_words), 2),
            "trust_history": ledger.trust_history,
            "final_trust": ledger.trust,
        },
        "patient_quality": {
            "leaks": ledger.leaks,
            "inventions": ledger.inventions,
            "contradictions": ledger.contradictions,
            "patient_jargon": ledger.patient_jargon,
            "out_of_character": ledger.out_of_character,
        },
        "latency_ms": {
            "n": len(latencies),
            "p50": _pct(latencies, 0.5),
            "p95": _pct(latencies, 0.95),
            "mean": round(statistics.mean(latencies)) if latencies else None,
        },
    }


async def build_feedback(case: dict, ledger: Ledger, transcript: list[dict], latencies: list[float],
                         language: str = "en", exams: list[dict] | None = None, student_diagnosis: str | None = None) -> dict:
    """student_diagnosis None: the student chose not to guess, so the diagnosis is not graded at all."""
    guessed = student_diagnosis is not None
    student_diagnosis = student_diagnosis or ""
    hidden = [f for f in case["facts"] if f.get("concealed")]
    rubric = rubric_for(bool(exams), bool(hidden))
    metrics = compute_metrics(case, ledger, transcript, latencies)
    payload = {
        "transcript": [f"{t['role'].upper()}: {t['text']}" for t in transcript if t["role"] != "note"],
        "case": {"teaching_goal": case["teaching_goal"], "facts": case["facts"], "red_flags": case.get("red_flags", []),
                 "diagnosis": case.get("diagnosis"),
                 "checklist": [{"index": i, "item": x} for i, x in enumerate(case.get("checklist", []))]},
        "student_diagnosis": student_diagnosis.strip(),
        "metrics": {k: metrics[k] for k in ("coverage", "communication")},
    }
    if hidden:
        payload["hidden_facts"] = [{"id": f["id"], "first_answer": f["surface"], "truth": f["truth"]} for f in hidden]
        payload["records_read"] = [t["text"] for t in transcript if t["role"] == "records"]
    if exams:
        payload["examinations"] = exams
        payload["case"]["exam_findings"] = case.get("exam")
        if case.get("investigations"):  # which tests were indicated, to judge over- and under-ordering
            payload["case"]["tests_indicated"] = {k: v["indicated"] for k, v in case["investigations"].items()}
    r = await client().responses.create(
        model=FEEDBACK_MODEL,
        instructions=FEEDBACK_INSTRUCTIONS.replace(
            "{language}", "English" if language == "auto" else LANGUAGES.get(language, "English")),
        input=json.dumps(payload, ensure_ascii=False),
        text={"format": {"type": "json_schema", "name": "feedback", "schema": feedback_schema(list(rubric)), "strict": True}},
        **sampling(FEEDBACK_MODEL, 0.2),
    )
    out = json.loads(r.output_text)
    seen = {row["id"]: row for row in out["rubric"]}
    rows = []  # exactly one row per criterion, in rubric order
    for k, text in rubric.items():
        row = seen.get(k, {"passed": False, "comment": "not assessed"})
        rows.append({"id": k, "criterion": text, "passed": row["passed"], "comment": row["comment"]})
    out["rubric"] = rows
    done = {row["index"]: row for row in out["case_checklist"]}
    out["case_checklist"] = [{"item": item, "done": bool(done.get(i, {}).get("done")),
                              "comment": done.get(i, {}).get("comment", "not assessed")}
                             for i, item in enumerate(case.get("checklist", []))]
    if not guessed:
        out["diagnosis"] = None
    else:
        if not student_diagnosis.strip():
            out["diagnosis"]["verdict"] = "not given"
        out["diagnosis"].update(student=student_diagnosis.strip(), expected=case.get("diagnosis"))
    out["scores"] = {  # the two OSCE parts, as percentages
        "communication": round(100 * sum(r["passed"] for r in rows) / max(1, len(rows))),
        "content": round(100 * sum(r["done"] for r in out["case_checklist"]) / max(1, len(out["case_checklist"])))
        if out["case_checklist"] else None,
    }
    out["overall_score"] = max(0, min(10, out["overall_score"]))
    return {**metrics, **out, "teaching_goal": case["teaching_goal"],
            "feedback_cost": cost_of(FEEDBACK_MODEL, r.usage)}
