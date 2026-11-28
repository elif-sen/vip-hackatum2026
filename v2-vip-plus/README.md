# VIP: Virtual Interview Patient (MVP)

A voice patient for practising history-taking, built for the Avelios challenge at hackaTUM 2026.

- **The patient** is an OpenAI realtime speech model, called straight from the browser over WebRTC.
- **The Director** is a fast text model that checks each turn *after* the patient has replied. It records what was revealed, catches leaks, invented facts and contradictions, updates trust, and sends the patient updated instructions.
- **Facts unlock in stages.** Tier 1 is said to an open question, tier 2 needs a specific question, tier 3 gets a vague answer first and the truth only on follow-up, and tier 4 stays hidden until trust ≥ 4.
- **Two patients with the same diagnosis:** Herbert (downplays everything) and Ingrid (worries about everything, atypical symptoms).
- **Feedback after the call:** an auto-filled history, missed red flags, vague answers the student accepted, communication metrics and latency.
- **Patient CI:** four robo-student styles interview each case and the patient gets scored.

## What's new in this branch (Elif)

- **Patient Constructor** (`/creator.html`): a teacher writes a few lines, the constructor writes the full case file (staged facts, lay phrasing, red flags, voice, look). Edit everything in a form, **remix** it (same disease with a new personality, new voice and tone, new life story, or any instruction), run a **quick check** with three robo-students, then save it to `cases/`.
- **Avatar** (`web/avatar.js`): a face drawn from the case's `avatar` block (skin, hair, facial hair, glasses, age lines). It blinks, lip-syncs to the patient's audio, frowns when trust is low and shows the emotion the Director reads from each reply (`patient_emotion`: worried, scared, embarrassed, amused, irritated, relieved, sad). Runs in the browser, no extra service or cost.
- **Four supervision strategies** (`backend/supervisors.py`), selectable per interview and comparable in the Patient CI:
  `none` (prompt only), `director` (audit after the reply), `gate` (rewrite a bad reply before the student sees it), `router` (only the facts the student asked about enter the prompt). Voice mode supports `none` and `director`.
- **Supervisor lab** (`/lab.html`): charts of a Patient CI run, one bar per strategy.
- **Voice+ (cascade voice mode)**: speech-to-text → the text engine (so every supervisor works in voice, including gate and router) → streamed `gpt-4o-mini-tts` speech whose delivery follows the case's voice style and the emotion in the words. Slower than realtime (about 3 s instead of ~1 s) but steerable and fully supervised. Use a headset: barge-in works by loudness.
- **Advanced level (physical examination)**: stethoscope with synthesised heart and lung sounds at the patient's real rate, vital-signs monitor, abdominal palpation and an ECG trace, all driven by the case's `exam` block. The patient reacts in character and the feedback grades the examination (S13). Base level stays history-taking only.
- **Diagnosis check, case checklists, rotations, My progress**: students enter a working diagnosis and see if it is right; feedback has a communication part (same 12 criteria for all) and a case-specific content checklist; patients are grouped by rotation (cardiology, neurology, dermatology, gastroenterology, pulmonology, psychiatry); opt-in progress tracking in the browser with recurring mistakes and a coach summary.
- **Notes instead of the full chart**: students see only what they have uncovered, as short notes (switch off to keep their own notes); the full case chart and Director log are team-only behind *X-ray*.
- **Languages and voices**: interview in English, German, Turkish, French, Spanish, Arabic or "auto"; override the case's voice from the header.
- **OSCE rubric** in the feedback: 12 criteria pass/fail with comments and a 0–10 score, written in the interview language.

## What you need

| Service | Needed? | What for |
|---|---|---|
| OpenAI API key with Realtime access | **Yes** | Voice patient, Director, feedback, eval. Avelios gives a capped key on Discord. |
| ElevenLabs, avatar APIs, anything else | No | Not used in the MVP. |

## Run

```bash
cd avelios/vip
pip install -r requirements.txt
cp .env.example .env        # then paste your OPENAI_API_KEY
uvicorn backend.main:app --reload --port 8000
```

Open http://localhost:8000 in **Chrome**. You need `localhost` or HTTPS for microphone access.

