import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CASES_DIR = ROOT / "cases"
WEB_DIR = ROOT / "web"
RESULTS_DIR = ROOT / "results"


def _load_dotenv() -> None:
    """Minimal .env loader so the project has no extra dependency. Real env vars win."""
    env = ROOT / ".env"
    if not env.exists():
        return
    for raw in env.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv()

OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "")
REALTIME_MODEL = os.getenv("REALTIME_MODEL", "gpt-realtime-mini")
TEXT_MODEL = os.getenv("TEXT_MODEL", "gpt-4.1-mini")
DIRECTOR_MODEL = os.getenv("DIRECTOR_MODEL", TEXT_MODEL)
# The feedback is one call per interview, so a stronger judge costs little and grades much more fairly.
FEEDBACK_MODEL = os.getenv("FEEDBACK_MODEL", "gpt-4.1")
TRANSCRIBE_MODEL = os.getenv("TRANSCRIBE_MODEL", "gpt-4o-mini-transcribe")

# Voices the OpenAI realtime API offers. The case file picks one; the UI can override it.
REALTIME_VOICES = ["alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse", "marin", "cedar"]

# Interview languages. "auto" follows whatever language the student speaks.
LANGUAGES = {
    "en": "English", "de": "German", "tr": "Turkish", "fr": "French",
    "es": "Spanish", "ar": "Arabic", "auto": "auto",
}
# Text-to-speech, only for the voice previews in the Patient Constructor.
TTS_MODEL = os.getenv("TTS_MODEL", "gpt-4o-mini-tts")
