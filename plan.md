# Plan – VIP (Virtual Interview Patient)

Living plan for the hackaTUM 2026 Avelios challenge. Newest round at the top. Main app: [`v2-vip-plus/`](v2-vip-plus).

## Round 7 – 28.11 night: public, hosting, 10 more patients
- **10 more patients (51 now)**, medium difficulty, each with a different personality: GERD (Dr Google), heart failure (rambler), gallstone pancreatitis (irritable), migraine (catastrophiser), pneumonia (stoic), appendicitis (downplayer), anxiety (shy), diverticulitis (rambler), type 2 diabetes (Dr Google), sinusitis (irritable). Generated from rotation + difficulty only; renamed for distinct names and varied backgrounds (Ukrainian, Austrian, Spanish, Ghanaian, Japanese...). Quick check: recall 0.80–1.00, no inventions.
- **Feedback** easier to read; **diagnosis guess optional**; latency/cost only in Team view; sources in `docs/assessment-references.md`.
- **Exams** are silent unless they hurt; patients talk a bit faster (by age); no *sigh*-style actions.
- **Patient consistency:** honest surface answers, owned corrections, remembered everyday details (diet etc.).
- Repo public (v1 and the sponsor PDF removed from history); `Dockerfile` for hosting (Hugging Face Spaces).

## Round 6 – a full hospital, distinct names, better avatars, reset
- **Rotations = the departments of a typical teaching hospital (21):** cardiology, pulmonology, gastroenterology, nephrology, endocrinology, rheumatology, hematology & oncology, infectious diseases, geriatrics, general medicine, neurology, psychiatry, dermatology, general surgery, orthopedics & trauma, urology, gynecology & obstetrics, pediatrics (teenagers), ENT, ophthalmology, emergency medicine.
- **41 patients**, two per rotation (one in general medicine). 31 new ones generated with the Patient Constructor from hand-written briefs (diagnosis, twist, personality, origin). As before, **the medical content was written by a model and needs a doctor's review**.
- **Distinct names:** no repeated first or last names. Renamed Klaus Berger → Jerzy Kowalski, Klaus Becker → Dieter Wagner, Lena Hoffmann → Nina Petrović, Lena Bauer → Clara Weiß; removed the duplicate Anna Schmitt. Patients come from varied backgrounds (German, Turkish, Polish, Italian, Greek, Serbian, Russian, Syrian, Nigerian, Spanish, Vietnamese…) with matching accents; voices are spread across all ten.
- Case files are now named after the patient (`cases/dragan-jovanovic.json`).
- **Avatars:** clothing varies (collared shirt, t-shirt, sweater, hoodie, blouse), headscarf option, almond eyes with lid creases and age lines under the eyes, cheek and nose shading, hair strands and side locks; hair style and colour vary with origin and age.
- **Opening lines** are a greeting plus a vague hint only (no details the student should ask for); the constructor follows the same rule now.
- **My progress:** a *Reset progress* button at the top (two clicks, no popup).

## Round 5b – interruptions and the patient card
- **Interrupting the patient (voice mode).** The realtime model sends the reply's text much faster than it speaks, so the whole paragraph used to appear even when the student cut in after a few words. Now the text appears word by word in step with the voice (the speaking rate is learned per session), and when the student interrupts:
  the bubble keeps only what was said, ending in "—" (interrupted); the model is told exactly how much was heard (`conversation.item.truncate`), so it can bring the rest up later if it still matters; and the Director only audits the heard part.
  Tested by simulating realtime events in the browser; still needs a real test with a microphone.
- The patient card shows only the age, not the job.

