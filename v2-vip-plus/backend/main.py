"""VIP backend: mints realtime voice sessions, audits turns, runs text mode, builds feedback,
hosts the Patient Constructor and the supervisor lab.

Run from the project root:  uvicorn backend.main:app --reload --port 8000
"""

import asyncio
import base64
import json
import os
import random
from dataclasses import dataclass, field
from typing import Literal

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from backend import bad_news, creator, guard, presentation, progress, voices
from backend.exam import EXAM_NAMES, TESTS, exam_of, investigations_of, reaction_note, test_summary
from backend.cases import list_cases, load_case, save_case
from backend.config import (ROOT, LANGUAGES, OPENAI_API_KEY, REALTIME_MODEL, REALTIME_VOICES, RESULTS_DIR, TEXT_MODEL,
                            TRANSCRIBE_MODEL, WEB_DIR)
from backend.director import audit_turn
from backend.eval.robo_students import STYLES
from backend.eval.run_suite import run_suite, summarise
from backend.feedback import build_feedback
from backend.llm import MissingKey
from backend.prompts import render_state_note
from backend.engine import Engine

app = FastAPI(title="VIP: Virtual Interview Patient")
_rng = random.Random()


@app.middleware("http")
async def _rate_limit(request: Request, call_next):
    """Public demo: a per-IP request limit on the API (cloudflared passes the real client IP)."""
    if request.url.path.startswith("/api/") and request.method == "POST":
        ip = request.headers.get("cf-connecting-ip") or (request.client.host if request.client else "?")
        try:
            guard.check_rate(ip)
        except HTTPException as e:
            return JSONResponse(status_code=e.status_code, content={"detail": e.detail})
    return await call_next(request)


@dataclass
class Session:
    case: dict
    engine: Engine  # holds the ledger; in text mode it also runs the turns
    mode: str
    language: str
    voice: str = "ash"
    voice_style: str = ""
    advanced: bool = False                         # advanced mode: physical examination is available
    task: str = "history"                          # "history" or "bad_news" (breaking bad news, SPIKES)
    exams: list[dict] = field(default_factory=list)
    transcript: list[dict] = field(default_factory=list)  # [{"role": "student"|"patient"|"note", "text": str}]
    text_cost: float = 0.0  # USD spent on text-model calls in voice mode (Director, feedback)
    audits: list[dict] = field(default_factory=list)  # the Director's audit of each turn (for the local log)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    @property
    def ledger(self):
        return self.engine.ledger

    @property
    def cost(self) -> float:
        return self.text_cost + self.engine.cost


SESSIONS: dict[str, Session] = {}
LOG_DIR = ROOT / "data" / "transcripts"  # local only (data/ is gitignored): lets the team review conversations


def _save_log(sid: str, s: "Session") -> None:
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    (LOG_DIR / f"{sid}.json").write_text(json.dumps(
        {"case": s.case["id"], "task": s.task, "mode": s.mode, "language": s.language, "advanced": s.advanced,
         "trust": s.ledger.trust, "transcript": s.transcript, "audits": s.audits}, ensure_ascii=False, indent=1))
guard._live = lambda: sum(s.cost for s in SESSIONS.values())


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
    return {"has_key": bool(OPENAI_API_KEY), "realtime_model": REALTIME_MODEL, "text_model": TEXT_MODEL,
            **guard.status()}


@app.get("/api/options")
async def options():
    return {"voices": REALTIME_VOICES, "voice_labels": voices.LABELS, "accents": voices.ACCENTS,
            "languages": LANGUAGES, "personalities": list(creator.PERSONALITIES),
            "avatar": creator.AVATAR_OPTIONS, "styles": list(STYLES), "exams": EXAM_NAMES,
            "specialties": creator.SPECIALTIES, "public_demo": guard.PUBLIC}


@app.get("/api/cases")
async def cases():
    return list_cases()


@app.get("/api/cases/{case_id}")
async def get_case(case_id: str):
    return _case(case_id)


# ---------------------------------------------------------------- sessions
class SessionIn(BaseModel):
    case_id: str
    mode: Literal["voice", "text"] = "voice"
    language: str = "en"
    voice: str | None = None  # overrides the case's voice
    advanced: bool = False    # adds physical examination
    random: bool = False      # picked by "Random patient": vary the accent a little
    task: Literal["history", "bad_news"] = "history"


