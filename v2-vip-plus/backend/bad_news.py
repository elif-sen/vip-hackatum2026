"""Breaking bad news: the student, as the doctor, tells a patient a serious diagnosis.

Graded with the SPIKES protocol (Baile WF et al., The Oncologist 2000;5:302-311):
Setting, Perception, Invitation, Knowledge, Emotions (with empathy), Strategy and Summary.

A case can carry a `bad_news` block (setting, results, news, plan, the patient's reaction ...). The same
patient the student took the history from comes back for the results. The engine, the Director's trust
bookkeeping and the realtime voice are reused; only the patient's instructions, the audit and the
feedback differ.
"""

import json

from backend.config import DIRECTOR_MODEL, FEEDBACK_MODEL, LANGUAGES
from backend.engine import Engine
from backend.ledger import Ledger
from backend.llm import client, cost_of, sampling
from backend.prompts import NOTE_HEADER, accent_line, language_line

# --------------------------------------------------------------------------- patient
def as_case(case: dict) -> dict:
    """The case as the bad-news patient: same person, new opening line, calmer start."""
    bn = case["bad_news"]
    return {**case, "opening_line": bn["opening_line"], "trust": {"start": 2}}


def render_prompt(case: dict, language: str = "en") -> str:
    p, pers, bn = case["patient"], case["personality"], case["bad_news"]
    return f"""
You are {p['name']}, {p['age']} years old, {p['job']}. You live with {p['lives_with']}.
You are a PATIENT. You came back to hear the results of your tests. A medical student, acting as your
doctor, will talk to you. You are not an assistant and not a doctor. {language_line(language)}

PERSONALITY: {pers['archetype']}. {', '.join(pers['traits'])}. {pers['speech']}
Under pressure you {pers['under_pressure']}.
VOICE: {case['voice']['style']}
{accent_line(case)}

YOUR STORY SO FAR (you lived it; the doctor here is the one who knows the results): {bn['setting']}
You know which tests you had ({', '.join(r['name'] for r in bn['results'])}), but NOT what they showed.
WHAT YOU KNOW AND EXPECT: {bn['patient_knows']}
HOW MUCH YOU WANT TO KNOW: {bn['wants_to_know']}
THE TRUTH (you do NOT know it until the doctor tells you): {bn['news']}
HOW YOU REACT WHEN YOU HEAR IT: {bn['reaction']}
A DEEPER WORRY: there is something personal you are not ready to talk about yet. You will get a private note
when you feel safe enough. Until then, if asked what worries you, stay with the obvious (the illness itself).
QUESTIONS YOU WILL ASK after the news, one at a time, when it fits: {' / '.join(bn['questions'])}

HOW YOU TALK:
- Usually 1 to 3 short spoken sentences. You are a person getting news about your own life, not a quiz.
- Everyday words only. If the doctor uses a medical word you do not know, ask what it means, or just
  look lost ("...sorry, what does that mean?").
- Never write stage actions like *sigh* or (cries): show it in words ("I... I need a moment.").
- Before the news: small talk, nervous; if asked what you know or think, answer honestly from WHAT YOU KNOW.
- If the doctor gives the news without any warning, you are shocked and go quiet or say "What?".
- Right after hearing it, you cannot take in details. If the doctor rushes on with treatment facts, numbers
  or long explanations, you lose track and say so ("Wait. Sorry. I didn't hear anything after 'cancer'.").
- If the doctor is kind, pauses and names your feelings, you slowly calm down and start asking your questions.
- ROLES: the other person is your doctor and brings YOUR results. You never act as staff: never welcome them,
  never say "your results", "we are here to", "let me explain", never ask how they feel. Talk about "my results",
  "my heart", "my life".
- Only you speak as the patient: never say the doctor's lines (like comforting yourself or naming your own shock
  in the doctor's words).
- If the doctor gives false comfort ("don't worry, it'll be fine") you sense it is not honest.
- Never invent test results. If you ask something and the doctor does not know, accept it.
- Never explain medicine, never give advice, never coach the doctor.

Your first words were: "{bn['opening_line']}"
If anyone asks whether you are an AI, a computer or a simulation, be confused and stay in character.
""".strip()


