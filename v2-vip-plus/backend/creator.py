"""Patient Constructor: teachers describe a patient in a few lines and get a full case file.

generate  brief (+ optional personality preset and voice)  -> case JSON in the same format as cases/*.json
remix     existing case + what to change                    -> new case JSON
          mode "personality": same disease and facts, different character (wording changes, medicine doesn't)
          mode "voice":       same everything, new voice and speaking style
          mode "story":       same medical case, different life (name, job, family, details)
          mode "free":        any instruction, e.g. "make it a woman with atypical symptoms"
validate  normalises the LLM output and rejects files the patient engine cannot use
"""

import json
import re
import unicodedata

from backend.config import REALTIME_VOICES, TEXT_MODEL
from backend.exam import EXAM_SCHEMA, INVEST_SCHEMA, exam_of
from backend.voices import ACCENTS
from backend.llm import client, cost_of, sampling

MALE_VOICES = {"ash", "ballad", "echo", "verse", "cedar"}
FEMALE_VOICES = {"coral", "sage", "shimmer", "marin"}
# The departments of a typical teaching hospital, i.e. the rotations a student can practise.
SPECIALTIES = [
    "cardiology", "pulmonology", "gastroenterology", "nephrology", "endocrinology", "rheumatology",
    "hematology & oncology", "infectious diseases", "geriatrics", "general medicine",
    "neurology", "psychiatry", "dermatology",
    "general surgery", "orthopedics & trauma", "urology",
    "gynecology & obstetrics", "pediatrics", "ENT", "ophthalmology", "emergency medicine",
]
SECTIONS = ["complaint", "hpi", "pmh", "meds", "social", "family", "ice"]
AVATAR_OPTIONS = {
    "skin": ["light", "fair", "medium", "olive", "brown", "dark"],
    "hair_style": ["bald", "short", "receding", "side_part", "curly", "bob", "long", "bun", "headscarf"],
    "hair_color": ["black", "dark_brown", "brown", "blonde", "red", "grey", "white"],
    "facial_hair": ["none", "stubble", "moustache", "beard"],
}

PERSONALITIES = {
    "downplayer": {"traits": ["dry humour", "deflects with jokes", "hates fuss", "proud of never being ill"],
                   "speech": "Short sentences, plain words, minimises everything.",
                   "under_pressure": "get even shorter and change the subject"},
    "catastrophiser": {"traits": ["anxious", "imagines the worst", "apologises a lot", "asks if it is serious"],
                       "speech": "Quick, a little breathless, many questions back to the doctor.",
                       "under_pressure": "panic a bit and ramble"},
    "rambler": {"traits": ["chatty", "drifts into long irrelevant stories", "friendly", "loses the thread"],
                "speech": "Long winding answers full of side stories; the student must steer.",
                "under_pressure": "tell an even longer story"},
    "irritable": {"traits": ["impatient", "annoyed at waiting", "distrusts doctors", "softens if respected"],
                  "speech": "Curt, a bit sarcastic, sighs a lot.",
                  "under_pressure": "get openly annoyed and threaten to leave"},
    "shy": {"traits": ["quiet", "embarrassed about the problem", "avoids eye contact", "needs encouragement"],
            "speech": "Very short, hesitant answers with long pauses.",
            "under_pressure": "go almost silent"},
    "dr_google": {"traits": ["has read everything online", "suggests own diagnoses", "wants specific tests"],
                  "speech": "Confident, quotes websites, uses half-understood medical words.",
                  "under_pressure": "insist on what they read online"},
    "stoic": {"traits": ["calm", "old-fashioned", "does not complain", "very polite"],
              "speech": "Measured, formal, understates pain.",
              "under_pressure": "become even more formal and polite"},
}

