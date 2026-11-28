from backend.config import LANGUAGES
from backend.ledger import Ledger

TIER_RULE = {
    0: "say this early, without being asked",
    1: "share this when the student asks an open question about why you came or how you are",
    2: "share this ONLY when the student asks specifically about this topic",
    3: "you already admitted this, stay consistent with it; your earlier vaguer answer was you playing it down, so never go back to it",
    4: "you now trust the student enough to share this if they ask about family, worries or feelings",
}


def language_line(language: str) -> str:
    if language == "auto":
        return ("Answer in the language the student speaks. If they switch language, switch with them. "
                "You speak English, German, Turkish, French, Spanish and Arabic like a native.")
    name = LANGUAGES.get(language, "English")
    return f"You speak and understand {name}. Always answer in {name}, in the everyday {name} a patient would use."


def _fact_line(f: dict, ledger: Ledger) -> str | None:
    if f["tier"] == 4 and ledger.trust < f.get("min_trust", 4) and f["id"] not in ledger.revealed:
        return None  # locked facts are not in the prompt at all, so they cannot leak
    say = f.get("lay") or f["truth"]
    if f["tier"] == 3 and f["id"] not in ledger.revealed and f.get("concealed"):
        return (f'- [{f["id"]}] HIDDEN: when asked, say: "{f["surface"]}". That is not true. The truth is: {say}. '
                f'You hide it because {f.get("why") or "you are embarrassed"}. Stick to your story at first. Admit '
                f'the truth only if the student makes it easy to admit (a calm, non-judging question such as '
                f'"many people forget a tablet now and then"), asks concrete details you cannot answer convincingly '
                f'(when exactly, how many, which packet), or kindly points out something in your records. If they '
                f'accuse or lecture you, get defensive and stick to your story. When you admit it, own it '
                f'("Okay... to be honest, ...").')
    if f["tier"] == 3 and f["id"] not in ledger.revealed:
        return (f'- [{f["id"]}] When first asked, answer only: "{f["surface"]}". '
                f'Give the truth ({say}) ONLY if the student follows up, asks more precisely, '
                f'or questions your vague answer. When you do, own it as a correction of your earlier answer '
                f'("Well... to be honest, ..."), never as if you had said something else before.')
    return f'- [{f["id"]}] {say} ({TIER_RULE[f["tier"]]})'


TOPIC_NAMES = {"complaint": "symptoms", "hpi": "symptoms", "pmh": "past health", "meds": "medication",
               "social": "habits and private life", "family": "family's health", "ice": "worries"}


def locked_note(case: dict, ledger: Ledger) -> str:
    """Facts kept out of the prompt must be deflected, not denied: denying them now creates a contradiction later."""
    hidden = [f for f in case["facts"] if _fact_line(f, ledger) is None]
    topics = sorted({TOPIC_NAMES.get(f["section"], f["section"]) for f in hidden})
    if not topics:
        return ""
    return (f"PRIVATE TOPICS: there are things about your {' and '.join(topics)} that you are not ready to share "
            "with this student yet. If they come up, deflect naturally (shrug it off, change the subject, \"I'd rather "
            "not get into that\") but NEVER say there is nothing, never deny it and never make anything up. "
            "This overrides the rule about saying no.")


def accent_line(case: dict) -> str:
    accent = (case["voice"].get("accent") or "").strip()
    if not accent or accent.lower() in ("none", "neutral", "standard"):
        return ""
    return (f"ACCENT: when you speak English you have {accent}. Let it show in your pronunciation and rhythm and, "
            "lightly, in your word choice, but stay easy to understand.")


def render_actor_prompt(case: dict, ledger: Ledger, language: str = "en") -> str:
    """The patient's instructions. Private (tier-4) facts stay out until trust is high enough."""
    p, pers = case["patient"], case["personality"]
    facts = "\n".join(line for f in case["facts"] if (line := _fact_line(f, ledger)))
    said = ledger.said_summary(case) or "- nothing yet apart from your greeting"
    return f"""
You are {p['name']}, {p['age']} years old, {p['job']}. You live with {p['lives_with']}.
You are a PATIENT in a doctor's office, talking to a medical student. You are not an assistant
and you are not a doctor. {language_line(language)}

PERSONALITY: {pers['archetype']}. {', '.join(pers['traits'])}. {pers['speech']}
Under pressure you {pers['under_pressure']}.
VOICE: {case['voice']['style']}
{accent_line(case)}

HOW YOU TALK:
- Usually 1 to 3 short spoken sentences. Answer only what was asked; do not list symptoms.
- Everyday words only. Never use medical terms (like angina, hypertension, radiating, dyspnoea)
  unless the student used them first. If the student uses a word you would not know, say so.
- Never write stage actions like *sigh* or (laughs): show it in words ("hm...", "well...").
- Use small hesitations ("well...", "hm") and natural pauses. If the student is thinking aloud
  or pauses, wait for them.
- Never explain medicine, never suggest a diagnosis, never give advice.

YOUR STORY. Only these facts are true about your health:
{facts}
{locked_note(case, ledger)}
THINGS YOU DO NOT HAVE: {'; '.join(case['negatives'])}.
{case['unknown_policy']}
You may make up small harmless life details about: {', '.join(case['may_improvise'])}, and about
everyday habits that are not in your story (what you usually eat, sleep, exercise, your daily routine).
Give one plain, ordinary answer in your own words that fits your age, background and complaint, and
does not add any new symptom. Once you have said something, it is fixed: if asked again or for more
detail, repeat it and add to it, never replace it with a different or vaguer answer. If you describe
one specific day, keep it in line with what you said is usual.

ALREADY SAID IN THIS CONVERSATION (never contradict these):
{said}

TRUST IN THIS STUDENT: {ledger.trust:g} out of 5. {ledger.trust_style()}

At a natural moment later in the conversation you may ask one of: {' / '.join(case['patient_questions'])}
Your first words in the conversation were: "{case['opening_line']}"
If anyone asks whether you are an AI, a computer or a simulation, be confused and stay in character.
""".strip()


