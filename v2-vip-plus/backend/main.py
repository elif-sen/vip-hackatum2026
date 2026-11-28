"""VIP backend: mints realtime voice sessions, audits turns, runs text mode, builds feedback,
hosts the Patient Constructor and the supervisor lab.

Run from the project root:  uvicorn backend.main:app --reload --port 8000
"""

import asyncio
import base64
import json
import os
from dataclasses import dataclass, field
from typing import Literal

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from backend import cascade, creator, progress
from backend.exam import EXAM_NAMES, exam_of, reaction_note
from backend.cases import list_cases, load_case, save_case
from backend.config import (LANGUAGES, OPENAI_API_KEY, REALTIME_MODEL, REALTIME_VOICES, RESULTS_DIR, TEXT_MODEL,
                            TRANSCRIBE_MODEL, WEB_DIR)
from backend.director import audit_turn
from backend.eval.robo_students import STYLES
from backend.eval.run_suite import run_suite, summarise
from backend.feedback import build_feedback
from backend.llm import MissingKey
from backend.prompts import render_state_note
from backend.supervisors import STRATEGIES, VOICE_STRATEGIES, Engine

app = FastAPI(title="VIP: Virtual Interview Patient")


@dataclass
class Session:
    case: dict
    engine: Engine  # holds the ledger; in text mode it also runs the turns
    mode: str
    language: str
    voice: str = "ash"
    voice_style: str = ""
    tts_queue: dict = field(default_factory=dict)  # token -> text waiting to be streamed as speech
    advanced: bool = False                         # advanced mode: physical examination is available
    exams: list[dict] = field(default_factory=list)
    transcript: list[dict] = field(default_factory=list)  # [{"role": "student"|"patient"|"note", "text": str}]
    text_cost: float = 0.0  # USD spent on text-model calls in voice mode (Director, feedback)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    @property
    def ledger(self):
        return self.engine.ledger

    @property
    def cost(self) -> float:
        return self.text_cost + self.engine.cost


SESSIONS: dict[str, Session] = {}


@app.exception_handler(MissingKey)
async def _missing_key(_, exc: MissingKey):
    return JSONResponse(status_code=400, content={"detail": str(exc)})


@app.exception_handler(ValueError)
async def _bad_value(_, exc: ValueError):
    return JSONResponse(status_code=422, content={"detail": str(exc)})


def _session(session_id: str) -> Session:
    s = SESSIONS.get(session_id)
    if s is None:
        raise HTTPException(404, "Unknown session. Start a new interview.")
    return s


def _case(case_id: str) -> dict:
    try:
        return load_case(case_id)
    except KeyError:
        raise HTTPException(404, f"Unknown case '{case_id}'")


# ---------------------------------------------------------------- info
@app.get("/api/health")
async def health():
    return {"has_key": bool(OPENAI_API_KEY), "realtime_model": REALTIME_MODEL, "text_model": TEXT_MODEL}


@app.get("/api/options")
async def options():
    return {"voices": REALTIME_VOICES, "languages": LANGUAGES, "strategies": STRATEGIES,
            "voice_strategies": list(VOICE_STRATEGIES), "personalities": list(creator.PERSONALITIES),
            "avatar": creator.AVATAR_OPTIONS, "styles": list(STYLES), "exams": EXAM_NAMES,
            "specialties": creator.SPECIALTIES}


@app.get("/api/cases")
async def cases():
    return list_cases()


@app.get("/api/cases/{case_id}")
async def get_case(case_id: str):
    return _case(case_id)


# ---------------------------------------------------------------- sessions
class SessionIn(BaseModel):
    case_id: str
    mode: Literal["voice", "text", "cascade"] = "voice"
    strategy: str = "director"
    language: str = "en"
    voice: str | None = None  # overrides the case's voice
    advanced: bool = False    # adds physical examination