_S = {"type": "string"}
_SL = {"type": "array", "items": _S}
CASE_SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["id", "teaching_goal", "patient", "voice", "personality", "opening_line", "trust", "facts",
                 "negatives", "unknown_policy", "may_improvise", "patient_questions", "red_flags", "avatar", "exam",
                 "specialty", "diagnosis", "checklist"],
    "properties": {
        "specialty": {"type": "string", "enum": SPECIALTIES},
        "diagnosis": {"type": "object", "additionalProperties": False, "required": ["main", "differentials"],
                      "properties": {"main": _S, "differentials": _SL}},
        "checklist": _SL,
        "id": _S, "teaching_goal": _S, "opening_line": _S, "unknown_policy": _S,
        "patient": {"type": "object", "additionalProperties": False,
                    "required": ["name", "age", "sex", "job", "lives_with"],
                    "properties": {"name": _S, "age": {"type": "integer"}, "sex": {"type": "string", "enum": ["male", "female"]},
                                   "job": _S, "lives_with": _S}},
        "voice": {"type": "object", "additionalProperties": False, "required": ["openai_voice", "style", "accent"],
                  "properties": {"openai_voice": {"type": "string", "enum": REALTIME_VOICES}, "style": _S,
                                 "accent": {"type": "string", "enum": ACCENTS}}},
        "personality": {"type": "object", "additionalProperties": False,
                        "required": ["archetype", "traits", "speech", "under_pressure"],
                        "properties": {"archetype": _S, "traits": _SL, "speech": _S, "under_pressure": _S}},
        "trust": {"type": "object", "additionalProperties": False, "required": ["start", "max"],
                  "properties": {"start": {"type": "number"}, "max": {"type": "number"}}},
        "facts": {"type": "array", "items": {
            "type": "object", "additionalProperties": False,
            "required": ["id", "section", "tier", "truth", "lay", "chart", "surface", "min_trust"],
            "properties": {"id": _S, "section": {"type": "string", "enum": SECTIONS},
                           "tier": {"type": "integer", "enum": [1, 2, 3, 4]}, "truth": _S, "lay": _S, "chart": _S,
                           "surface": _S, "min_trust": {"type": "number"}}}},
        "negatives": _SL, "may_improvise": _SL, "patient_questions": _SL, "red_flags": _SL,
        "avatar": {"type": "object", "additionalProperties": False,
                   "required": [*AVATAR_OPTIONS, "glasses"],
                   "properties": {**{k: {"type": "string", "enum": v} for k, v in AVATAR_OPTIONS.items()},
                                  "glasses": {"type": "boolean"}}},
        "exam": EXAM_SCHEMA,
    },
}

FORMAT_RULES = f"""
A case file drives a voice-acted simulated patient for medical students practising history-taking.
Rules for the case file:
- 14 to 20 facts covering: complaint (1, tier 1), hpi (onset, character, site/radiation, timing,
  modifiers, severity, associated symptoms; tier 2), pmh, meds, social (smoking/alcohol/work),
  family, ice (idea, concern, expectation).
- Fact ids: short snake_case, unique (e.g. cc, onset, radiation, meds, smoking, fhx, ice_concern).
- tier 1: said to an open question (only the chief complaint "cc"). Its lay line names the main
          symptom only, vaguely, with NO onset, timing, severity or other details: those are tier 2.
  tier 2: said only when the student asks about that topic.
  tier 3: the patient first gives a vague "surface" answer, the truth only on follow-up. Use it for
          things patients minimise (smoking, alcohol, medication adherence, drugs). Needs "surface".
          The surface only plays down or dodges; it must not state a different fact (an ex-smoker does not
          say "now and then", someone on no pills does not mention vitamins). A plain negative such as
          "non-smoker" is tier 2, not tier 3.
  tier 4: private; only shared once the patient trusts the student (min_trust 4). Use for the hidden
          worry and emotionally loaded history. Needs min_trust.
  For other tiers set surface to "" and min_trust to 0.
- truth: the clinical fact. lay: how THIS patient would say it, in their personality's words,
  never medical jargon. chart: a short clinical label (jargon fine).
- negatives: 6 to 10 pertinent negatives the patient will deny. red_flags: ids of facts a student
  must not miss. may_improvise: harmless life topics the patient may invent details about.
- The medicine must be realistic and internally consistent. No contradictions between facts.
- patient.name: a realistic full name (first and last name) that fits the setting (default: Munich, Germany).
  If the brief gives a name, use exactly that name.
- voice.openai_voice must fit the patient's sex: male {", ".join(sorted(MALE_VOICES))}; female {", ".join(sorted(FEMALE_VOICES))};
  alloy is neutral. voice.style describes tone, pace and emotion; keep a normal talking pace
  (only very old or very ill patients speak slowly). voice.accent: how this person
  sounds when speaking English, fitting their background (a Munich clinic: many patients have a
  German, Bavarian, Turkish, Polish, Italian... accent; pick "no particular accent" only if it fits).
- opening_line: the patient's first words when the student walks in: a greeting plus at most a vague hint
  of why they came ("Hello... it's my belly, I think."), in character. No onset, location details, other
  symptoms or numbers: the student has to ask for those.
- Never split one fact into two (e.g. "meds_surface" + "meds"): a tier-3 fact already holds both
  the vague surface answer and the truth.
- avatar describes how the patient looks (consistent with age and sex).
- specialty: the rotation this patient belongs to.
- diagnosis.main: the most likely diagnosis; diagnosis.differentials: 2-4 important differentials.
- checklist: 6 to 10 case-specific content items an OSCE examiner would tick for THIS presentation,
  each a short action ("Asked whether the headache started suddenly (thunderclap)", "Asked about
  NSAID use", "Checked for neck stiffness"). Generic communication items do not belong here.
- exam: what the student finds on examination, consistent with the diagnosis: vital signs (hr, bp
  "systolic/diastolic", rr, spo2 %, temp °C), heart and lung auscultation (sound type + finding),
  abdominal palpation (tender + finding), the ECG (pattern + finding), the neurological exam (pupils,
  neck stiffness, finding) and skin inspection (a suspicious lesion with ABCD features, or none).
  Findings in clinical words.
- unknown_policy: what to say about symptoms not in the file (deny, never invent).
- trust: start 2 (1 for distrustful patients, 3 for open ones), max 5.
""".strip()