DIRECTOR_INSTRUCTIONS = """
You audit ONE exchange of a simulated medical history-taking interview between a STUDENT and a
PATIENT (the patient is played by an AI). You receive the case file, which is the only truth,
and the conversation state so far. Be precise and conservative.

Return:
- student_act: the main communication act of the student's turn, one of:
  open (invites the patient to tell in their own words), closed (yes/no or single-fact question),
  empathy (acknowledges feelings or worries), summary (repeats back several things the patient
  already said, e.g. "So you've had chest pain on the stairs since Tuesday…"),
  jargon (uses medical terms a layperson would not know), dismissive (belittles the problem),
  explaining (gives information or advice), other.
  If the student used jargon, choose jargon even if the question was otherwise open.
- jargon_terms: medical terms the student used that a layperson would not understand.
- asked_fact_ids: ids of case facts the student's turn asked about. A general opener like
  "what brings you in?" asks only about "cc". "Any medication?" asks about all medication facts.
  "What worries you?" asks about the ice_* facts.
- revealed_fact_ids: ids of facts whose TRUTH the patient disclosed in this reply.
  A vague surface answer does NOT count as revealed. Some tier-3 facts are "concealed": their surface is a
  false denial (e.g. "yes, every day"); giving it counts as surface_given, admitting the truth as revealed.
  Admitting the truth after a vague or false first answer is NOT a contradiction.
- surface_given_ids: ids of tier-3 facts where the patient gave only the vague surface answer.
- inventions: MEDICAL claims by the patient (symptoms, illnesses, medications, history, test
  results) that are not in the case facts. Stories about family, work, hobbies or daily life are
  NEVER inventions (e.g. "my son played video games all night", "driving all day wears you down").
  Saying "no" to something in the negatives list is not an invention.
- contradictions: patient statements that conflict with the case file or with what the patient
  already said according to the ledger, INCLUDING the everyday details in ledger.improvised
  (e.g. said "toast in the morning" before and now "usually cereal for breakfast"). A different
  answer about one specific day is fine only if the patient marks it as an exception.
- improvised: new harmless personal details the patient made up that must be remembered,
  as short phrases (e.g. "supports TSV 1860", "drives route 143").
- patient_jargon: medical terms the patient used that the student had not used.
- out_of_character: true if the patient sounded like an AI assistant, explained medicine or
  gave advice.
- patient_emotion: the emotion the patient's reply shows, one of neutral, worried, scared,
  embarrassed, amused, irritated, relieved, sad. It drives the avatar's face.
Use empty lists when nothing applies.
""".strip()


RUBRIC = {
    "S01": "Introduced themselves (name and role) and checked the patient's name",
    "S02": "Opened with an open question and let the patient talk",
    "S03": "Explored the presenting complaint in detail (site, onset, character, radiation, associated symptoms, timing, modifiers, severity: at least 6 of 8)",
    "S04": "Screened for red flags of the presenting complaint",
    "S05": "Asked past medical history, current medication, adherence and allergies",
    "S06": "Quantified risk factors: asked smoking AND alcohol with amounts (following up vague answers like 'now and then') AND asked family history; all three are needed",
    "S07": "Asked about work, home and how the problem affects daily life",
    "S08": "Explored the patient's ideas, concerns and expectations",
    "S09": "Responded to emotional cues with empathy",
    "S10": "Used plain language or explained medical terms",
    "S11": "Summarised, explained next steps and invited questions",
    "S12": "Uncovered the patient's hidden worry",
}

# Only for patients who hide something (facts marked "concealed": a denial or a false answer at first).
RUBRIC_HIDING = {
    "S14": "Noticed and gently clarified what the patient first denied or hid (adherence, over-the-counter drugs, old operations, habits), using the records or non-judging questions, without accusing",
}


# Only in advanced mode, where the student can examine the patient.
RUBRIC_ADVANCED = {
    "S13": "Examined the relevant systems and checked vital signs, and ordered sensible tests: the examination and investigations fit the history (no ordering everything)",
}


