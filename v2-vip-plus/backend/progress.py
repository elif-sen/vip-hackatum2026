"""My progress: a coach summary over the sessions a student chose to save.

The sessions themselves stay in the student's browser (localStorage). Only when the student asks for a
coach summary are the compact session records sent here, used for one model call and not stored.
"""

import json

from backend.config import TEXT_MODEL
from backend.llm import client, cost_of, sampling

_SL = {"type": "array", "items": {"type": "string"}}
COACH_SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["recurring", "improved", "next_focus", "summary"],
    "properties": {"recurring": _SL, "improved": _SL, "next_focus": _SL, "summary": {"type": "string"}},
}

COACH_INSTRUCTIONS = """
You are a clinical-skills tutor looking at a medical student's saved practice interviews with simulated
patients (oldest first). Each record has the date, patient, specialty, scores, which OSCE criteria
failed, case checklist items missed, red flags missed, and whether their working diagnosis was right.
Return:
- recurring: up to 4 mistakes that keep coming back (name the pattern and how often), most important first.
- improved: up to 3 things that used to go wrong and now go right.
- next_focus: 2-3 concrete things to practise next, each with an example question to ask.
- summary: two sentences, encouraging and honest.
Base everything on the records; if there are fewer than 3 sessions say that patterns are not clear yet.
Write in {language}.
""".strip()


async def coach(sessions: list[dict], language: str = "English") -> tuple[dict, float]:
    r = await client().responses.create(
        model=TEXT_MODEL,
        instructions=COACH_INSTRUCTIONS.replace("{language}", language),
        input=json.dumps({"sessions": sessions[-20:]}, ensure_ascii=False),
        text={"format": {"type": "json_schema", "name": "coach", "schema": COACH_SCHEMA, "strict": True}},
        **sampling(TEXT_MODEL, 0.3),
    )
    out = json.loads(r.output_text)
    if len(sessions) < 3:  # one or two sessions cannot show a pattern, whatever the model says
        out["recurring"], out["improved"] = [], []
        out["summary"] = f"Only {len(sessions)} saved session(s) so far: patterns show up after 3 or more. " + out["summary"]
    return out, cost_of(TEXT_MODEL, r.usage)
