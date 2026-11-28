# Plan – VIP (Virtual Interview Patient)

Living plan for the hackaTUM 2026 Avelios challenge. Newest round at the top. Main app: [`v2-vip-plus/`](v2-vip-plus).

## Round 3 – 28.11 afternoon: feedback from the first hands-on test

| Request | What changed | Where |
|---|---|---|
| The UI should look nicer | New design: three columns (patient · chat · notes), chat bubbles, segmented controls, cleaner setup bar, dark mode kept | `web/style.css`, `web/index.html` |
| Avatar must be visible while reading the chat | The avatar sits in a sticky left column next to the chat | `web/index.html` |
| Improve the avatar | Shaded skin, iris colour and eye highlights, real eyelid blinks, gaze shifts, lips and teeth, nose shading, collared shirt, breathing, head tilt per emotion | `web/avatar.js` |
| Trust building takes too long | Every decent question now earns a little trust, empathy earns more, and only long runs of yes/no questions cost a bit. A respectful student reaches trust 4 (private worries unlock) in about 4–6 turns | `backend/ledger.py` |
| The side panel showed all the goals | The full case chart is now team-only (behind *X-ray*, off by default). Students see **Notes**: only what they have uncovered, as short clinical notes, plus their own notes | `web/app.js` |
| On/off for the collected notes | *Auto-notes* switch. Off: the student keeps their own notes or works from memory | `web/index.html` |
| Advanced mode with examination (not in base) | *Level: Base / Advanced*. Advanced adds tools: stethoscope (heart and lung sounds synthesised at the patient's real rate, with murmurs / crackles / wheeze if the case has them), vital-signs monitor, abdominal palpation, ECG trace (sinus, tachycardia, ST depression/elevation, AF). The patient reacts in character ("ooh, cold!", pain when a tender belly is pressed). Findings go into the notes, and the feedback grades the examination (rubric item S13) | `web/exam.js`, `backend/exam.py`, `/api/exam` |
| | Every case now has an `exam` block. The Patient Constructor generates it and lets teachers edit it | `cases/*.json`, `backend/creator.py`, `web/creator.*` |
| | Text mode answers faster: the Director's audit now runs after the reply is on screen | `/api/chat` + `/api/settle` |
| | Questions typed while the patient is still answering are queued instead of lost | `web/app.js` |
| | Mehmet's case cleaned up; the constructor no longer splits one fact into "surface" and "real" copies | `cases/mehmet-yilmaz-rambler.json` |

How to test: start v2 (see README) → Interview → pick a patient → *Text* or *Voice+* → *Advanced* → start, talk, then use the examination tools → hang up → *Generate feedback*.

## Round 2 – 28.11 morning
- Patient Constructor, avatar v1, four supervision strategies (`none`, `director`, `gate`, `router`), supervisor lab, Voice+ (cascade), 6 languages, OSCE rubric, deflect-not-deny for private facts, bug fixes. Results in [`README.md`](README.md).

## Round 1 – 27.11
- v1 MVP (realtime voice, Director, staged facts, trust, feedback, Patient CI) and the ElevenLabs agents (v3).

## Next (ideas, not started)
- [ ] Live voice test with a headset: *Voice* and *Voice+* (pending, needs the team).
- [ ] Realtime voice: let the patient's voice follow the Director's emotion (prompt notes) the way Voice+ does.
- [ ] Examination: more tools (neuro, throat, pupils), and findings that change with the story (e.g. tachycardia worsens if the student waits too long).
- [ ] Notes: compare the student's own notes with the case at the end ("you wrote X, the patient said Y").
- [ ] Constructor: one-click "same disease, two personalities" pair; quick check run twice to reduce noise.
- [ ] Patient CI: re-run the supervisor comparison with the new trust rules (the published numbers use the old ones).
- [ ] Photo-real avatar (Simli / HeyGen LiveAvatar) as an option, if we get an account.

## Open questions for the team
- Which version do we demo live: *Voice* (fastest) or *Voice+* (all supervisors, emotional TTS)?
- Base or Advanced level in the pitch? (Examination is a nice-to-have in the brief.)
- Budget: about $2 of the $30 key used so far.
