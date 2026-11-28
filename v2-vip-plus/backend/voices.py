"""Human descriptions of the OpenAI voices, accents for patients, and short previews for teachers.

The labels are our own rough impressions; use the preview button to hear the real thing. Previews use
the text-to-speech model with the same voice, which sounds close to (not exactly like) the realtime voice.
"""

from backend.config import TTS_MODEL
from backend.llm import client

LABELS = {
    "ash": "Man · warm, clear, mid-pitch",
    "ballad": "Man · soft, gentle, a bit British",
    "cedar": "Man · deep, calm, natural",
    "echo": "Man · steady, even, matter-of-fact",
    "verse": "Man · lively, expressive",
    "coral": "Woman · warm, friendly",
    "marin": "Woman · natural, conversational",
    "sage": "Woman · calm, soft-spoken",
    "shimmer": "Woman · bright, clear, energetic",
    "alloy": "Neutral · balanced, mid-pitch",
}

# Accents patients in a Munich clinic plausibly have when they speak English.
ACCENTS = [
    "no particular accent",
    "a light Bavarian German accent",
    "a German accent",
    "a Turkish accent",
    "a Polish accent",
    "an Italian accent",
    "a Greek accent",
    "a Croatian accent",
    "a Serbian accent",
    "a Russian accent",
    "an Arabic accent",
    "a Spanish accent",
    "a French accent",
    "an Indian English accent",
    "a Nigerian English accent",
    "a Scottish accent",
    "an American accent",
]

# Regional German accents: "Random patient" gives German-background patients one of these each time.
REGIONAL_GERMAN = [
    "a light Bavarian German accent", "a strong Bavarian German accent", "a Swabian German accent",
    "a Saxon German accent", "an Austrian German accent", "a Swiss German accent",
    "a Berlin German accent", "a Rhineland German accent", "a northern German accent",
]
ACCENTS += [a for a in REGIONAL_GERMAN if a not in ACCENTS]


def vary_accent(accent: str, rng) -> str:
    """Random-patient mode: same person, a different regional colour if they are German-speaking."""
    if "German" in accent or accent == ACCENTS[0]:
        return rng.choice(REGIONAL_GERMAN)
    return accent

_cache: dict[tuple[str, str], bytes] = {}


async def preview(voice: str, accent: str = "") -> bytes:
    key = (voice, accent)
    if key not in _cache:
        text = "Hello doctor... honestly, it's probably nothing. My chest has felt a bit tight since Tuesday."
        how = "A patient talking to a doctor, slightly worried, natural pace."
        if accent and accent != ACCENTS[0]:
            how += f" Speak English with {accent}."
        r = await client().audio.speech.create(model=TTS_MODEL, voice=voice, input=text, instructions=how,
                                               response_format="mp3")
        _cache[key] = r.content if hasattr(r, "content") else await r.aread()
    return _cache[key]


def speed_for(case: dict) -> float:
    """Realtime speaking speed: the default voices sound a little slow, so speed them up, less for older patients."""
    age = case["patient"].get("age", 50)
    return 1.0 if age >= 75 else 1.05 if age >= 60 else 1.1
