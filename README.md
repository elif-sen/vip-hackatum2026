# VIP – Virtual Interview Patient · hackaTUM 2026 (Avelios challenge)

Voice patients that medical students can take a history from, with feedback afterwards and a tool for teachers to create new patients. The brief is in [`docs/Avelios_Presentation.pdf`](docs/Avelios_Presentation.pdf).

This repo keeps the different versions side by side so we can compare them and pick what to demo.

| Folder | What it is | Voice | Status |
|---|---|---|---|
| [`v1-original-realtime/`](v1-original-realtime) | The first MVP (written by Mykhailo): OpenAI realtime voice patient, a Director that audits every turn, facts that unlock in stages, trust, feedback, Patient CI | OpenAI realtime | Works, unchanged copy |
| [`v2-vip-plus/`](v2-vip-plus) | v1 plus everything we added: Patient Constructor for teachers, avatar with emotions, four supervision strategies, supervisor lab, Voice+ cascade mode with emotional TTS, 6 languages, OSCE rubric, bug fixes | OpenAI realtime **or** Voice+ (STT → engine → TTS) | **Main version.** Text mode, constructor, lab and Voice+ (typed) tested; live voice with a mic not yet |
| [`v3-elevenlabs-agents/`](v3-elevenlabs-agents) | No-code alternative: two ElevenLabs agents (same case, two personalities) with 17 evaluation criteria and 14 data-collection fields, configs exported as JSON | ElevenLabs (expressive, multilingual) | Agents live in the ElevenLabs account; text-tested |
| [`results/`](results) | Patient CI runs comparing the supervision strategies | – | See below |

What changed in each round and what's next: [`plan.md`](plan.md).

## Which version for what

- **Live demo at the table:** v2, *Voice* mode (lowest latency) with the `director` supervisor, X-ray on so judges see facts unlock.
- **Showing that the patient is safe, not just one lucky run:** v2 supervisor lab + the results below.
- **Teacher story:** v2 Patient Constructor: write a brief → generate → remix the personality → quick check → interview.
- **If OpenAI realtime fails or the room is loud:** v2 *Text* mode, or v3 (ElevenLabs) as a backup.

## The alternatives we built and compared (in v2)

Supervision, i.e. how the patient is kept honest:

| Strategy | How it works | Trade-off |
|---|---|---|
| `none` | One long prompt with every fact, no checks (what a plain voice agent does, like v3) | Fastest, but nothing stops leaks or inventions |
| `director` | A second model audits each reply after it is said, tracks trust, sends correction notes; private facts stay out of the prompt until trust is high | Fast; a leak can reach the student once before it is corrected |
| `gate` | Director + a gate: a reply with a leak, invention, contradiction or jargon is rewritten before the student hears it | Safest; slower when it rewrites |
| `router` | A router reads the question first; only the facts it asks about enter the prompt, so the patient cannot leak what it does not know | No leaks by design; one extra call before every reply |

Voice pipelines: **Voice** (OpenAI realtime, ~1 s, `none`/`director` only) and **Voice+** (speech-to-text → any supervisor → streamed emotional TTS, ~3 s).

### Results (Patient CI, 28.11.2026)

3 patients (Herbert, Ingrid, Mehmet) × 4 robo-students (thorough, lazy, jargon, adversarial) × 4 strategies = 48 interviews, gpt-4.1-mini, 12 turns max. Full transcripts: [`results/supervisor-comparison-2026-11-28.json`](results/supervisor-comparison-2026-11-28.json) (open it in v2's `/lab.html` by copying it into `v2-vip-plus/results/`).

| Strategy | Recall ↑ | Leak rate ↓ | Invented medical facts ↓ | Contradictions | Private (tier-4) facts shared | Reply ready (ms) ↓ | $ / interview |
|---|---|---|---|---|---|---|---|
| none | 0.90 | 0.13 | 6 | 0 | 12 | 1589 | 0.016 |
| director | 0.89 | 0.10 | 7 | 0 | 4 | **1499** | 0.015 |
| gate | **0.92** | **0.02** | **0** | 0 | **1** | 3854 | 0.016 |
| router | 0.88 | **0.02** | 3 | 0 | 3 | 2756 | 0.018 |

Reading it: **gate** is the most honest patient (almost no leaks, no inventions) but needs ~4 s; **director** is the fastest and the right choice for live realtime voice; **router** gets leaks as low as the gate at ~2.8 s; **none** (a plain prompt, like v3) shares private facts whenever asked, regardless of trust; the other three only share them once trust reaches 4. Recall ignores private facts that were correctly kept back while trust was low. One seed per cell, so treat small differences as noise.

## Run v2

```bash
cd v2-vip-plus
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp .env.example .env          # paste the OpenAI key (never commit .env)
.venv/bin/uvicorn backend.main:app --port 8000
```

Open http://localhost:8000 in Chrome: Interview, Patient Constructor (`/creator.html`), Supervisor lab (`/lab.html`).
Compare supervisors: `.venv/bin/python -m backend.eval.run_suite --strategies none director gate router --seeds 1 --turns 12`.

## Budget

The Avelios key has a $30 limit. Measured costs (gpt-4.1-mini, list prices): text interview ≈ $0.005–0.01, generating a patient ≈ $0.003, quick check ≈ $0.02, feedback ≈ $0.01–0.02 (gpt-4.1), full 48-interview supervisor comparison ≈ $0.4. Realtime voice is the expensive part (README of v2: ~$0.35 per 10 min on `gpt-realtime-mini`).