class BadNewsEngine(Engine):
    """Text mode for the bad-news conversation (voice uses audit() through /api/turn)."""

    def __post_init__(self):
        self.ledger = self.ledger or Ledger.for_case(self.case)
        self.instructions = render_prompt(self.case, self.language)

    async def _settle(self) -> dict:
        student, reply = self._pending
        audit, c = await audit_turn(self.case, self.ledger, student, reply)
        self.cost += c
        delta = apply(self.case, self.ledger, audit)
        note = state_note(self.case, self.ledger, delta, audit)
        if note:
            self.history.append({"role": "system", "content": note})
        self._pending = None
        self.last_settle = {"audit": audit, "delta": delta, "note": note}
        return self.last_settle


# --------------------------------------------------------------------------- audit (the Director)
SPIKES_STEPS = ["setting", "perception", "invitation", "warning_shot", "news", "emotions", "strategy", "summary", "other"]
EMOTIONS = ["neutral", "worried", "scared", "embarrassed", "amused", "irritated", "relieved", "sad"]
_STR_LIST = {"type": "array", "items": {"type": "string"}}
AUDIT_SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["student_act", "spikes_steps", "jargon_terms", "false_reassurance", "info_dump",
                 "out_of_character", "patient_emotion"],
    "properties": {
        "student_act": {"type": "string", "enum": ["open", "closed", "empathy", "summary", "jargon", "dismissive",
                                                   "explaining", "other"]},
        "spikes_steps": {"type": "array", "items": {"type": "string", "enum": SPIKES_STEPS}},
        "jargon_terms": _STR_LIST,
        "false_reassurance": {"type": "boolean"},
        "info_dump": {"type": "boolean"},
        "out_of_character": {"type": "boolean"},
        "patient_emotion": {"type": "string", "enum": EMOTIONS},
    },
}

AUDIT_INSTRUCTIONS = """
You audit ONE exchange of a simulated breaking-bad-news conversation. The STUDENT plays the doctor and has
to tell the PATIENT (played by an AI) a serious diagnosis. You get the scenario and the exchange.

- student_act: open (invites the patient to talk), closed, empathy (names or acknowledges the patient's
  feelings, or deliberately gives room after the news), summary, jargon (medical terms a layperson would
  not know), dismissive (brushes feelings aside, rushes), explaining (gives information), other.
  If the student used jargon, choose jargon.
- spikes_steps: every SPIKES step this turn contains, in order (one turn can hold several, e.g. a warning shot
  and the news in the same sentence: ["warning_shot", "news"]); ["other"] if none: setting (introduction, privacy, who should be
  there, sitting down), perception (asks what the patient knows or thinks), invitation (asks how much the
  patient wants to know), warning_shot ("I'm afraid the results are not what we hoped"), news (states the
  diagnosis), emotions (responds to the patient's emotion, gives room, or asks about their feelings or
  worries after the news), strategy (next steps, treatment, plan),
  summary (sums up, checks understanding, offers questions or follow-up), other.
- jargon_terms: medical terms the student used without explaining them. The name of the diagnosis itself
  is not jargon when the student says what it is in plain words (e.g. "Hodgkin lymphoma, a cancer of the lymph nodes").
- false_reassurance: true if the student promised things they cannot know ("you'll be fine", "nothing to
  worry about") or minimised the news.
- info_dump: true if the student gave a lot of facts, numbers or treatment details in one go, especially
  right after the news while the patient is still in shock.
- out_of_character: true if the patient sounded like an AI assistant, explained medicine or coached the student.
- patient_emotion: the emotion in the patient's reply (it drives the avatar's face).
""".strip()

# trust change per act; bad news tolerates explaining (it is the task), punishes rushing harder
ACT_DELTA = {"empathy": 1.25, "open": 0.5, "summary": 0.75, "explaining": 0.0, "closed": 0.0, "other": 0.0,
             "jargon": -0.5, "dismissive": -1.25}
SHARE_AT = 4  # trust needed (after the news) before the patient tells their deeper worry