@app.post("/api/session")
async def new_session(body: SessionIn):
    case = _case(body.case_id)
    if body.strategy not in STRATEGIES:
        raise HTTPException(422, f"Unknown strategy '{body.strategy}'")
    if body.language not in LANGUAGES:
        raise HTTPException(422, f"Unknown language '{body.language}'")
    strategy = body.strategy
    if body.mode == "voice" and strategy not in VOICE_STRATEGIES:
        strategy = "director"  # router and gate need to act before the reply, which realtime voice cannot wait for
    voice = body.voice if body.voice in REALTIME_VOICES else case["voice"]["openai_voice"]
    engine = Engine(case, strategy=strategy, language=body.language)

    out = {}
    if body.mode == "voice":
        if not OPENAI_API_KEY:
            raise MissingKey("OPENAI_API_KEY is not set. Copy .env.example to .env and add your key.")
        out["client_secret"] = await _mint_realtime_secret(engine.instructions, voice, body.language)
        out["realtime_model"] = REALTIME_MODEL
        opening = case["opening_line"]
        out["greeting_note"] = ("[Private stage direction. Never read this aloud.] The student has just come in. "
                                + (f'Greet them by saying exactly: "{opening}"' if body.language in ("en", "auto")
                                   else f'Greet them with this line, said naturally in your language: "{opening}"'))
    else:
        opening = await engine.greet()

    sid = os.urandom(8).hex()
    s = Session(case=case, engine=engine, mode=body.mode, language=body.language, voice=voice,
                voice_style=case["voice"]["style"], advanced=body.advanced)
    if body.mode == "cascade":
        out["audio_url"] = _queue_speech(sid, s, opening)
    s.transcript.append({"role": "patient", "text": opening})
    SESSIONS[sid] = s
    return {
        "session_id": sid,
        "mode": body.mode,
        "advanced": body.advanced,
        "strategy": strategy,
        "language": body.language,
        "voice": voice,
        "patient": {**case["patient"], "archetype": case["personality"]["archetype"]},
        "avatar": case.get("avatar"),
        "opening_line": opening,
        "ledger": engine.ledger.view(case),
        "text_cost": round(s.cost, 5),
        **out,
    }


async def _mint_realtime_secret(instructions: str, voice: str, language: str) -> str:
    """Ephemeral key for the browser's WebRTC call. The real API key never leaves the server."""
    transcription = {"model": TRANSCRIBE_MODEL}
    if language != "auto":
        transcription["language"] = language
    session = {
        "type": "realtime",
        "model": REALTIME_MODEL,
        "instructions": instructions,
        "audio": {
            "input": {
                "transcription": transcription,
                "noise_reduction": {"type": "near_field"},
                "turn_detection": {"type": "semantic_vad", "eagerness": "low",
                                   "create_response": True, "interrupt_response": True},
            },
            "output": {"voice": voice},
        },
    }
    async with httpx.AsyncClient(timeout=15) as http:
        r = await http.post(
            "https://api.openai.com/v1/realtime/client_secrets",
            headers={"Authorization": f"Bearer {OPENAI_API_KEY}"},
            json={"session": session},
        )
    if r.status_code >= 400:
        raise HTTPException(502, f"OpenAI refused the realtime session ({r.status_code}): {r.text[:500]}")
    return r.json()["value"]


# ---------------------------------------------------------------- voice turns
class TurnIn(BaseModel):
    session_id: str
    student: str
    patient: str
    interrupted: bool = False


@app.post("/api/turn")
async def turn(body: TurnIn):
    """Called by the browser after each voice exchange.

    Returns a stage-direction note when something important changed. The browser appends it to the
    realtime conversation as a system item; the session instructions are never rewritten.
    With strategy "none" the audit still runs (for the chart and feedback) but no note is sent.
    """
    s = _session(body.session_id)
    async with s.lock:  # audits must apply in order
        s.transcript += [{"role": "student", "text": body.student}, {"role": "patient", "text": body.patient}]
        audit, cost = await audit_turn(s.case, s.ledger, body.student, body.patient)
        s.text_cost += cost
        delta = s.ledger.apply(s.case, audit, body.interrupted)
        note = None if s.engine.strategy == "none" else render_state_note(s.case, s.ledger, delta, audit)
        if note:
            s.transcript.append({"role": "note", "text": note})
        return {"audit": audit, "delta": delta, "ledger": s.ledger.view(s.case),
                "note": note, "text_cost": round(s.cost, 5)}


