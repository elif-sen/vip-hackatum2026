"""Public demo mode: protects the OpenAI budget when the app is reachable from the internet.

Turn it on with PUBLIC_DEMO=1 in .env. Then:
- a spending cap (SPEND_CAP_USD, default 8) stops new model calls once reached; spending is kept in
  data/spend.json so a restart does not reset it,
- realtime voice sessions are limited (MAX_VOICE_SESSIONS, default 25), each one reserving an estimated
  VOICE_RESERVE_USD (default 0.35, about 10 minutes on gpt-realtime-mini),
- every IP gets at most RATE_PER_MIN (default 40) API calls per minute,
- saving patients in the Patient Constructor is switched off, so the patient list cannot be changed.
"""

import json
import os
import time
from collections import defaultdict, deque

from fastapi import HTTPException

from backend.config import ROOT

PUBLIC = os.getenv("PUBLIC_DEMO", "") == "1"
CAP = float(os.getenv("SPEND_CAP_USD", "8"))
MAX_VOICE = int(os.getenv("MAX_VOICE_SESSIONS", "25"))
VOICE_RESERVE = float(os.getenv("VOICE_RESERVE_USD", "0.35"))
RATE = int(os.getenv("RATE_PER_MIN", "40"))

_FILE = ROOT / "data" / "spend.json"
_state = {"base": 0.0, "voice_sessions": 0, "extra": 0.0}  # base: spent before this server start
_live = lambda: 0.0  # set by main.py: cost of the sessions held in memory
_calls: dict[str, deque] = defaultdict(deque)

if PUBLIC and _FILE.exists():
    saved = json.loads(_FILE.read_text())
    _state["base"] = saved.get("spent", 0.0)
    _state["voice_sessions"] = saved.get("voice_sessions", 0)


def spent() -> float:
    return _state["base"] + _state["extra"] + _live() + _state["voice_sessions"] * VOICE_RESERVE


def _save() -> None:
    _FILE.parent.mkdir(exist_ok=True)
    _FILE.write_text(json.dumps({"spent": round(spent() - _state["voice_sessions"] * VOICE_RESERVE, 4),
                                 "voice_sessions": _state["voice_sessions"]}))


def check_budget(voice: bool = False) -> None:
    """Call before anything that costs money."""
    if not PUBLIC:
        return
    if spent() >= CAP:
        raise HTTPException(429, "The demo budget is used up for now. Thanks for trying Pico!")
    if voice and _state["voice_sessions"] >= MAX_VOICE:
        raise HTTPException(429, "Voice is fully booked in this demo. Text mode still works.")
    if voice:
        _state["voice_sessions"] += 1
    _save()


def add_cost(usd: float) -> None:
    """Costs that do not belong to an interview session (constructor, coach, previews)."""
    _state["extra"] += usd
    if PUBLIC:
        _save()


def check_rate(ip: str) -> None:
    if not PUBLIC:
        return
    now, q = time.time(), _calls[ip]
    while q and now - q[0] > 60:
        q.popleft()
    if len(q) >= RATE:
        raise HTTPException(429, "Slow down a little: too many requests in a minute.")
    q.append(now)


def status() -> dict:
    return {"public_demo": PUBLIC, "spent_usd": round(spent(), 3) if PUBLIC else None, "cap_usd": CAP if PUBLIC else None,
            "voice_sessions": _state["voice_sessions"] if PUBLIC else None}
