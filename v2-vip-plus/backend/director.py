"""The Director audits each finished turn. It runs after the patient has replied, so it adds no latency."""

import json

from backend.config import DIRECTOR_MODEL
from backend.ledger import Ledger
from backend.llm import client, cost_of, sampling
from backend.prompts import DIRECTOR_INSTRUCTIONS, ROUTER_INSTRUCTIONS

_STR_LIST = {"type": "array", "items": {"type": "string"}}
EMOTIONS = ["neutral", "worried", "scared", "embarrassed", "amused", "irritated", "relieved", "sad"]

AUDIT_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["student_act", "jargon_terms", "asked_fact_ids", "revealed_fact_ids",
                 "surface_given_ids", "inventions", "contradictions", "improvised",
                 "patient_jargon", "out_of_character", "patient_emotion"],
    "properties": {
        "student_act": {"type": "string", "enum": ["open", "closed", "empathy", "summary", "jargon",
                                                   "dismissive", "explaining", "other"]},
        "jargon_terms": _STR_LIST,
        "asked_fact_ids": _STR_LIST,
        "revealed_fact_ids": _STR_LIST,
        "surface_given_ids": _STR_LIST,
        "inventions": _STR_LIST,
        "contradictions": _STR_LIST,
        "improvised": _STR_LIST,
        "patient_jargon": _STR_LIST,
        "out_of_character": {"type": "boolean"},
        "patient_emotion": {"type": "string", "enum": EMOTIONS},
    },
}

ROUTE_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["asked_fact_ids"],
    "properties": {"asked_fact_ids": _STR_LIST},
}


def _case_for_audit(case: dict) -> dict:
    return {
        "patient": case["patient"],
        "facts": [{k: f.get(k) for k in ("id", "tier", "truth", "surface")} for f in case["facts"]],
        "negatives": case["negatives"],
        "may_improvise": case["may_improvise"],
    }


async def audit_turn(case: dict, ledger: Ledger, student: str, patient: str) -> tuple[dict, float]:
    payload = {
        "case": _case_for_audit(case),
        "ledger_before_this_turn": ledger.to_dict(),
        "student_said": student,
        "patient_replied": patient,
    }
    r = await client().responses.create(
        model=DIRECTOR_MODEL,
        instructions=DIRECTOR_INSTRUCTIONS,
        input=json.dumps(payload, ensure_ascii=False),
        text={"format": {"type": "json_schema", "name": "turn_audit",
                         "schema": AUDIT_SCHEMA, "strict": True}},
        **sampling(DIRECTOR_MODEL, 0),
    )
    return json.loads(r.output_text), cost_of(DIRECTOR_MODEL, r.usage)


async def route_turn(case: dict, ledger: Ledger, student: str, last_patient: str) -> tuple[set[str], float]:
    """Router for just-in-time disclosure: which facts does this student turn ask about? Runs BEFORE the reply."""
    payload = {
        "facts": [{"id": f["id"], "section": f["section"], "label": f.get("chart", f["truth"])} for f in case["facts"]],
        "patient_previous_line": last_patient,
        "already_asked": sorted(ledger.asked),
        "student_said": student,
    }
    r = await client().responses.create(
        model=DIRECTOR_MODEL,
        instructions=ROUTER_INSTRUCTIONS,
        input=json.dumps(payload, ensure_ascii=False),
        text={"format": {"type": "json_schema", "name": "route", "schema": ROUTE_SCHEMA, "strict": True}},
        **sampling(DIRECTOR_MODEL, 0),
    )
    valid = {f["id"] for f in case["facts"]}
    return set(json.loads(r.output_text)["asked_fact_ids"]) & valid, cost_of(DIRECTOR_MODEL, r.usage)