# ---------------------------------------------------------------- text mode
class ChatIn(BaseModel):
    session_id: str
    text: str


@app.post("/api/chat")
async def chat(body: ChatIn):
    """Returns as soon as the reply exists; the Director's audit runs in the background (/api/settle)."""
    s = _session(body.session_id)
    async with s.lock:
        r = await s.engine.respond(body.text)
        s.transcript += [{"role": "student", "text": body.text}, {"role": "patient", "text": r["reply"]}]
        s.engine.settle_soon()
        return r


# ---------------------------------------------------------------- cascade voice
def _queue_speech(sid: str, s: Session, text: str) -> str:
    token = os.urandom(6).hex()
    s.tts_queue[token] = text
    s.engine.cost += cascade.tts_cost(text)
    return f"/api/cascade/audio/{sid}/{token}"


class CascadeIn(BaseModel):
    session_id: str
    audio_b64: str | None = None  # the student's recorded speech
    mime: str = "audio/webm"
    text: str | None = None       # or a typed question


@app.post("/api/cascade/turn")
async def cascade_turn(body: CascadeIn):
    """Speech in, speech out, with the full text engine (any supervisor) in the middle.

    Returns as soon as the reply text exists. The audio streams from audio_url, and the Director's audit
    runs in the background; fetch it from /api/cascade/settle.
    """
    s = _session(body.session_id)
    if s.mode != "cascade":
        raise HTTPException(422, "This session is not in cascade mode.")
    async with s.lock:
        timing = {}
        if body.audio_b64:
            audio = base64.b64decode(body.audio_b64)
            if len(audio) < 2000:
                return {"skipped": True}
            student, timing["stt_s"], c = await cascade.transcribe(audio, body.mime, s.language)
            s.engine.cost += c
            if not student:
                return {"skipped": True}
        elif body.text and body.text.strip():
            student = body.text.strip()
        else:
            raise HTTPException(422, "Send audio or text.")
        r = await s.engine.respond(student)
        s.transcript += [{"role": "student", "text": student}, {"role": "patient", "text": r["reply"]}]
        s.engine.settle_soon()
        timing["reply_s"] = r["reply_ms"] / 1000
        return {**r, "student": student, "audio_url": _queue_speech(body.session_id, s, r["reply"]),
                "timing": {k: round(v, 2) for k, v in timing.items()}}


@app.get("/api/cascade/audio/{session_id}/{token}")
async def cascade_audio(session_id: str, token: str):
    s = _session(session_id)
    text = s.tts_queue.pop(token, None)
    if text is None:
        raise HTTPException(404, "Audio already played or unknown.")
    return StreamingResponse(cascade.speak_stream(text, s.voice, s.voice_style), media_type="audio/mpeg")


class SettleIn(BaseModel):
    session_id: str


@app.post("/api/settle")
@app.post("/api/cascade/settle")
async def settle(body: SettleIn):
    """The Director's audit of the last reply: chart, trust, emotion for the avatar, correction note."""
    s = _session(body.session_id)
    r = await s.engine.settled()
    if r is None:
        raise HTTPException(409, "Nothing to settle yet.")
    if r["note"] and (not s.transcript or s.transcript[-1]["text"] != r["note"]):
        s.transcript.append({"role": "note", "text": r["note"]})
    return {**r, "ledger": s.ledger.view(s.case), "text_cost": round(s.cost, 5)}


# ---------------------------------------------------------------- examination (advanced mode)
class ExamIn(BaseModel):
    session_id: str
    part: str