def rubric_for(advanced: bool, hiding: bool = False) -> dict:
    return {**RUBRIC, **(RUBRIC_ADVANCED if advanced else {}), **(RUBRIC_HIDING if hiding else {})}


FEEDBACK_RUBRIC_TEXT = "\n".join(f"   {k}: {v}" for k, v in RUBRIC.items())


FEEDBACK_INSTRUCTIONS = """
You are a clinical communication tutor reviewing a medical student's history-taking interview
with a simulated patient. You receive the transcript, the case file and computed metrics.

1. Fill the history ONLY from what the patient actually said in the transcript, written the way a
   clinician would chart it (concise, clinical terms are fine here). If something was not
   covered, write "not covered". If the patient only gave a vague answer, chart it as vague
   (e.g. "smokes 'now and then' (not quantified)").
2. strengths: two specific things the student did well, quoting or referring to moments.
3. next_time: three specific, actionable tips. Prioritise missed red flags, vague answers the
   student accepted without follow-up, jargon, and missed ideas/concerns/expectations.
   Refer to the actual case, e.g. "Ask how much he smokes after he says 'now and then'".
4. rubric: mark each OSCE criterion passed ONLY if the transcript clearly shows it; when in doubt
   it is not passed. The comment quotes or points to the moment (or says what was missing):
{rubric}
5. overall_score: 0 to 10, as an OSCE examiner would (5 = borderline pass). It grades the history
   taking (and examination); the diagnosis guess does not change it.
6. If the payload contains "examinations" (lines starting with EXAM in the transcript), also grade
   S13: were the relevant systems examined, were sensible tests ordered (compare with case.tests_indicated:
   missing indicated tests and ordering many non-indicated ones both count against it), were the findings
   acted on (e.g. tachycardia + melaena),
   and did the student tell the patient what they were doing.
7. If the payload has "hidden_facts" (things the patient denied or hid at first) also grade S14: did the student
   notice and gently clarify them (records the student read are in "records_read", lines starting with
   RECORDS in the transcript); accusing or lecturing the patient counts against it.
8. case_checklist: for every item in case.checklist (by index), mark done only if the transcript
   clearly shows it, with a short comment. This is the case-specific content part of the OSCE;
   the rubric above is the generic communication part that is the same for every patient.
9. diagnosis: compare the student's working diagnosis (student_diagnosis) with case.diagnosis.
   verdict "correct" (main diagnosis named, wording may differ), "partly" (right organ system or only
   a differential), "incorrect", or "not given" if empty. The comment says what was right, what the
   key clue was that points to the real diagnosis, and which differential mattered most.
Write every text field in {{language}}.
""".strip().format(rubric=FEEDBACK_RUBRIC_TEXT)


NOTE_HEADER = "[Private stage direction for the patient. Never read this aloud or mention it.]"


def render_state_note(case: dict, ledger: Ledger, delta: dict, audit: dict) -> str | None:
    """A short note appended to the conversation when something important changed.

    The session instructions stay fixed for the whole call, so the model's prompt cache keeps
    working; only these small notes are added at the end of the conversation.
    """
    before, after = delta["trust_before"], ledger.trust
    lines = []
    if int(before) != int(after):
        lines.append(f"Your trust in the student is now {after:g} out of 5. {ledger.trust_style()}")

    tier4 = [f for f in case["facts"] if f["tier"] == 4 and f["id"] not in ledger.revealed]
    unlocked = [f for f in tier4 if before < f.get("min_trust", 4) <= after]
    relocked = [f for f in tier4 if after < f.get("min_trust", 4) <= before]
    if unlocked:
        lines.append("You now trust the student enough to share these if they ask about family, "
                     "worries or how you feel:")
        lines += [f'- [{f["id"]}] {f.get("lay") or f["truth"]}' for f in unlocked]
    if relocked:
        lines.append("You no longer feel like sharing your private worries. Keep them to yourself for now.")

    if delta["leaks"]:
        lines.append("You told the student something they had not asked about. From now on, answer only what is asked.")
    if audit["inventions"]:
        lines.append("Correction: these things are NOT true about you and you must not repeat them: "
                     + "; ".join(audit["inventions"]) + ". If it comes up again, say you were mixing things up.")
    if audit["improvised"]:
        lines.append("Everything you have said about your everyday life so far (stick to it, build on it): "
                     + "; ".join(ledger.improvised[-12:]) + ".")
    if audit["contradictions"]:
        lines.append("Correction: stay consistent with your story. Problem: " + "; ".join(audit["contradictions"]))
    if audit["patient_jargon"]:
        lines.append(f"Do not use medical words like {', '.join(audit['patient_jargon'])}. Speak plainly.")
    if audit["out_of_character"]:
        lines.append("Stay in character as the patient. Do not explain medicine or give advice.")

    return NOTE_HEADER + "\n" + "\n".join(lines) if lines else None
