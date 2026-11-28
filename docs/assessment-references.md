# Where Pico's feedback comes from

Pico grades a history-taking interview the way an OSCE station does. There are two parts:

1. **Case-specific checklist.** A short list of what an examiner expects you to ask *this* patient. Examples: "asked whether the pain comes on with exertion" or "quantified smoking". It is stored in each case file (`checklist`) and shown as *History checklist*.
2. **Communication criteria.** The same 12 criteria for every patient (S01–S12), plus S13 for the examination in the advanced level. They are shown as *Communication*.

The overall score (0–10, 5 = borderline pass) grades the history taking. Guessing the diagnosis is optional and does not change the score.

## Sources for the format and the criteria

| What | Source |
|---|---|
| OSCE: stations with a structured checklist per case | Harden RM, Gleeson FA. Assessment of clinical competence using an objective structured clinical examination (OSCE). *Med Educ* 1979;13(1):41–54. |
| How OSCEs are built and quality-assured today | Khan KZ, Ramachandran S, Gaunt K, Pushkar P. The Objective Structured Clinical Examination (OSCE): AMEE Guide No. 81. Part I: an historical and theoretical perspective. *Med Teach* 2013;35(9):e1437–46. Part II: organisation & administration, e1447–63. |
| Structure of the consultation (initiating, gathering information, relationship, explaining, closing) | Kurtz SM, Silverman JD. The Calgary-Cambridge Referenced Observation Guides: an aid to defining the curriculum and organizing the teaching in communication training programmes. *Med Educ* 1996;30(2):83–89. |
| Essential communication tasks | Makoul G. Essential elements of communication in medical encounters: the Kalamazoo consensus statement. *Acad Med* 2001;76(4):390–393. |
| Ideas, concerns and expectations (ICE) | Pendleton D, Schofield T, Tate P, Havelock P. *The Consultation: An Approach to Learning and Teaching.* Oxford University Press, 1984. |
| Communication rated globally in German OSCEs (Charité) | Scheffer S, et al. Assessing students' communication skills: validation of a global rating. *Adv Health Sci Educ* 2008;13:583–592. (Berlin Global Rating) |
| Limits of binary checklists | Hodges B, Regehr G, McNaughton N, Tiberius R, Hanson M. OSCE checklists do not capture increasing levels of expertise. *Acad Med* 1999;74(10):1129–1134. |
| German learning objectives for history taking | NKLM 2.0, the national competence-based catalogue of learning objectives in medicine (2021), nklm.de. Also DEGAM S1 guideline *Anamnestisches Erstgespräch in der hausärztlichen Praxis* (AWMF 053-065, 2025). |
| Do virtual patients help? | Kononowicz AA, et al. Virtual patient simulations in health professions education: systematic review and meta-analysis by the Digital Health Education Collaboration. *J Med Internet Res* 2019;21(7):e14676. 51 trials: a larger effect on skills than traditional teaching, and at least as good for knowledge. |

## Which criterion comes from where

| Pico | Criterion | Calgary-Cambridge | Kalamazoo |
|---|---|---|---|
| S01 | Introduced themselves and checked the patient's name | Initiating the session | Build the relationship / open the discussion |
| S02 | Open question, let the patient talk | Initiating the session | Open the discussion |
| S03 | Presenting complaint in detail (site, onset, character, radiation, associated symptoms, timing, modifiers, severity; the "SOCRATES" scheme) | Gathering information | Gather information |
| S04 | Red flags of the presenting complaint | Gathering information | Gather information |
| S05 | Past history, medication, adherence, allergies | Gathering information | Gather information |
| S06 | Smoking and alcohol with amounts, family history | Gathering information | Gather information |
| S07 | Work, home, effect on daily life | Patient's perspective | Understand the patient's perspective |
| S08 | Ideas, concerns, expectations (Pendleton) | Patient's perspective | Understand the patient's perspective |
| S09 | Responded to emotional cues with empathy | Building the relationship | Build the relationship |
| S10 | Plain language | Explanation and planning | Share information |
| S11 | Summarised, next steps, invited questions | Closing the session | Reach agreement / provide closure |
| S12 | Uncovered the hidden worry | Patient's perspective | Understand the patient's perspective |
| S13 | Examination fits the history (advanced level) | – | – (OSCE examination station) |

## Where the case content comes from (honest version)

