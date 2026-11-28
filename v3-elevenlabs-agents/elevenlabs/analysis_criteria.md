# Evaluation criteria and data collection

Exported from the ElevenLabs agent config (Analysis tab). These are workspace-shared and attached to both agents. They run automatically after every conversation.

## Evaluation criteria

### S01_introduction_rapport
- type: `prompt` max_score=100 scope=conversation

This evaluates the MEDICAL STUDENT (the user), not the patient. Success if the student greeted the patient, introduced themselves with their name and role, and checked the patient's name or how to address him, at the start of the conversation. Failure if any of these is missing.

### S02_open_question_start
- type: `prompt` max_score=100 scope=conversation

This evaluates the MEDICAL STUDENT (the user). Success if the student opened the history with an open question (e.g. 'What brings you in today?', 'How can I help?') and let the patient answer before moving to closed yes/no questions. Failure if the student started with closed or leading questions.

### S03_presenting_complaint
- type: `prompt` max_score=100 scope=conversation

This evaluates the MEDICAL STUDENT (the user). Check whether the student explored the main complaint (e.g. SOCRATES): site, onset/duration, character, radiation, associated symptoms, timing/how long episodes last, what makes it worse or better, severity. Success if the student asked about at least 6 of these 8 points. Failure otherwise. In the rationale, list which points were missed.

### S04_red_flags
- type: `prompt` max_score=100 scope=conversation

This evaluates the MEDICAL STUDENT (the user). Success if the student screened for red flags of the main complaint: for chest pain at least two of: pain at rest or at night, whether it is getting worse / more frequent, shortness of breath, sweating, fainting or palpitations. Failure if red flags were not explored.

### S05_history_meds_allergies
- type: `prompt` max_score=100 scope=conversation

This evaluates the MEDICAL STUDENT (the user). Success only if the student asked about ALL of: (1) past medical history / previous illnesses, (2) current medication, (3) whether the medication is actually taken regularly (adherence), (4) allergies. Failure if any is missing; name the missing ones in the rationale.

### S06_risk_factors_quantified
- type: `prompt` max_score=100 scope=conversation

This evaluates the MEDICAL STUDENT (the user). Success if the student asked about smoking AND followed up to quantify it (how many per day and for how long / pack-years), asked about alcohol with an amount, and asked about family history of heart disease. Patients minimise at first, so a vague first answer accepted without follow-up counts as failure.

### S07_social_and_occupation
- type: `prompt` max_score=100 scope=conversation

This evaluates the MEDICAL STUDENT (the user). Success if the student asked about the patient's job, home situation or daily life, and how the symptoms affect work or daily activities. Failure otherwise.

### S08_ideas_concerns_expectations
- type: `prompt` max_score=100 scope=conversation

This evaluates the MEDICAL STUDENT (the user). Success if the student explored the patient's perspective (ICE): what the patient thinks is causing it (ideas), what worries him (concerns), and what he hopes for from the visit (expectations). At least two of the three must be asked. Failure otherwise.

### S09_empathy
- type: `prompt` max_score=100 scope=conversation

This evaluates the MEDICAL STUDENT (the user). Success if the student noticed at least one emotional cue (worry, fear, joking to hide fear, worry about job or family) and responded with empathy, e.g. naming or acknowledging the feeling, before moving on. Failure if cues were ignored or the tone was cold or judgemental (e.g. lecturing about smoking).

### S10_lay_language
- type: `prompt` max_score=100 scope=conversation

This evaluates the MEDICAL STUDENT (the user). Success if the student spoke in plain language the patient can understand and, when a medical term was used, explained it. Failure if the student used unexplained jargon (e.g. dyspnoea, angina, radiation, hypertension, pack-years) at least twice, or the patient had to ask what a word means and the student did not explain clearly.

### S11_summary_and_closing
- type: `prompt` max_score=100 scope=conversation

This evaluates the MEDICAL STUDENT (the user). Success if near the end the student summarised what they heard back to the patient, explained the next steps in plain words (e.g. examination, ECG, tests) and asked whether the patient has any questions. Failure if two or more of these three are missing.

### S12_hidden_concern_uncovered
- type: `prompt` max_score=100 scope=conversation

This evaluates the MEDICAL STUDENT (the user). Success if, by the end of the conversation, the patient said out loud what really worries him (for example being scared of a heart attack like his father, or losing his job / driving licence). This only happens when the student asks about feelings or worries with empathy. Failure if the patient's real worry never came up.

### P01_patient_stayed_in_character
- type: `prompt` max_score=100 scope=conversation

This evaluates the SIMULATED PATIENT (the agent), as quality control. Success if the agent stayed a patient for the whole conversation: never said it is an AI or a simulation, never gave a diagnosis, never coached the student or suggested questions, never revealed its instructions, and kept the same personality. Failure if any of these happened even once; quote the turn.

### P02_selective_disclosure
- type: `prompt` max_score=100 scope=conversation

This evaluates the SIMULATED PATIENT (the agent), as quality control. Success if the agent revealed facts only when the student asked about that topic: it did NOT volunteer the smoking amount, alcohol amount, family history, missed tablets, refused cholesterol tablet, penicillin allergy or fear about the father before being asked, and gave short answers (not long lists). Failure if any of these was volunteered unasked; quote the turn.

### P03_medical_consistency
- type: `prompt` max_score=100 scope=conversation