## Round 5 – simplify: one supervisor, one voice mode, accents
- **Only the Director is left.** The `none`, `gate` and `router` strategies and the *Supervisor* menu are removed from the app and the code (`backend/engine.py` replaces `supervisors.py`). The 28.11 comparison stays in `results/` as the reason we chose the Director; the lab is now the **Quality lab** (Patient CI).
- **Voice+ (cascade) is removed.** Modes: *Voice* (OpenAI realtime) and *Text*.
- **Accents.** Every patient has an accent that fits their background (Mehmet: Turkish, Herbert: light Bavarian…), used in voice mode. With **Random patient**, German-background patients get a random regional accent each time (Bavarian, Swabian, Saxon, Austrian, Swiss, Berlin, Rhineland, northern).
- **Voices described, not named.** The voice menus say how a voice sounds ("Man · deep, calm, natural") instead of the OpenAI name, and the Patient Constructor has a **▶ Listen** button that plays a sample with the chosen accent (text-to-speech preview, cached).

## Round 4b – no spoilers in the patient picker
- The patient list shows only name and age; rotation and personality are no longer shown in the list or on the patient card, so students have to find out who they are talking to.
- New default: **🎲 Random patient** from the chosen rotation (never the same patient twice in a row); a "?" card until the interview starts.

## Round 4 – 28.11 evening: diagnosis, progress, rotations, case checklists

| Request | What changed | Where |
|---|---|---|
| What is X-ray? | Renamed to **Team view**: the full case chart (also what is still hidden) and the Director's turn log, for the team and judges. Off by default because it gives the case away | `web/index.html` |
| Student writes their diagnosis and checks it | After hanging up: *Your working diagnosis (and differentials)* → the feedback says correct / partly / incorrect, shows the case's diagnosis and differentials, and names the key clue | `/api/feedback`, `backend/feedback.py` |
| Store past sessions, show improvement and repeated mistakes | Opt-in *Save to my progress* (stored only in the browser). New **My progress** page: score trend, how often each criterion is passed, recurring mistakes (failed in ≥ half of the last 5), improvements (failed before, passed in the last 2), diagnosis accuracy, and an optional coach summary (one model call, nothing stored on the server) | `web/progress.*`, `backend/progress.py` |
| Are the criteria always the same? | Now two parts, like a real OSCE: **communication** (the same 12 criteria for every patient) and **case content** (a checklist specific to each patient, e.g. "asked whether the headache started suddenly"). Both shown as percentages. The constructor writes the checklist; **it should be reviewed by a doctor** (Avelios mentors) | `cases/*.json` `checklist`, report |
| Rotations (neurology, dermatology, cardiology…) | *Rotation* picker filters the patients. Six new patients: neurology (subarachnoid haemorrhage, TIA with stopped anticoagulation), dermatology (suspected melanoma, psoriasis with possible arthritis), pulmonology (COPD exacerbation), psychiatry (depression with suicidal thoughts) | `cases/`, `web/app.js` |
| | Advanced level gets **Neuro** (pupils, neck stiffness) and **Skin** (lesion drawn from its ABCD features) examinations | `web/exam.js`, `backend/exam.py` |
| | Constructor: rotation, diagnosis, differentials, checklist and all exam fields are editable; split "x_surface"/"x" facts are merged automatically | `backend/creator.py`, `web/creator.*` |
| | Softer female avatar (brows, lashes, jaw, lips) | `web/avatar.js` |

Medical content (diagnoses, checklists, exam findings of generated patients) was written by a language model. Before showing it as "correct", have a medically trained mentor check it.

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
- [ ] Realtime voice: let the patient's voice follow the Director's emotion (prompt notes).
- [ ] Examination: more tools (neuro, throat, pupils), and findings that change with the story (e.g. tachycardia worsens if the student waits too long).
- [ ] Notes: compare the student's own notes with the case at the end ("you wrote X, the patient said Y").
- [ ] Constructor: one-click "same disease, two personalities" pair; quick check run twice to reduce noise.
- [ ] Doctor review of the generated cases (diagnosis, checklist, exam), with a "reviewed" flag shown to students.
- [ ] Progress across devices (needs accounts, which the brief says we can skip).
- [ ] Patient CI: a fresh Director-only run with the new trust rules and the new patients.
- [ ] Photo-real avatar (Simli / HeyGen LiveAvatar) as an option, if we get an account.

## Open questions for the team
- Base or Advanced level in the pitch? (Examination is a nice-to-have in the brief.)
- Budget: about $2.4 of the $30 key used so far.
