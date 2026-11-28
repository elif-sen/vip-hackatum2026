"""Advanced mode: physical examination.

Each case may carry an `exam` block with what the student finds when they examine the patient. Missing
parts fall back to normal findings. The browser turns the findings into a stethoscope with heart and lung
sounds, a vital-signs monitor and an ECG trace; the patient reacts in character to being examined.
"""

EXAM_NAMES = {
    "vitals": "Vital signs",
    "heart": "Heart (stethoscope)",
    "lungs": "Lungs (stethoscope)",
    "abdomen": "Abdomen (palpation)",
    "ecg": "12-lead ECG",
    "neuro": "Neurological exam",
    "skin": "Skin inspection",
}
HEART_SOUNDS = ["normal", "murmur", "irregular", "quiet"]
LUNG_SOUNDS = ["normal", "crackles", "wheeze", "reduced"]
ECG_PATTERNS = ["sinus", "sinus_tachy", "st_depression", "st_elevation", "afib"]
PUPILS = ["equal", "unequal", "pinpoint", "dilated"]

_S, _N = {"type": "string"}, {"type": "number"}
EXAM_SCHEMA = {
    "type": "object", "additionalProperties": False, "required": list(EXAM_NAMES),
    "properties": {
        "vitals": {"type": "object", "additionalProperties": False, "required": ["hr", "bp", "rr", "spo2", "temp"],
                   "properties": {"hr": _N, "bp": _S, "rr": _N, "spo2": _N, "temp": _N}},
        "heart": {"type": "object", "additionalProperties": False, "required": ["sound", "finding"],
                  "properties": {"sound": {"type": "string", "enum": HEART_SOUNDS}, "finding": _S}},
        "lungs": {"type": "object", "additionalProperties": False, "required": ["sound", "finding"],
                  "properties": {"sound": {"type": "string", "enum": LUNG_SOUNDS}, "finding": _S}},
        "abdomen": {"type": "object", "additionalProperties": False, "required": ["tender", "finding"],
                    "properties": {"tender": {"type": "boolean"}, "finding": _S}},
        "ecg": {"type": "object", "additionalProperties": False, "required": ["pattern", "finding"],
                "properties": {"pattern": {"type": "string", "enum": ECG_PATTERNS}, "finding": _S}},
        "neuro": {"type": "object", "additionalProperties": False, "required": ["pupils", "neck_stiffness", "finding"],
                  "properties": {"pupils": {"type": "string", "enum": PUPILS}, "neck_stiffness": {"type": "boolean"},
                                 "finding": _S}},
        "skin": {"type": "object", "additionalProperties": False,
                 "required": ["lesion", "asymmetric", "irregular_border", "colours", "diameter_mm", "finding"],
                 "properties": {"lesion": {"type": "boolean"}, "asymmetric": {"type": "boolean"},
                                "irregular_border": {"type": "boolean"}, "colours": {"type": "integer"},
                                "diameter_mm": {"type": "number"}, "finding": _S}},
    },
}

NORMAL_EXAM = {
    "vitals": {"hr": 76, "bp": "126/80", "rr": 15, "spo2": 98, "temp": 36.8},
    "heart": {"sound": "normal", "finding": "Regular rhythm, normal S1 and S2, no murmurs"},
    "lungs": {"sound": "normal", "finding": "Vesicular breathing on both sides, no added sounds"},
    "abdomen": {"tender": False, "finding": "Soft, non-tender, no masses, normal bowel sounds"},
    "ecg": {"pattern": "sinus", "finding": "Sinus rhythm, normal axis, no ST changes"},
    "neuro": {"pupils": "equal", "neck_stiffness": False,
              "finding": "Alert and oriented, pupils equal and reactive, no focal deficit, no neck stiffness"},
    "skin": {"lesion": False, "asymmetric": False, "irregular_border": False, "colours": 1, "diameter_mm": 0,
             "finding": "No rash or suspicious lesions"},
}

REACTIONS = {
    "heart": "The student is listening to your heart with a stethoscope (cold metal on your chest).",
    "lungs": "The student asks you to breathe in deeply while they listen to your back with a stethoscope.",
    "vitals": "The student puts a blood-pressure cuff on your arm and a clip on your finger.",
    "abdomen": "The student presses on your belly with both hands.",
    "ecg": "The student sticks cold ECG electrodes on your chest and wrists.",
    "neuro": "The student shines a light in your eyes, tests your strength and gently bends your head forward.",
    "skin": "The student looks closely at your skin with a magnifying light.",
}


def exam_of(case: dict) -> dict:
    """The case's findings, with normal findings for anything the case does not specify."""
    exam = case.get("exam") or {}
    return {k: {**NORMAL_EXAM[k], **(exam.get(k) or {})} for k in NORMAL_EXAM}


def reaction_note(case: dict, part: str) -> tuple[str, bool]:
    """(note, react). The patient only reacts out loud when the examination finds pain, which is itself a
    finding (tender abdomen, neck stiffness). Otherwise the note just tells them it happened: no small talk."""
    what, pain = REACTIONS[part], ""
    if part == "neuro" and exam_of(case)["neuro"]["neck_stiffness"]:
        pain = " Bending your neck forward hurts a lot."
    if part == "abdomen" and exam_of(case)["abdomen"]["tender"]:
        pain = f" It hurts where they press ({exam_of(case)['abdomen']['finding']})."
    head = "[Private stage direction. Never read this aloud.] " + what
    if pain:
        return head + pain + " React with real pain in ONE short line or sound, then wait.", True
    return head + " Say nothing about it and wait for the student's next question.", False


# ---------------------------------------------------------------- investigations (advanced level)
# Ordered tests. Results live in the case file (`investigations`), written by the constructor together
# with the case so they match the diagnosis and the exam. Each test says whether it is indicated, so the
# feedback can tell sensible ordering from ordering everything.
TESTS = {
    "bloods": "Blood tests",
    "urine": "Urine test",
    "xray": "X-ray",
    "ultrasound": "Ultrasound",
    "ct": "CT scan",
    "mri": "MRI",
}
LAB_TESTS, IMAGING = ("bloods", "urine"), ("xray", "ultrasound", "ct", "mri")
_LAB = {"type": "object", "additionalProperties": False, "required": ["indicated", "summary", "items"],
        "properties": {"indicated": {"type": "boolean"}, "summary": _S,
                       "items": {"type": "array", "items": {
                           "type": "object", "additionalProperties": False,
                           "required": ["name", "value", "unit", "ref", "flag"],
                           "properties": {"name": _S, "value": _S, "unit": _S, "ref": _S,
                                          "flag": {"type": "string", "enum": ["normal", "high", "low"]}}}}}}
_IMG = {"type": "object", "additionalProperties": False, "required": ["indicated", "region", "abnormal", "report"],
        "properties": {"indicated": {"type": "boolean"}, "region": _S, "abnormal": {"type": "boolean"}, "report": _S}}
INVEST_SCHEMA = {"type": "object", "additionalProperties": False, "required": list(TESTS),
                 "properties": {k: (_LAB if k in LAB_TESTS else _IMG) for k in TESTS}}


def investigations_of(case: dict) -> dict | None:
    return case.get("investigations")


def test_summary(part: str, r: dict) -> str:
    if part in LAB_TESTS:
        abn = [f"{i['name']} {i['value']} {i['unit']} ({i['flag']})" for i in r["items"] if i["flag"] != "normal"]
        return r["summary"] + (f" Abnormal: {'; '.join(abn)}." if abn else "")
    return f"{r['region']}: {r['report']}"