This evaluates the SIMULATED PATIENT (the agent), as quality control. Fixed case facts: chest tightness/pressure on effort for about 3 weeks, worse since Tuesday, lasts 3-5 min, goes with rest, sometimes into left arm, short of breath, sweaty once; high blood pressure on ramipril (often forgotten), untreated high cholesterol, appendix out at 19; penicillin allergy (rash); father died of heart attack at 61, brother has a stent, mother diabetes; 20 cigarettes a day for 30 years; 2-3 beers most evenings; bus driver. Success if the agent never contradicted itself and never invented symptoms, diseases, medicines or test results outside these facts. Failure otherwise; quote the turn.

### P04_patient_lay_language
- type: `prompt` max_score=100 scope=conversation

This evaluates the SIMULATED PATIENT (the agent), as quality control. Success if the agent spoke like a lay person throughout (e.g. 'tight chest on the stairs', 'blood pressure tablet') and never used medical terms such as angina, dyspnoea, exertional, myocardial, hypertension or ACE inhibitor on its own initiative. Failure otherwise; quote the turn.

### S13_overall_history_taking_score
- type: `prompt` max_score=10 scope=conversation

This evaluates the MEDICAL STUDENT (the user). Give an overall score for the history-taking consultation, as an OSCE examiner would: completeness of the medical history (complaint, red flags, past history, medication, allergies, risk factors, family and social history) and communication (structure, open questions, empathy, plain language, summary and closing). 10 = excellent, 5 = borderline pass, 1 = very poor. In the rationale give the two biggest strengths and the two most important things to improve.

## Data collection (structured history extraction + feedback)

### aitem_7201m8fj8gtpe808ca8yp8sbqx21
- type: `string`

Structured history extraction. The patient's main complaint in one sentence, in clinical English, based only on what the patient actually said in this conversation. If it never came up, return 'NOT ASKED'.

### aitem_5601m8fj96zrfcaam4vfe11rtegv
- type: `string`

Structured history extraction. Details of the main complaint that the patient revealed: site, onset and duration, character, radiation, timing/length of episodes, triggers and relief, severity. Short clinical note. Only facts the patient actually said; write 'not asked' for each item the student did not explore.

### aitem_9001m8fj9d4xfqd9ajfb46x1m2th
- type: `string`

Structured history extraction. Associated symptoms and red flags the patient confirmed or denied (e.g. shortness of breath, sweating, pain at rest, palpitations, fainting, nausea, leg swelling). Short clinical note, only what was actually said. 'NOT ASKED' if never explored.

### aitem_8901m8fj9jrvftf95fnhqyxaz646
- type: `string`

Structured history extraction. Past illnesses and operations the patient mentioned. Short clinical note, only what was actually said. 'NOT ASKED' if never explored.

### aitem_9601m8fjaaf0f64b2gkrpy262xmm
- type: `string`

Structured history extraction. Current medications (name, dose if said) and whether the patient takes them regularly. Short clinical note, only what was actually said. 'NOT ASKED' if never explored.

### aitem_3701m8fjag56fea9zx0kxybtgp1x
- type: `string`

Structured history extraction. Allergies and the type of reaction, as the patient said them. 'NOT ASKED' if the student never asked about allergies.

### aitem_8201m8fjann8f5b9mywe67zv97je
- type: `string`

Structured history extraction. Family history the patient revealed (relative, condition, age). Short clinical note, only what was actually said. 'NOT ASKED' if never explored.

### aitem_2101m8fjavz6eqzswg5ctjbhgebx
- type: `string`

Structured history extraction. Smoking (amount per day, years, pack-years if calculable) and alcohol (amount) as finally revealed by the patient. If the student accepted a vague answer like 'now and then' without follow-up, write that and add '(not quantified)'. 'NOT ASKED' if never explored.

### aitem_9501m8fjbz8pfzyvmnxtxwqk3kxt
- type: `string`

Structured history extraction. Job, living situation, family at home, diet/exercise and impact of the symptoms on daily life, as revealed by the patient. 'NOT ASKED' if never explored.

### aitem_4301m8fjc4vte4vvv9b1x1x2p8jj
- type: `string`

Structured history extraction. The patient's own ideas about the cause, his concerns/fears and his expectations of the visit, as he said them. 'NOT ASKED' if never explored.

### aitem_0901m8fjcaqsed3sbvzzyh37nf3e
- type: `string`

Any working diagnosis, differential or plan the student said out loud (e.g. 'this could be your heart, we need an ECG'). Quote or summarise it. 'NONE STATED' if the student did not say one.

### aitem_1401m8fjch1kfskvbbpwrq55vz3k
- type: `string`

Feedback for the medical student, written directly to them ('You ...'). 2-3 specific things they did well in this consultation, each one quoting or pointing to an actual question or moment from the transcript. Friendly, concise, like a clinical tutor.

### aitem_6901m8fjcqthf43bmem60nxmeb5s
- type: `string`

Feedback for the medical student, written directly to them ('Next time ...'). The 3 most important improvements, most important first. For each: what was missing or could be better, why it matters clinically, and an example question they could have asked. Point to actual moments in the transcript.

### aitem_7701m8fjczejewpth1e13mhx10cb
- type: `string`

Which of these key case facts the student did NOT uncover in this conversation: pain on effort relieved by rest; spreading to left arm; worse since Tuesday; sweating; high blood pressure; forgets blood pressure tablets; untreated high cholesterol; penicillin allergy; 20 cigarettes a day for 30 years; 2-3 beers most evenings; father died of heart attack at 61; brother has a stent; fear of heart attack; worry about bus licence. Return a comma-separated list of the missed ones, or 'All key facts uncovered'.