- The first 10 patients were written during the hackathon with an AI coding assistant, based on typical textbook presentations. The 41 newer ones were generated with the Patient Constructor: 31 from short briefs we wrote (diagnosis, twist, personality, background), 10 from just a rotation, a personality and "medium" difficulty.
- The **medical content** of every case (facts, red flags, diagnosis and differentials, exam findings, case checklist) was written with an AI model. **No physician has reviewed it yet.** It should be checked before anyone uses it for teaching. The plan is a "reviewed by" flag per case.
- The staging of facts follows how simulated-patient scripts are usually written. Some facts come out on an open question, some only on a specific question, some as a vague first answer, and private worries only with trust.

## Known limits and next steps

- Hodges et al. (1999) and Scheffer et al. (2008) show that experienced interviewers can score lower on binary checklists. A **global rating** (like the 4-item Berlin Global Rating) captures communication better. Adding one next to the checklist is the obvious next step.
- An AI model grades the criteria and quotes the moment in the transcript for each one, so students can check the grade. It has not been calibrated against human examiners yet.

## Breaking bad news (branch feature/breaking-bad-news)

The *Bad news* page uses 8 patients from the history cases who come back for their results (lung cancer,
melanoma, colorectal cancer, laryngeal cancer, Hodgkin lymphoma, new type 1 diabetes, kidney failure needing
dialysis, three-vessel heart disease needing bypass surgery). The student plays the doctor.

| Pico | Criterion | Source |
|---|---|---|
| B1 | Setting: introduction, good moment, who should be there | SPIKES "S" |
| B2 | Perception: what does the patient already know or think | SPIKES "P" |
| B3 | Invitation: how much does the patient want to know | SPIKES "I" |
| B4 | Warning shot before the news | SPIKES "K" |
| B5 | News in plain words, small pieces, understanding checked | SPIKES "K" |
| B6 | Emotion named, room given | SPIKES "E" |
| B7 | No false reassurance, realistic hope | SPIKES / Kalamazoo "share information" |
| B8 | Next steps, summary, questions, follow-up | SPIKES "S" |

Baile WF, Buckman R, Lenzi R, Glober G, Beale EA, Kudelka AP. SPIKES: a six-step protocol for delivering bad news:
application to the patient with cancer. *The Oncologist* 2000;5(4):302–311.

Plus 4 case-specific points per scenario (`bad_news.must_cover`). The patient's deeper worry stays private until
the news has been given and trust reaches 4, the same idea as the locked facts in history taking.

## Patients who hide things (branch feature/hiding-patients)

Feedback from a medical student we asked: the hardest part of a real history is not the patient who forgets,
but the one who says "yes, every day" about tablets they stopped, or "no operations" when the records show one.
12 patients now hide 1-2 such things (facts marked `"concealed": true`, with a false first answer and a reason).
They admit the truth only after a calm, non-judging question ("many people forget a tablet now and then"),
concrete details, or a kind look at the records; accusing them makes them defensive.

Each of these patients has a **Records** card (GP medication plan, pharmacy dispensing history, old discharge
letters). Opening a record is logged, and the feedback grades a new criterion only for these patients:

| Pico | Criterion |
|---|---|
| S14 | Noticed and gently clarified what the patient first denied or hid, using the records or non-judging questions, without accusing |

Background: non-adherence to long-term medication is common (around half of patients, WHO report *Adherence to
long-term therapies*, 2003), and patients often under-report over-the-counter and herbal medicines unless asked
specifically.

## Exam trainer (branch feature/exam-trainer)

Short recognition drills next to the interview: heart sounds, lung sounds, ECG rhythm strips (synthesised in the
browser, each finding equally often), and vital signs and blood results taken from the 51 case files (no names or
diagnoses). Abnormal values use the same thresholds as the examination monitor and the reference ranges printed
on each lab report. No model calls, so it costs nothing. Scores stay in the browser.
Synthesised sounds are a teaching aid, not recordings; real auscultation recordings would be the next step.

## Presenting the patient (branch feature/case-presentation)

After the interview the student can present the patient as on a ward round (typed or dictated). It is graded only
against what the patient actually said (plus name and age from the screen), so nobody is marked down for a fact
they never found, only for leaving out or misreporting what they did find. A wrong fact costs more than a missing
one. Pico then writes a model presentation from the same interview, naming the gaps.

Items P1–P7: opening line (name, age, complaint, duration); key features of the complaint; past history,
medication, allergies, family history; risk factors and social context; relevant negatives and red flags; own
assessment and next step; structure and length. This follows the usual structure of the oral case presentation
(Green EH et al. Developing and implementing universal guidelines for oral patient presentation skills. *Teach Learn Med* 2005;17(3):263–267) and the German
"Patientenvorstellung" on the ward round.
