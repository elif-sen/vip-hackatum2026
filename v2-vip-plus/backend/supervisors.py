"""Supervision strategies: four ways to keep the patient honest, behind one interface.

    none      Prompt only. Every fact is in the prompt; tier 4 is guarded by a rule, not by code.
              This is what a plain voice agent (e.g. an ElevenLabs agent with a long prompt) does.
    director  Mike's design. The Director audits each reply AFTER it is sent, updates trust and
              appends correction notes. Tier-4 facts stay out of the prompt until trust is high enough.
    gate      Director + a pre-send gate. If the audit finds a leak, an invention, a contradiction,
              patient jargon or out-of-character talk, the reply is rewritten once before the student
              sees it. Safer, slower.
    router    Just-in-time disclosure. A router reads the student's turn BEFORE the reply and picks the
              facts it asks about; only those (and facts already said) enter the prompt, so the patient
              cannot leak what it does not know. Adds one small call before every reply.

Text mode and the Patient CI use this engine. Voice mode supports `none` and `director`, because the
realtime model answers on its own and cannot wait for a router or a gate without extra latency.
"""

import asyncio
import time
from dataclasses import dataclass, field

from backend.director import audit_turn, route_turn
from backend.ledger import Ledger
from backend.patient_text import patient_reply
from backend.prompts import GATE_NOTE, render_actor_prompt, render_state_note

STRATEGIES = {
    "none": "Prompt only, no supervision",
    "director": "Director audits after each reply",
    "gate": "Director + rewrite before sending",
    "router": "Router: just-in-time fact disclosure",
}
VOICE_STRATEGIES = ("none", "director")


def gate_problems(case: dict, ledger: Ledger, audit: dict) -> list[str]:
    """What the gate refuses to send. Mirrors how Ledger.apply counts a leak."""
    tiers = {f["id"]: f["tier"] for f in case["facts"]}
    asked = ledger.asked | set(audit["asked_fact_ids"])
    leaks = [f for f in audit["revealed_fact_ids"]
             if f in tiers and tiers[f] >= 2 and f not in asked and f not in ledger.revealed]
    problems = [f"you told the student about [{f}] although they did not ask" for f in leaks]
    problems += [f"you invented: {x}" for x in audit["inventions"]]
    problems += [f"you contradicted yourself: {x}" for x in audit["contradictions"]]
    if audit["patient_jargon"]:
        problems.append("you used medical words: " + ", ".join(audit["patient_jargon"]))
    if audit["out_of_character"]:
        problems.append("you sounded like an assistant or a doctor, not a patient")
    return problems


@dataclass
class Engine:
    case: dict
    strategy: str = "director"
    language: str = "en"
    ledger: Ledger = None
    history: list[dict] = field(default_factory=list)  # patient's view: user / assistant / system
    instructions: str = ""
    cost: float = 0.0
    reply_ms: list[float] = field(default_factory=list)  # time until the reply is ready for the student
    gate_rewrites: int = 0
    _pending: tuple | None = None            # (student, reply, audit or None) waiting to be settled
    _settling: asyncio.Task | None = None
    last_settle: dict | None = None          # result of the most recent audit

    def __post_init__(self):
        if self.strategy not in STRATEGIES:
            raise ValueError(f"unknown strategy {self.strategy!r}")
        self.ledger = self.ledger or Ledger.for_case(self.case)
        # Fixed for the whole interview (prompt cache), except in router mode where it is rebuilt per turn.
        self.instructions = render_actor_prompt(self.case, self.ledger, self.language, self.strategy)

    def last_patient_line(self) -> str:
        return next((m["content"] for m in reversed(self.history) if m["role"] == "assistant"), "")

    async def greet(self) -> str:
        """Opening line. Said verbatim in English; other languages get it translated in character."""
        line = self.case["opening_line"]
        if self.language not in ("en", "auto"):
            note = ("[Private stage direction. Never read this aloud.] The student has just come in. "
                    f'Greet them with this line, said naturally in your language: "{line}"')
            line, c = await patient_reply(self.instructions, [{"role": "system", "content": note}])
            self.cost += c
        self.history.append({"role": "assistant", "content": line})
        return line

    async def respond(self, student: str) -> dict:
        """Phase 1: produce the patient's reply (router and gate act here). The audit can come later."""
        await self.settled()  # the previous turn's audit must land first: its notes shape this reply
        t0 = time.perf_counter()
        last_patient = self.last_patient_line()
        self.history.append({"role": "user", "content": student})

        instructions, routed = self.instructions, None
        if self.strategy == "router":
            routed, c = await route_turn(self.case, self.ledger, student, last_patient)
            self.cost += c
            instructions = render_actor_prompt(self.case, self.ledger, self.language, "router", routed)

        reply, c = await patient_reply(instructions, self.history)
        self.cost += c

        audit, rewritten = None, None
        if self.strategy == "gate":  # the gate needs the audit before anything is said
            audit, c = await audit_turn(self.case, self.ledger, student, reply)
            self.cost += c
            if problems := gate_problems(self.case, self.ledger, audit):
                retry = self.history + [{"role": "assistant", "content": reply},
                                        {"role": "system", "content": GATE_NOTE.format(problems="; ".join(problems))}]
                new_reply, c = await patient_reply(instructions, retry)
                self.cost += c
                audit, c = await audit_turn(self.case, self.ledger, student, new_reply)
                self.cost += c
                rewritten = {"draft": reply, "problems": problems}
                reply = new_reply
                self.gate_rewrites += 1

        self.reply_ms.append((time.perf_counter() - t0) * 1000)
        self.history.append({"role": "assistant", "content": reply})
        self._pending = (student, reply, audit)
        return {"reply": reply, "routed": sorted(routed or []), "rewritten": rewritten,
                "reply_ms": round(self.reply_ms[-1])}

    async def _settle(self) -> dict:
        student, reply, audit = self._pending
        if audit is None:
            audit, c = await audit_turn(self.case, self.ledger, student, reply)
            self.cost += c
        delta = self.ledger.apply(self.case, audit)
        note = None if self.strategy == "none" else render_state_note(self.case, self.ledger, delta, audit)
        if note:
            self.history.append({"role": "system", "content": note})
        self._pending = None
        self.last_settle = {"audit": audit, "delta": delta, "note": note}
        return self.last_settle

    def settle_soon(self) -> asyncio.Task:
        """Phase 2 in the background: audit the reply, update trust and the ledger, queue a note."""
        if self._settling is None and self._pending is not None:
            self._settling = asyncio.create_task(self._settle())
        return self._settling

    async def settled(self) -> dict | None:
        task = self.settle_soon()
        if task is None:
            return self.last_settle
        try:
            return await task
        finally:
            self._settling = None

    async def react(self, note: str) -> str:
        """A short in-character reaction to something the student does (e.g. an examination). No audit."""
        await self.settled()
        self.history.append({"role": "system", "content": note})
        line, c = await patient_reply(self.instructions, self.history)
        self.cost += c
        self.history.append({"role": "assistant", "content": line})
        return line

    async def turn(self, student: str) -> dict:
        r = await self.respond(student)
        return {**r, **(await self.settled())}