- **Voice:** pick a patient, press *Start interview*, allow the mic and start talking. Use a headset. Realtime model, lowest latency; supervisors `none` and `director`.
- **Voice+:** the cascade pipeline (speech-to-text → engine → emotional TTS). All four supervisors.
- **Text:** the same engine without audio. Use it as the loud-room fallback, or to test without spending realtime credits. You can also type while in voice mode.
- **X-ray** shows or hides the live case chart and the Director log. Turn it off for a real practice run.
- **M** mutes and unmutes the mic.
- **Hang up**, then **Generate feedback**.

## Patient CI

```bash
python -m backend.eval.run_suite --seeds 1 --turns 14      # quick run, about 8 interviews
python -m backend.eval.run_suite                            # full run
python -m backend.eval.run_suite --strategies none director gate router --seeds 1 --turns 12   # compare supervisors
```

Open `/lab.html` to see the comparison as charts.

It prints recall, leak rate, inventions, contradictions, unprompted jargon and out-of-character counts for each case and style. Results go to `results/`.

## Models (`.env`)

| Variable | Default | Notes |
|---|---|---|
| `REALTIME_MODEL` | `gpt-realtime-mini` | Use `gpt-realtime` (or newer) for the demo |
| `TEXT_MODEL` | `gpt-4.1-mini` | Director, text mode, feedback, eval |
| `TRANSCRIBE_MODEL` | `gpt-4o-mini-transcribe` | Student transcript (voice and Voice+) |
| `FEEDBACK_MODEL` | `gpt-4.1` | Grades the interview; one call per session, a stronger judge is fairer |
| `TTS_MODEL` | `gpt-4o-mini-tts` | Voice+ speech with emotion instructions |

## Files

```
cases/*.json          one file per patient: the single source of truth
backend/main.py       API: /api/session, /api/turn, /api/chat, /api/feedback
backend/prompts.py    patient prompt renderer + Director and feedback instructions
backend/ledger.py     what was revealed / hinted / improvised, and trust
backend/director.py   per-turn audit with structured output
backend/feedback.py   metrics + LLM history extraction and tips
backend/supervisors.py the four supervision strategies behind one Engine (text mode + Patient CI)
backend/creator.py    Patient Constructor: generate / remix / validate case files
backend/eval/         robo-students and the Patient CI runner
web/                  plain HTML/CSS/JS front end (no build step): index (interview), creator, lab, avatar.js
```

## Adding a patient

Use the Patient Constructor at `/creator.html`, or copy a case JSON and edit it. Each fact needs an `id`, `section`, `tier`, `truth`, a `lay` phrasing and a short `chart` label. Tier 3 facts also need a `surface` answer, and tier 4 facts need a `min_trust`. Run the Patient CI on the new case before you demo it.

## Cost

The realtime session's instructions are set once and never rewritten. When something important changes (trust crosses a level, a hidden fact unlocks, the Director catches a leak or an invented symptom), a short stage-direction note is **appended** to the conversation as a system item. This keeps OpenAI's prompt cache working: cached audio costs roughly 30× less than fresh audio.

The HUD shows a live cost estimate and the cache-hit percentage, calculated from token usage at list prices (`REALTIME_PRICES` in `web/app.js`, `TEXT_PRICES` in `backend/llm.py`). The feedback report shows the session total. The eval suite prints its cost per run.

Rough cost per test:

| Test | Approx. cost |
|---|---|
| 10-min voice interview, `gpt-realtime-mini` | ~$0.35 |
| 10-min voice interview, `gpt-realtime` | ~$0.90 |
| 20-turn text interview | ~$0.06 |
| Patient CI full run (16 interviews) | ~$1 |

## Known limits

- Voice+ waits for the whole reply text before speech starts streaming (~1 s TTS start-up on top of the reply).
- The Director sometimes over-labels emotions or flags harmless life details; its instructions say anecdotes are not inventions, but check the log.
- The quick check in the constructor is one interview per robo-student, so a single run is noisy. Run it twice before trusting a "needs work".

- The Director runs after the reply, so a leak can reach the student once before it's corrected.
- If the leak rate is high, gate tier-3 facts before the reply (costs latency).
- Latency is measured from the model's end-of-speech event, so it doesn't include the VAD's silence wait.
- Sessions are in memory and are lost when the server restarts.
