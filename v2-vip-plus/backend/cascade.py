"""Cascade voice: speech-to-text -> text engine (any supervisor) -> emotion-steered text-to-speech.

Compared with the realtime model this is slower (three hops instead of one), but:
- every supervision strategy works in voice, including the gate and the router, because the reply is
  text before anyone hears it;
- the voice is steerable per line: the TTS gets the case's voice style plus the emotion the Director
  read from the reply ("worried", "embarrassed"...), so the emotion in the voice follows the story.
"""

import base64
import time

from backend.config import TRANSCRIBE_MODEL, TTS_MODEL
from backend.llm import client

# USD, approximate list prices: transcription per minute of audio, TTS per 1M characters is not public for
# gpt-4o-mini-tts, so we use its per-minute estimate. Check https://openai.com/api/pricing before trusting.
TRANSCRIBE_PER_MIN = 0.003
TTS_PER_MIN = 0.015

EMOTION_DELIVERY = {
    "neutral": "calm, natural",
    "worried": "worried, a little tense, slightly faster",
    "scared": "scared, voice wobbling, short breaths",
    "embarrassed": "embarrassed, quieter, hesitant",
    "amused": "amused, a dry chuckle in the voice",
    "irritated": "irritated, clipped, sighing",
    "relieved": "relieved, warmer, slower",
    "sad": "sad, low and slow",
}


async def transcribe(audio: bytes, mime: str, language: str) -> tuple[str, float, float]:
    """Returns (text, seconds taken, cost)."""
    t0 = time.perf_counter()
    ext = "webm" if "webm" in mime else "mp4" if "mp4" in mime else "wav"
    kwargs = {} if language == "auto" else {"language": language}
    r = await client().audio.transcriptions.create(model=TRANSCRIBE_MODEL, file=(f"speech.{ext}", audio, mime), **kwargs)
    took = time.perf_counter() - t0
    minutes = max(len(audio) / 16000 / 60, 0.05)  # webm/opus is ~16 kB/s at most; good enough for an estimate
    return r.text.strip(), took, minutes * TRANSCRIBE_PER_MIN


def tts_instructions(style: str, emotion: str | None) -> str:
    feel = EMOTION_DELIVERY.get(emotion) if emotion else "whatever the words express (worry, embarrassment, dry humour…)"
    return (f"You are a patient talking to a doctor. Voice: {style}. Emotion: {feel}. "
            "Sound like a real person in a consultation room, not a narrator.")


async def speak_stream(text: str, voice: str, style: str, emotion: str | None = None):
    """Yields mp3 chunks as they are synthesised, so playback starts after the first chunk."""
    async with client().audio.speech.with_streaming_response.create(
            model=TTS_MODEL, voice=voice, input=text, instructions=tts_instructions(style, emotion),
            response_format="mp3") as r:
        async for chunk in r.iter_bytes(4096):
            yield chunk


def tts_cost(text: str) -> float:
    return len(text.split()) / 150 * TTS_PER_MIN  # ~150 spoken words per minute


async def speak(text: str, voice: str, style: str, emotion: str) -> tuple[str, float, float]:
    """Returns (mp3 as base64, seconds taken, cost)."""
    t0 = time.perf_counter()
    r = await client().audio.speech.create(model=TTS_MODEL, voice=voice, input=text,
                                           instructions=tts_instructions(style, emotion), response_format="mp3")
    audio = r.content if hasattr(r, "content") else await r.aread()
    took = time.perf_counter() - t0
    return base64.b64encode(audio).decode(), took, tts_cost(text)
