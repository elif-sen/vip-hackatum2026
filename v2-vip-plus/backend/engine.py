"""The patient engine for text mode and the Patient CI: patient reply, then the Director's audit.

1. respond()  the patient answers from fixed instructions (kept fixed so the prompt cache works);
              private (tier-4) facts are not in the prompt until trust is high enough.
2. settle()   the Director audits the reply: what was revealed, leaks, inventions, contradictions,
              trust, the patient's emotion; when something important changed, a short correction note is
              appended to the conversation for the next reply.

The audit runs after the reply is on screen, so it adds no waiting time. Realtime voice uses the same
Director through /api/turn.

We compared this "director" set-up with three alternatives (prompt only, a rewrite gate, a fact
router); see results/supervisor-comparison-2026-11-28.json in the repo root. The director was the
fastest with good honesty, so it is the only one kept.
"""

import asyncio
import time
from dataclasses import dataclass, field

from backend.director import audit_turn
from backend.ledger import Ledger
from backend.patient_text import patient_reply
from backend.prompts import render_actor_prompt, render_state_note


@dataclass
class Engine:
    case: dict
    language: str = "en"
    ledger: Ledger = None
    history: list[dict] = field(default_factory=list)  # patient's view: user / assistant / system
    instructions: str = ""
    cost: float = 0.0
    reply_ms: list[float] = field(default_factory=list)  # time until the reply is ready for the student
    _pending: tuple | None = None            # (student, reply) waiting for the Director's audit
    _settling: asyncio.Task | None = None
    last_settle: dict | None = None          # result of the most recent audit

    def __post_init__(self):
        self.ledger = self.ledger or Ledger.for_case(self.case)
        self.instructions = render_actor_prompt(self.case, self.ledger, self.language)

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
        """Phase 1: the patient's reply. The audit comes after (settle_soon / settled)."""
        await self.settled()  # the previous turn's audit must land first: its notes shape this reply
        t0 = time.perf_counter()
        self.history.append({"role": "user", "content": student})
        reply, c = await patient_reply(self.instructions, self.history)
        self.cost += c
        self.reply_ms.append((time.perf_counter() - t0) * 1000)
        self.history.append({"role": "assistant", "content": reply})
        self._pending = (student, reply)
        return {"reply": reply, "reply_ms": round(self.reply_ms[-1])}

    async def _settle(self) -> dict:
        student, reply = self._pending
        audit, c = await audit_turn(self.case, self.ledger, student, reply)
        self.cost += c
        delta = self.ledger.apply(self.case, audit)
        note = render_state_note(self.case, self.ledger, delta, audit)
        if note:
            self.history.append({"role": "system", "content": note})
        self._pending = None
        self.last_settle = {"audit": audit, "delta": delta, "note": note}
        return self.last_settle

    def settle_soon(self) -> asyncio.Task | None:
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
        """A short in-character reaction to something the student does (an examination). No audit."""
        await self.settled()
        self.history.append({"role": "system", "content": note})
        line, c = await patient_reply(self.instructions, self.history)
        self.cost += c
        self.history.append({"role": "assistant", "content": line})
        return line

    async def turn(self, student: str) -> dict:
        r = await self.respond(student)
        return {**r, **(await self.settled())}
