"""After the interview: the student presents the patient, as to a senior doctor on the ward round.

Graded against what the patient actually said in the transcript (not the full case file), so a student is
never marked down for leaving out something they never found, only for leaving out or misreporting what they
did find. The model presentation is written from the same transcript, with gaps named as "not asked".
"""

import json

from backend.config import FEEDBACK_MODEL, LANGUAGES, TRANSCRIBE_MODEL
from backend.llm import client, cost_of, sampling

ITEMS = {
    "P1": "Opening line: name, age, main complaint and how long it has been going on",
    "P2": "The complaint in a few key features (onset, character, course, associated symptoms)",
    "P3": "Relevant past history, medication, allergies and family history",
    "P4": "Risk factors and social context (smoking, alcohol, work, home)",
    "P5": "Relevant negatives and red flags that were asked",
    "P6": "Own assessment: a working diagnosis or differentials and a sensible next step",
    "P7": "Structured and concise (about one minute, no irrelevant detail)",
}

_S = {"type": "string"}
SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["items", "inaccurate", "score", "tip", "model_presentation"],
    "properties": {
        "items": {"type": "array", "items": {"type": "object", "additionalProperties": False,
                  "required": ["id", "done", "comment"],
                  "properties": {"id": {"type": "string", "enum": list(ITEMS)}, "done": {"type": "boolean"}, "comment": _S}}},
        "inaccurate": {"type": "array", "items": _S},
        "score": {"type": "integer"},
        "tip": _S,
        "model_presentation": _S,
    },
}

INSTRUCTIONS = """
A medical student interviewed a simulated patient and now presents the patient to a senior doctor, as on a ward
round. You get the interview transcript, what was shown on screen (name, age) and the student's presentation.
Judge the presentation ONLY against what the patient actually said and what was on screen: do not expect facts
that never came up.

- items: for each criterion, done only if the presentation clearly does it; short comment (what was missing or
  what could be tighter):
{items}
- inaccurate: statements in the presentation that the transcript does not support or contradicts (quote them
  briefly). Empty list if none.
- Be strict. P5 needs at least one relevant negative or red flag stated. Leaving out something important the
  patient did say (e.g. a family history of heart disease) fails that item.
- score: 0 to 10. Each inaccurate statement costs at least 2 points: on a ward round, a wrong fact is worse than
  a missing one.
- tip: the one change that would improve this presentation most.
- model_presentation: a good presentation of THIS interview in 5 to 7 spoken sentences, using only what the
  patient said. Name important gaps plainly ("alcohol was not asked"). End with an assessment and next step.
Write every text field in {language}.
""".strip()


async def grade(transcript: list[dict], text: str, language: str = "en", on_screen: dict | None = None) -> tuple[dict, float]:
    """on_screen: what the student saw without asking (name, age on the patient card)."""
    lang = "English" if language == "auto" else LANGUAGES.get(language, "English")
    payload = {"transcript": [f"{t['role'].upper()}: {t['text']}" for t in transcript if t["role"] != "note"],
               "shown_on_screen": on_screen or {}, "presentation": text}
    r = await client().responses.create(
        model=FEEDBACK_MODEL,
        instructions=INSTRUCTIONS.format(items="\n".join(f"   {k}: {v}" for k, v in ITEMS.items()), language=lang),
        input=json.dumps(payload, ensure_ascii=False),
        text={"format": {"type": "json_schema", "name": "presentation", "schema": SCHEMA, "strict": True}},
        **sampling(FEEDBACK_MODEL, 0.2),
    )
    out = json.loads(r.output_text)
    seen = {x["id"]: x for x in out["items"]}
    out["items"] = [{"id": k, "item": v, "done": seen.get(k, {}).get("done", False),
                     "comment": seen.get(k, {}).get("comment", "not assessed")} for k, v in ITEMS.items()]
    out["score"] = max(0, min(10, out["score"]))
    out["words"] = len(text.split())
    return out, cost_of(FEEDBACK_MODEL, r.usage)


async def transcribe(audio: bytes, mime: str, language: str = "en") -> str:
    ext = next((e for k, e in (("mp4", "mp4"), ("ogg", "ogg"), ("mpeg", "mp3"), ("wav", "wav")) if k in mime), "webm")
    kw = {"language": language} if language in LANGUAGES and language != "auto" else {}
    r = await client().audio.transcriptions.create(model=TRANSCRIBE_MODEL, file=(f"presentation.{ext}", audio, mime), **kw)
    return r.text.strip()