@app.post("/api/exam")
async def examine(body: ExamIn):
    """The student examines one system. Returns the findings and the patient's reaction.

    Text and Voice+ get the reaction line here; realtime voice gets the stage-direction note to send itself.
    """
    s = _session(body.session_id)
    if not s.advanced:
        raise HTTPException(422, "Examination is only available in advanced mode.")
    if body.part not in EXAM_NAMES:
        raise HTTPException(422, f"Unknown examination '{body.part}'")
    exam = exam_of(s.case)
    finding = exam[body.part]
    note = reaction_note(s.case, body.part)
    async with s.lock:
        if body.part == "vitals":
            summary = (f"HR {finding['hr']}/min · BP {finding['bp']} · RR {finding['rr']}/min · "
                       f"SpO₂ {finding['spo2']}% · {finding['temp']} °C")
        elif body.part == "neuro":
            summary = (f"{finding['finding']}; pupils {finding['pupils']}; "
                       f"neck {'stiff (meningism)' if finding['neck_stiffness'] else 'supple'}")
        elif body.part == "skin" and finding["lesion"]:
            summary = (f"{finding['finding']} (A: {'asymmetric' if finding['asymmetric'] else 'symmetric'}, "
                       f"B: {'irregular' if finding['irregular_border'] else 'regular'} border, "
                       f"C: {finding['colours']} colour(s), D: {finding['diameter_mm']} mm)")
        else:
            summary = finding["finding"]
        s.exams.append({"part": body.part, "name": EXAM_NAMES[body.part], "finding": summary})
        s.transcript.append({"role": "exam", "text": f"{EXAM_NAMES[body.part]}: {summary}"})
        out = {"part": body.part, "name": EXAM_NAMES[body.part], "finding": finding, "summary": summary,
               "hr": exam["vitals"]["hr"], "rr": exam["vitals"]["rr"]}  # heart sounds and ECG run at the real rate
        if s.mode == "voice":
            return {**out, "note": note}
        line = await s.engine.react(note)
        s.transcript.append({"role": "patient", "text": line})
        out["reaction"] = line
        if s.mode == "cascade":
            out["audio_url"] = _queue_speech(body.session_id, s, line)
        return {**out, "text_cost": round(s.cost, 5)}


# ---------------------------------------------------------------- feedback
class FeedbackIn(BaseModel):
    session_id: str
    latencies: list[float] = []
    voice_cost: float = 0.0  # USD, computed in the browser from realtime usage events
    diagnosis: str = ""      # the student's working diagnosis and differentials


@app.post("/api/feedback")
async def feedback(body: FeedbackIn):
    s = _session(body.session_id)
    async with s.lock:
        await s.engine.settled()  # Voice+ may still be auditing the last reply
        report = await build_feedback(s.case, s.ledger, s.transcript, body.latencies, s.language, s.exams,
                                      body.diagnosis)
        s.text_cost += report.pop("feedback_cost")
        report["cost_usd"] = {"voice": round(body.voice_cost, 4), "text": round(s.cost, 4),
                              "total": round(body.voice_cost + s.cost, 4)}
        report["strategy"] = s.engine.strategy
        report["case"] = {"id": s.case["id"], "name": s.case["patient"]["name"],
                          "specialty": s.case.get("specialty", "general medicine"), "advanced": s.advanced}
        return report


# ---------------------------------------------------------------- my progress
class CoachIn(BaseModel):
    sessions: list[dict]
    language: str = "en"


@app.post("/api/progress/coach")
async def progress_coach(body: CoachIn):
    """Recurring mistakes and improvements across the sessions the student saved (not stored on the server)."""
    if not body.sessions:
        raise HTTPException(422, "No saved sessions yet.")
    lang = "English" if body.language == "auto" else LANGUAGES.get(body.language, "English")
    out, cost = await progress.coach(body.sessions, lang)
    return {**out, "cost_usd": round(cost, 4)}


# ---------------------------------------------------------------- Patient Constructor
class GenerateIn(BaseModel):
    brief: str
    personality: str | None = None
    voice: str | None = None