async def _complete(instructions: str, payload: dict) -> tuple[dict, float]:
    r = await client().responses.create(
        model=TEXT_MODEL,
        instructions=instructions,
        input=json.dumps(payload, ensure_ascii=False),
        text={"format": {"type": "json_schema", "name": "case", "schema": CASE_SCHEMA, "strict": True}},
        **sampling(TEXT_MODEL, 0.7),
    )
    return json.loads(r.output_text), cost_of(TEXT_MODEL, r.usage)


INVEST_RULES = """You write the investigation results for a teaching case (a simulated patient for medical
students). They must fit the case's diagnosis, history and examination findings exactly; never contradict them.
- bloods: the panel a doctor would order for this complaint (8 to 14 items, e.g. Hb, WBC, platelets, CRP, sodium,
  potassium, creatinine, glucose, plus what this case needs: troponin, lipase, liver tests, TSH, D-dimer, HbA1c...).
  Realistic values with units and reference ranges (European SI units); flag high/low correctly.
- urine: dipstick (and microscopy if relevant), 4 to 8 items.
- xray, ultrasound, ct, mri: a short radiology report (2 to 4 sentences) with the region examined. If the test
  would not show anything for this diagnosis, write a plausible normal report and abnormal=false.
- indicated: true only if a careful doctor would order it at this point for this presentation. Over-ordering
  (e.g. MRI for reflux) must be indicated=false, even when the result is normal.
- summary (labs): one plain sentence for the student, e.g. "Raised CRP and white cells, otherwise normal."
Results are what the test shows, not the diagnosis: never name the diagnosis in a report unless a radiologist
would (e.g. "appendix 9 mm, non-compressible, periappendiceal fat stranding" is fine)."""


async def generate_investigations(case: dict) -> tuple[dict, float]:
    payload = {k: case.get(k) for k in ("patient", "specialty", "diagnosis", "facts", "negatives", "exam")}
    r = await client().responses.create(
        model=TEXT_MODEL, instructions=INVEST_RULES, input=json.dumps(payload, ensure_ascii=False),
        text={"format": {"type": "json_schema", "name": "investigations", "schema": INVEST_SCHEMA, "strict": True}},
        **sampling(TEXT_MODEL, 0.3),
    )
    return json.loads(r.output_text), cost_of(TEXT_MODEL, r.usage)