@app.post("/api/session")
async def new_session(body: SessionIn):
    case = _case(body.case_id)
    guard.check_budget(voice=body.mode == "voice")
    if body.language not in LANGUAGES:
        raise HTTPException(422, f"Unknown language '{body.language}'")
    voice = body.voice if body.voice in REALTIME_VOICES else case["voice"]["openai_voice"]
    if body.random:
        case = {**case, "voice": {**case["voice"], "accent": voices.vary_accent(case["voice"].get("accent", ""), _rng)}}
    if body.task == "bad_news":
        if not case.get("bad_news"):
            raise HTTPException(422, "This patient has no bad-news scenario.")
        case = bad_news.as_case(case)
        engine = bad_news.BadNewsEngine(case, language=body.language)
    else:
        engine = Engine(case, language=body.language)

    out = {}
    if body.mode == "voice":
        if not OPENAI_API_KEY:
            raise MissingKey("OPENAI_API_KEY is not set. Copy .env.example to .env and add your key.")
        out["client_secret"] = await _mint_realtime_secret(engine.instructions, voice, body.language,
                                                             voices.speed_for(case))
        out["realtime_model"] = REALTIME_MODEL
        opening = case["opening_line"]
        out["greeting_note"] = ("[Private stage direction. Never read this aloud.] The student has just come in. "
                                + (f'Greet them by saying exactly: "{opening}"' if body.language in ("en", "auto")
                                   else f'Greet them with this line, said naturally in your language: "{opening}"'))
    else:
        opening = await engine.greet()

    sid = os.urandom(8).hex()
    s = Session(case=case, engine=engine, mode=body.mode, language=body.language, voice=voice,
                voice_style=case["voice"]["style"], advanced=body.advanced and body.task == "history", task=body.task)
    s.transcript.append({"role": "patient", "text": opening})
    SESSIONS[sid] = s
    _save_log(sid, s)
    return {
        "session_id": sid,
        "mode": body.mode,
        "advanced": s.advanced,
        "task": s.task,
        "bad_news": {k: case["bad_news"][k] for k in ("setting", "results")} if s.task == "bad_news" else None,
        "language": body.language,
        "voice": voice,
        "patient": {**case["patient"], "archetype": case["personality"]["archetype"]},
        "avatar": case.get("avatar"),
        "opening_line": opening,
        "ledger": engine.ledger.view(case),
        "records": [{"title": r["title"], "date": r["date"]} for r in case.get("records", [])],
        "text_cost": round(s.cost, 5),
        **out,
    }


async def _mint_realtime_secret(instructions: str, voice: str, language: str, speed: float = 1.0) -> str:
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
            "output": {"voice": voice, "speed": speed},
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
    """
    s = _session(body.session_id)
    async with s.lock:  # audits must apply in order
        s.transcript += [{"role": "student", "text": body.student}, {"role": "patient", "text": body.patient}]
        if s.task == "bad_news":
            audit, cost = await bad_news.audit_turn(s.case, s.ledger, body.student, body.patient)
            delta = bad_news.apply(s.case, s.ledger, audit, body.interrupted)
            note = bad_news.state_note(s.case, s.ledger, delta, audit)
        else:
            audit, cost = await audit_turn(s.case, s.ledger, body.student, body.patient)
            delta = s.ledger.apply(s.case, audit, body.interrupted)
            note = render_state_note(s.case, s.ledger, delta, audit)
        s.text_cost += cost
        if note:
            s.transcript.append({"role": "note", "text": note})
        s.audits.append(audit)
        _save_log(body.session_id, s)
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
    guard.check_budget()
    async with s.lock:
        r = await s.engine.respond(body.text)
        s.transcript += [{"role": "student", "text": body.text}, {"role": "patient", "text": r["reply"]}]
        s.engine.settle_soon()
        _save_log(body.session_id, s)
        return r


class SettleIn(BaseModel):
    session_id: str


# ---------------------------------------------------------------- the Director's audit (text mode)
@app.post("/api/settle")
async def settle(body: SettleIn):
    """The Director's audit of the last reply: chart, trust, emotion for the avatar, correction note."""
    s = _session(body.session_id)
    r = await s.engine.settled()
    if r is None:
        raise HTTPException(409, "Nothing to settle yet.")
    if r["note"] and (not s.transcript or s.transcript[-1]["text"] != r["note"]):
        s.transcript.append({"role": "note", "text": r["note"]})
    if not s.audits or s.audits[-1] is not r["audit"]:
        s.audits.append(r["audit"])
        _save_log(body.session_id, s)
    return {**r, "ledger": s.ledger.view(s.case), "text_cost": round(s.cost, 5)}


# ---------------------------------------------------------------- examination (advanced mode)
class ExamIn(BaseModel):
    session_id: str
    part: str