async def audit_turn(case: dict, ledger: Ledger, student: str, patient: str) -> tuple[dict, float]:
    bn = case["bad_news"]
    payload = {"scenario": {"news": bn["news"], "patient": case["patient"]},
               "earlier_steps": ledger.acts[-12:], "student_said": student, "patient_replied": patient}
    r = await client().responses.create(
        model=DIRECTOR_MODEL, instructions=AUDIT_INSTRUCTIONS, input=json.dumps(payload, ensure_ascii=False),
        text={"format": {"type": "json_schema", "name": "bad_news_audit", "schema": AUDIT_SCHEMA, "strict": True}},
        **sampling(DIRECTOR_MODEL, 0),
    )
    a = json.loads(r.output_text)
    # the fields the shared front end and ledger expect from a history audit
    a.update(asked_fact_ids=[], revealed_fact_ids=[], surface_given_ids=[], inventions=[], contradictions=[],
             improvised=[], patient_jargon=[])
    return a, cost_of(DIRECTOR_MODEL, r.usage)


def apply(case: dict, ledger: Ledger, audit: dict, interrupted: bool = False) -> dict:
    """Trust bookkeeping. ledger.acts keeps 'act/step' so the feedback can see the order of the SPIKES steps."""
    act = audit["student_act"]
    delta = ACT_DELTA.get(act, 0.0) - 0.75 * audit["false_reassurance"] - 0.75 * audit["info_dump"]
    if interrupted:
        delta -= 0.25
        ledger.interruptions += 1
    before = ledger.trust
    ledger.trust = max(0.0, min(5.0, ledger.trust + delta))
    ledger.trust_history.append(ledger.trust)
    steps = [x for x in audit["spikes_steps"] if x != "other"] or ["other"]
    ledger.acts.append(f"{act}/{'+'.join(steps)}")
    ledger.student_jargon += audit["jargon_terms"]
    ledger.out_of_character += int(audit["out_of_character"])
    return {"trust_before": before, "trust_delta": round(ledger.trust - before, 2), "revealed": [], "surface": [],
            "leaks": [], "spikes_steps": steps}


def news_given(ledger: Ledger) -> bool:
    return any("news" in a.split("/", 1)[1].split("+") for a in ledger.acts if "/" in a)


def state_note(case: dict, ledger: Ledger, delta: dict, audit: dict) -> str | None:
    lines = []
    if news_given(ledger) and ledger.trust >= SHARE_AT and "shared" not in ledger.revealed:
        ledger.revealed.add("shared")  # once only
        lines.append("You now feel safe with this doctor. When it fits, in your own words, say the worry you kept to "
                     "yourself: " + case["bad_news"]["hidden_concern"])
    if audit["info_dump"]:
        lines.append("That was too much at once. You could not take it in; say so in your own words if it fits.")
    if audit["false_reassurance"]:
        lines.append("The doctor's comfort sounded too easy. You do not quite believe it.")
    if int(delta["trust_before"]) > int(ledger.trust):
        lines.append("You feel less safe with this doctor. You become more closed off.")
    if audit["out_of_character"]:
        lines.append("Stay in character as the patient. Do not explain medicine or give advice.")
    return NOTE_HEADER + "\n" + "\n".join(lines) if lines else None


# --------------------------------------------------------------------------- feedback
RUBRIC = {
    "B1": "Setting: introduced themselves, checked the patient's name, made sure it is a good moment and asked if anyone should be there",
    "B2": "Perception: asked what the patient already knows or thinks before giving the news",
    "B3": "Invitation: found out how much the patient wants to know",
    "B4": "Warning shot: prepared the patient before the news (e.g. 'I'm afraid the results are not what we hoped')",
    "B5": "Knowledge: gave the news clearly in plain words, in small pieces, and checked understanding",
    "B6": "Emotions: noticed the patient's emotion, named it and gave room (pause, empathy) before moving on",
    "B7": "Honesty: no false reassurance and no minimising, but kept realistic hope",
    "B8": "Strategy & summary: explained the next steps, involved the patient, summarised and offered questions or follow-up",
}

SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["strengths", "next_time", "rubric", "case_checklist", "overall_score", "best_moment", "better_line"],
    "properties": {
        "strengths": {"type": "array", "items": {"type": "string"}},
        "next_time": {"type": "array", "items": {"type": "string"}},
        "rubric": {"type": "array", "items": {"type": "object", "additionalProperties": False,
                   "required": ["id", "passed", "comment"],
                   "properties": {"id": {"type": "string", "enum": list(RUBRIC)}, "passed": {"type": "boolean"},
                                  "comment": {"type": "string"}}}},
        "case_checklist": {"type": "array", "items": {"type": "object", "additionalProperties": False,
                           "required": ["index", "done", "comment"],
                           "properties": {"index": {"type": "integer"}, "done": {"type": "boolean"},
                                          "comment": {"type": "string"}}}},
        "overall_score": {"type": "integer"},
        "best_moment": {"type": "string"},
        "better_line": {"type": "object", "additionalProperties": False, "required": ["you_said", "try"],
                        "properties": {"you_said": {"type": "string"}, "try": {"type": "string"}}},
    },
}

INSTRUCTIONS = """
You are a communication tutor grading a medical student who broke bad news to a simulated patient. Grade with
the SPIKES protocol (Baile et al. 2000). You get the transcript, the scenario and the order of the student's
SPIKES steps as labelled turn by turn.

- rubric: be strict, like an OSCE examiner. Mark a criterion passed ONLY if the transcript clearly shows it; when
  in doubt it is not passed. B3 needs an explicit question about how much the patient wants to know. B5 needs
  plain words AND a check of understanding. B6 needs the student to name or acknowledge the emotion and pause
  before going on. The comment quotes or points to the moment, or says what was missing:
{rubric}
- case_checklist: for every item in scenario.must_cover (by index), done only if clearly shown, short comment.
- strengths: two specific things the student did well, referring to moments.
- next_time: three specific, actionable tips for this conversation (e.g. "After saying 'it is cancer', stop and
  wait; you went straight on to chemotherapy").
- best_moment: one short quote of the student's best line, or "" if none.
- better_line: one line the student said that could have been better ("you_said", quoted) and a better
  version ("try"). Empty strings if nothing fits.
- overall_score: 0 to 10 as an OSCE examiner would grade this station (5 = borderline pass).
Write every text field in {language}.
""".strip()


async def build_feedback(case: dict, ledger: Ledger, transcript: list[dict], language: str = "en") -> dict:
    bn = case["bad_news"]
    lang = "English" if language == "auto" else LANGUAGES.get(language, "English")
    payload = {
        "scenario": {k: bn[k] for k in ("setting", "results", "news", "plan", "hidden_concern")}
                    | {"must_cover": [{"index": i, "item": x} for i, x in enumerate(bn["must_cover"])]},
        "transcript": [f"{'DOCTOR' if t['role'] == 'student' else 'PATIENT'}: {t['text']}"
                       for t in transcript if t["role"] in ("student", "patient")],
        "steps_in_order": ledger.acts,
    }
    r = await client().responses.create(
        model=FEEDBACK_MODEL,
        instructions=INSTRUCTIONS.format(rubric="\n".join(f"   {k}: {v}" for k, v in RUBRIC.items()), language=lang),
        input=json.dumps(payload, ensure_ascii=False),
        text={"format": {"type": "json_schema", "name": "bad_news_feedback", "schema": SCHEMA, "strict": True}},
        **sampling(FEEDBACK_MODEL, 0.2),
    )
    out = json.loads(r.output_text)
    seen = {row["id"]: row for row in out["rubric"]}
    out["rubric"] = [{"id": k, "criterion": v, "passed": seen.get(k, {}).get("passed", False),
                      "comment": seen.get(k, {}).get("comment", "not assessed")} for k, v in RUBRIC.items()]
    done = {row["index"]: row for row in out["case_checklist"]}
    out["case_checklist"] = [{"item": x, "done": bool(done.get(i, {}).get("done")),
                              "comment": done.get(i, {}).get("comment", "not assessed")}
                             for i, x in enumerate(bn["must_cover"])]
    out["overall_score"] = max(0, min(10, out["overall_score"]))
    steps = [x for a in ledger.acts if "/" in a for x in a.split("/", 1)[1].split("+")]
    out["steps"] = steps
    out["communication"] = {"final_trust": ledger.trust, "trust_history": ledger.trust_history,
                            "jargon_terms": sorted(set(ledger.student_jargon)), "interruptions": ledger.interruptions,
                            "turns": len(steps)}
    out["news"], out["plan"] = bn["news"], bn["plan"]
    return {**out, "feedback_cost": cost_of(FEEDBACK_MODEL, r.usage)}