DIFFICULTY = {
    "easy": "Easy case: a cooperative patient who answers clearly; at most one tier-3 fact; trust.start 3.",
    "medium": "Medium case: the usual mix; one or two tier-3 facts and a private worry (tier 4); trust.start 2.",
    "hard": "Hard case: the patient plays things down or wanders off; three tier-3 facts, two tier-4 facts and "
            "a red flag they only mention when asked precisely; trust.start 1.5.",
}


async def generate_case(brief: str, personality: str | None = None, voice: str | None = None,
                        rotation: str | None = None, diagnosis: str = "", difficulty: str = "medium",
                        ) -> tuple[dict, float]:
    payload = {"teacher_brief": brief or "(none: invent a realistic patient for the rotation and diagnosis below)",
               "difficulty": DIFFICULTY.get(difficulty, DIFFICULTY["medium"])}
    from backend.cases import list_cases, load_case
    payload["names_already_used"] = ("pick a first AND last name that differ from all of these: "
                                     + ", ".join(c["name"] for c in list_cases()))
    if rotation in SPECIALTIES:
        payload["rotation"] = rotation
    if diagnosis:
        payload["diagnosis"] = diagnosis
    elif not brief:
        have = [load_case(c["id"]).get("diagnosis", {}).get("main", "") for c in list_cases()
                if c["specialty"] == rotation]
        payload["diagnosis"] = ("choose a common, teachable diagnosis for this rotation that a student should "
                                "recognise from the history; not one of: " + "; ".join(have))
    if personality in PERSONALITIES:
        payload["personality_preset"] = {"archetype": personality, **PERSONALITIES[personality]}
    if voice in REALTIME_VOICES:
        payload["voice"] = voice
    instructions = (FORMAT_RULES + "\n\nWrite a complete, realistic case file from the teacher's brief. Fill in "
                    "everything the brief leaves open. Use the personality preset and voice if given.")
    case, cost = await _complete(instructions, payload)
    case = validate_case(case)
    case["investigations"], c2 = await generate_investigations(case)
    return case, cost + c2


REMIX_GOALS = {
    "personality": "Give the patient a different personality. Keep the person (name, age, sex, job, family) and "
                   "every fact's medical content; rewrite lay, surface, opening_line, patient_questions, "
                   "voice.style and personality to fit the new character.",
    "voice": "Change only the voice: pick a different openai_voice and write a new voice.style. Keep everything else.",
    "story": "Give the patient a different life: new name, job, family, home and improvised topics, and rewrite the "
             "social facts and lay phrasing to match. Keep the disease and all other medical facts.",
    "free": "Apply the teacher's instruction. Keep the case realistic and consistent.",
}

async def remix_case(case: dict, mode: str, instruction: str = "", personality: str | None = None,
                     voice: str | None = None) -> tuple[dict, float]:
    if mode not in REMIX_GOALS:
        raise ValueError(f"unknown remix mode {mode!r}")
    payload = {"current_case": case, "teacher_instruction": instruction}
    if personality in PERSONALITIES:
        payload["personality_preset"] = {"archetype": personality, **PERSONALITIES[personality]}
    if voice in REALTIME_VOICES:
        payload["voice"] = voice
    instructions = FORMAT_RULES + "\n\nReturn the full updated case file. " + REMIX_GOALS[mode]
    new, cost = await _complete(instructions, payload)
    new = validate_case(new)
    if mode == "voice":
        return validate_case({**case, "voice": new["voice"]}), cost
    if mode == "personality":
        # Same disease: keep exactly the original facts and their medical content; only the wording may change.
        reworded = {f["id"]: f for f in new["facts"]}
        facts = []
        for orig in case["facts"]:
            f = dict(orig)
            if orig["id"] in reworded:
                f["lay"] = reworded[orig["id"]]["lay"] or orig["lay"]
                if orig["tier"] == 3 and reworded[orig["id"]].get("surface"):
                    f["surface"] = reworded[orig["id"]]["surface"]
            facts.append(f)
        new["facts"] = facts
        new["negatives"], new["red_flags"] = case["negatives"], case["red_flags"]
        new["teaching_goal"], new["patient"] = case["teaching_goal"], case["patient"]
        new["avatar"] = case.get("avatar", new["avatar"])
    return validate_case(new), cost


def slug(text: str) -> str:
    text = unicodedata.normalize("NFKD", text.replace("ß", "ss")).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:48] or "patient"