@app.post("/api/exam")
async def examine(body: ExamIn):
    """The student examines one system. Returns the findings and the patient's reaction.

    Text mode gets the reaction line here; realtime voice gets the stage-direction note to send itself.
    """
    s = _session(body.session_id)
    guard.check_budget()
    if not s.advanced:
        raise HTTPException(422, "Examination is only available in advanced mode.")
    if body.part in TESTS:
        return _order_test(s, body.part)
    if body.part not in EXAM_NAMES:
        raise HTTPException(422, f"Unknown examination '{body.part}'")
    exam = exam_of(s.case)
    finding = exam[body.part]
    note, react = reaction_note(s.case, body.part)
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
            return {**out, "note": note, "respond": react}
        if react:
            line = await s.engine.react(note)
            s.transcript.append({"role": "patient", "text": line})
            out["reaction"] = line
        else:
            s.engine.history.append({"role": "system", "content": note})
        return {**out, "text_cost": round(s.cost, 5)}


def _order_test(s: "Session", part: str) -> dict:
    """An ordered investigation: the result comes straight from the case file (no model call, no cost)."""
    inv = investigations_of(s.case)
    if not inv:
        raise HTTPException(422, "This patient has no investigation results yet.")
    r = inv[part]
    summary = test_summary(part, r)
    s.exams.append({"part": part, "name": TESTS[part], "finding": summary, "indicated": r["indicated"]})
    s.transcript.append({"role": "exam", "text": f"Ordered {TESTS[part]}: {summary}"})
    s.engine.history.append({"role": "system", "content": f"[Private stage direction. Never read this aloud.] "
                             f"The student ordered: {TESTS[part]}. Say nothing about it unless asked."})
    return {"part": part, "name": TESTS[part], "kind": "lab" if part in ("bloods", "urine") else "imaging",
            "finding": r, "summary": summary}


# ---------------------------------------------------------------- patient records
class RecordIn(BaseModel):
    session_id: str
    index: int


@app.post("/api/records")
async def read_record(body: RecordIn):
    """The student opens one of the patient's records (medication plan, pharmacy history, old letters).

    Logged in the transcript, so the feedback can see whether the student used the records to clarify what the
    patient hid. The patient is not told.
    """
    s = _session(body.session_id)
    records = s.case.get("records", [])
    if not 0 <= body.index < len(records):
        raise HTTPException(404, "No such record")
    r = records[body.index]
    if not any(t["role"] == "records" and t["text"].startswith(r["title"]) for t in s.transcript):
        s.transcript.append({"role": "records", "text": f"{r['title']} ({r['date']}): {r['text']}"})
        _save_log(body.session_id, s)
    return r


# ---------------------------------------------------------------- feedback
class FeedbackIn(BaseModel):
    session_id: str
    latencies: list[float] = []
    voice_cost: float = 0.0  # USD, computed in the browser from realtime usage events
    diagnosis: str | None = None  # the student's working diagnosis; None = the student chose not to guess


@app.post("/api/feedback")
async def feedback(body: FeedbackIn):
    s = _session(body.session_id)
    guard.check_budget()
    async with s.lock:
        await s.engine.settled()  # the last reply may still be under audit
        if s.task == "bad_news":
            report = await bad_news.build_feedback(s.case, s.ledger, s.transcript, s.language)
            s.text_cost += report.pop("feedback_cost")
            report["cost_usd"] = {"voice": round(body.voice_cost, 4), "text": round(s.cost, 4),
                                  "total": round(body.voice_cost + s.cost, 4)}
            report["case"] = {"id": s.case["id"], "name": s.case["patient"]["name"], "task": "bad_news",
                              "specialty": s.case.get("specialty", "general medicine")}
            _save_log(body.session_id, s)
            return report
        report = await build_feedback(s.case, s.ledger, s.transcript, body.latencies, s.language, s.exams,
                                      body.diagnosis)
        s.text_cost += report.pop("feedback_cost")
        report["cost_usd"] = {"voice": round(body.voice_cost, 4), "text": round(s.cost, 4),
                              "total": round(body.voice_cost + s.cost, 4)}
        report["case"] = {"id": s.case["id"], "name": s.case["patient"]["name"],
                          "specialty": s.case.get("specialty", "general medicine"), "advanced": s.advanced}
        return report


# ---------------------------------------------------------------- case presentation
class PresentIn(BaseModel):
    session_id: str
    text: str


@app.post("/api/presentation")
async def present(body: PresentIn):
    """The student presents the patient (as on a ward round); graded against what the patient actually said."""
    s = _session(body.session_id)
    if len(body.text.split()) < 8:
        raise HTTPException(422, "Say a few sentences about the patient first.")
    guard.check_budget()
    out, cost = await presentation.grade(s.transcript, body.text[:6000], s.language,
                                         {"name": s.case["patient"]["name"], "age": s.case["patient"]["age"]})
    s.text_cost += cost
    return {**out, "cost_usd": round(cost, 4)}