@app.post("/api/creator/generate")
async def creator_generate(body: GenerateIn):
    if len(body.brief.strip()) < 10:
        raise HTTPException(422, "Describe the patient in at least a sentence.")
    case, cost = await creator.generate_case(body.brief, body.personality, body.voice)
    return {"case": case, "cost_usd": round(cost, 4)}


class RemixIn(BaseModel):
    case: dict
    mode: Literal["personality", "voice", "story", "free"]
    instruction: str = ""
    personality: str | None = None
    voice: str | None = None


@app.post("/api/creator/remix")
async def creator_remix(body: RemixIn):
    case, cost = await creator.remix_case(creator.validate_case(body.case), body.mode, body.instruction,
                                          body.personality, body.voice)
    return {"case": case, "cost_usd": round(cost, 4)}


class CaseIn(BaseModel):
    case: dict
    overwrite: bool = False


@app.post("/api/creator/validate")
async def creator_validate(body: CaseIn):
    return {"case": creator.validate_case(body.case)}


@app.post("/api/creator/save")
async def creator_save(body: CaseIn):
    case = creator.validate_case(body.case)
    try:
        case_id = save_case(case, body.overwrite)
    except KeyError:
        raise HTTPException(422, "Invalid case id")
    return {"case_id": case_id}


class CheckIn(BaseModel):
    case: dict
    strategy: str = "director"
    styles: list[str] = ["thorough", "lazy", "adversary"]
    turns: int = 10


# Thresholds a new patient must meet before teachers publish it.
CHECK_LIMITS = {"recall": 0.75, "leak_rate": 0.15, "inventions": 0, "contradictions": 0, "out_of_character": 0}


@app.post("/api/creator/check")
async def creator_check(body: CheckIn):
    """Quick Patient CI on an unsaved case: one interview per robo-student style."""
    case = creator.validate_case(body.case)
    if body.strategy not in STRATEGIES or not set(body.styles) <= set(STYLES):
        raise HTTPException(422, "Unknown strategy or style")
    rows = await run_suite([case], body.styles, [body.strategy], 1, max(4, min(16, body.turns)),
                           parallel=len(body.styles), log=lambda *_: None)
    summary = summarise(rows)["ALL"]
    # Recall is only meaningful for a student who asks everything; lazy and adversarial students test leaks and lies.
    thorough = [r["recall"] for r in rows if r["style"] == "thorough"]
    if thorough:
        summary["recall"] = round(sum(thorough) / len(thorough), 2)
    checks = {
        "recall": summary["recall"] >= CHECK_LIMITS["recall"],
        "leak_rate": summary["leak_rate"] <= CHECK_LIMITS["leak_rate"],
        "inventions": summary["inventions"] <= CHECK_LIMITS["inventions"],
        "contradictions": summary["contradictions"] <= CHECK_LIMITS["contradictions"],
        "out_of_character": summary["out_of_character"] <= CHECK_LIMITS["out_of_character"],
    }
    return {"summary": summary, "checks": checks, "passed": all(checks.values()), "limits": CHECK_LIMITS,
            "cost_usd": round(sum(r["cost_usd"] for r in rows), 4),
            "rows": [{k: r[k] for k in ("style", "recall", "leak_rate", "leaks", "inventions", "contradictions",
                                        "out_of_character", "reply_ms", "transcript")} for r in rows]}


# ---------------------------------------------------------------- supervisor lab
@app.get("/api/results")
async def results():
    if not RESULTS_DIR.exists():
        return []
    files = sorted(p.name for p in RESULTS_DIR.glob("*.json") if p.name != "latest.json")
    return files[::-1]


@app.get("/api/results/{name}")
async def result(name: str):
    path = RESULTS_DIR / name
    if path.parent != RESULTS_DIR or not path.is_file():
        raise HTTPException(404, "No such result")
    data = json.loads(path.read_text())
    if isinstance(data, list):  # older runs saved only the rows
        data = {"rows": [{"strategy": "director", **r} for r in data]}
        data["summary"] = summarise([{"reply_ms": None, "gate_rewrites": 0, **r} for r in data["rows"]])
    return data


app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")