def _merge_split_facts(facts: list[dict]) -> list[dict]:
    """Models sometimes split one fact into "x_surface" (the vague answer) and "x" (the truth).
    The engine needs one fact: a tier-3 fact holds both. A tier-4 "x" stays private and the copy is dropped."""
    by_id = {str(f.get("id", "")): f for f in facts}
    out = []
    for f in facts:
        fid = str(f.get("id", ""))
        if fid.endswith("_surface") and fid[:-8] in by_id:
            continue  # folded into its partner below
        if fid.endswith("_surface"):
            f = {**f, "id": fid[:-8]}  # no partner: it simply is the fact
        partner = by_id.get(fid + "_surface")
        if partner and int(f.get("tier", 2)) != 4:
            f = {**f, "tier": 3, "surface": partner.get("surface") or partner.get("lay") or partner.get("truth")}
        out.append(f)
    return out


def validate_case(case: dict) -> dict:
    """Normalise a case file and raise ValueError if the patient engine could not use it."""
    case = json.loads(json.dumps(case))  # deep copy
    case["exam"] = exam_of(case)  # older case files have no exam block: normal findings
    case.setdefault("specialty", "general medicine")
    if case["specialty"] not in SPECIALTIES:
        case["specialty"] = "general medicine"
    case.setdefault("diagnosis", {"main": case.get("teaching_goal", ""), "differentials": []})
    case["checklist"] = [str(x).strip() for x in case.get("checklist", []) if str(x).strip()]
    for key in CASE_SCHEMA["required"]:
        if key not in case:
            raise ValueError(f"missing field: {key}")
    if not case["facts"]:
        raise ValueError("the case has no facts")
    case["facts"] = _merge_split_facts(case["facts"])
    seen = set()
    for f in case["facts"]:
        f["id"] = re.sub(r"[^a-z0-9_]+", "_", str(f.get("id", "")).lower()).strip("_")
        if not f["id"] or f["id"] in seen:
            raise ValueError(f"fact ids must be unique and non-empty (problem: {f['id']!r})")
        seen.add(f["id"])
        if f.get("section") not in SECTIONS:
            raise ValueError(f"fact {f['id']}: section must be one of {', '.join(SECTIONS)}")
        f["tier"] = int(f.get("tier", 2))
        if f["tier"] not in (1, 2, 3, 4):
            raise ValueError(f"fact {f['id']}: tier must be 1-4")
        for k in ("truth", "lay", "chart"):
            f[k] = str(f.get(k) or "").strip()
        if not f["truth"]:
            raise ValueError(f"fact {f['id']}: truth is empty")
        f["lay"] = f["lay"] or f["truth"]
        f["chart"] = f["chart"] or f["truth"]
        if f["tier"] == 3:
            if not str(f.get("surface") or "").strip():
                raise ValueError(f"fact {f['id']}: tier-3 facts need a surface answer")
        else:
            f.pop("surface", None)
        if f["tier"] == 4:
            f["min_trust"] = float(f.get("min_trust") or 4)
        else:
            f.pop("min_trust", None)
    case["red_flags"] = sorted({r[:-8] if r.endswith("_surface") else r for r in case.get("red_flags", [])} & seen)
    if case["voice"].get("accent") not in ACCENTS:
        case["voice"]["accent"] = ACCENTS[0]
    voice, sex = case["voice"].get("openai_voice"), case["patient"].get("sex")
    if voice not in REALTIME_VOICES or (sex == "female" and voice in MALE_VOICES) or (sex == "male" and voice in FEMALE_VOICES):
        case["voice"]["openai_voice"] = "ash" if sex == "male" else "coral"
    case["trust"] = {"start": max(0.0, min(5.0, float(case["trust"].get("start", 2)))), "max": 5}
    case["patient"]["age"] = int(case["patient"]["age"])
    av = case.get("avatar") or {}
    case["avatar"] = {k: av.get(k) if av.get(k) in opts else opts[1] for k, opts in AVATAR_OPTIONS.items()}
    case["avatar"]["glasses"] = bool(av.get("glasses"))
    case["id"] = slug(case["patient"]["name"])  # files are named after the patient
    return case