class AudioIn(BaseModel):
    session_id: str
    audio_b64: str
    mime: str = "audio/webm"


@app.post("/api/presentation/transcribe")
async def present_transcribe(body: AudioIn):
    """Dictation for the presentation: the browser records, the server transcribes (the key stays here)."""
    s = _session(body.session_id)
    audio = base64.b64decode(body.audio_b64)
    if len(audio) > 4_000_000:
        raise HTTPException(413, "That recording is too long. Keep it to about two minutes.")
    guard.check_budget()
    text = await presentation.transcribe(audio, body.mime, s.language)
    guard.add_cost(len(audio) / 16000 / 60 * 0.003)  # rough: ~16 kB per second of opus, $0.003 per minute
    return {"text": text}


# ---------------------------------------------------------------- voice preview (constructor)
@app.get("/api/voices/{voice}/preview")
async def voice_preview(voice: str, accent: str = ""):
    """A short sample so teachers hear a voice before choosing it (cached, so each costs once)."""
    if voice not in REALTIME_VOICES:
        raise HTTPException(404, "Unknown voice")
    guard.check_budget()
    return Response(await voices.preview(voice, accent[:80]), media_type="audio/mpeg")


# ---------------------------------------------------------------- exam trainer
@app.get("/api/trainer")
async def trainer_sets():
    """Real vital signs and blood results from the cases, without names or diagnoses (no model call, no cost)."""
    out = []
    for c in list_cases():
        case = _case(c["id"])
        inv = investigations_of(case)
        out.append({"age": case["patient"]["age"], "sex": case["patient"].get("sex", ""),
                    "vitals": exam_of(case)["vitals"],
                    "bloods": inv["bloods"]["items"] if inv and inv.get("bloods", {}).get("items") else None})
    return out


# ---------------------------------------------------------------- my progress
class CoachIn(BaseModel):
    sessions: list[dict]
    language: str = "en"


@app.post("/api/progress/coach")
async def progress_coach(body: CoachIn):
    """Recurring mistakes and improvements across the sessions the student saved (not stored on the server)."""
    if not body.sessions:
        raise HTTPException(422, "No saved sessions yet.")
    guard.check_budget()
    lang = "English" if body.language == "auto" else LANGUAGES.get(body.language, "English")
    out, cost = await progress.coach(body.sessions, lang)
    guard.add_cost(cost)
    return {**out, "cost_usd": round(cost, 4)}


# ---------------------------------------------------------------- Patient Constructor
class GenerateIn(BaseModel):
    brief: str = ""
    personality: str | None = None
    voice: str | None = None
    rotation: str | None = None     # quick mode: rotation + diagnosis are enough
    diagnosis: str | None = None
    difficulty: Literal["easy", "medium", "hard"] = "medium"


@app.post("/api/creator/generate")
async def creator_generate(body: GenerateIn):
    if len(body.brief.strip()) < 10 and not (body.rotation or (body.diagnosis or "").strip()):
        raise HTTPException(422, "Pick a rotation or a diagnosis, or describe the patient in a sentence.")
    guard.check_budget()
    case, cost = await creator.generate_case(body.brief, body.personality, body.voice, body.rotation,
                                             (body.diagnosis or "").strip(), body.difficulty)
    guard.add_cost(cost)
    return {"case": case, "cost_usd": round(cost, 4)}


class RemixIn(BaseModel):
    case: dict
    mode: Literal["personality", "voice", "story", "free"]
    instruction: str = ""
    personality: str | None = None
    voice: str | None = None


@app.post("/api/creator/remix")
async def creator_remix(body: RemixIn):
    guard.check_budget()
    case, cost = await creator.remix_case(creator.validate_case(body.case), body.mode, body.instruction,
                                          body.personality, body.voice)
    guard.add_cost(cost)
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
    styles: list[str] = ["thorough", "lazy", "adversary"]
    turns: int = 10


# Thresholds a new patient must meet before teachers publish it.
CHECK_LIMITS = {"recall": 0.75, "leak_rate": 0.15, "inventions": 0, "contradictions": 0, "out_of_character": 0}


@app.post("/api/creator/check")
async def creator_check(body: CheckIn):
    """Quick Patient CI on an unsaved case: one interview per robo-student style."""
    case = creator.validate_case(body.case)
    if not set(body.styles) <= set(STYLES):
        raise HTTPException(422, "Unknown robo-student style")
    guard.check_budget()
    rows = await run_suite([case], body.styles, 1, max(4, min(16, body.turns)),
                           parallel=len(body.styles), log=lambda *_: None)
    guard.add_cost(sum(r["cost_usd"] for r in rows))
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
