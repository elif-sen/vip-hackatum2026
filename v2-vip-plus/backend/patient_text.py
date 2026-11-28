"""Text-mode patient: same fixed instructions and stage-direction notes as the voice session.

Used for the text fallback in the UI and by the eval suite.
"""

from backend.config import TEXT_MODEL
from backend.llm import client, cost_of, sampling


async def patient_reply(instructions: str, history: list[dict]) -> tuple[str, float]:
    """history: student = "user", patient = "assistant", stage-direction notes = "system"."""
    r = await client().responses.create(
        model=TEXT_MODEL,
        instructions=instructions,
        input=history,
        **sampling(TEXT_MODEL, 0.8),
        max_output_tokens=220,
    )
    return r.output_text.strip(), cost_of(TEXT_MODEL, r.usage)
