"""Conversation state: what the patient has revealed, what it only hinted at, and how much it trusts the student."""

from dataclasses import dataclass, field

from backend.cases import SECTION_TITLES, fact_tiers

# Trust change per student communication act (labelled by the Director).
# Tuned so a respectful student reaches trust 4 (private facts unlock) in about 4-6 turns.
ACT_DELTA = {"empathy": 1.5, "open": 1.0, "summary": 1.0, "explaining": 0.5, "closed": 0.25, "other": 0.25,
             "jargon": -0.5, "dismissive": -1.0}

TRUST_STYLE = [
    "You are closed off, answer in as few words as possible and want to leave.",
    "You are guarded and brief.",
    "You are polite but reserved.",
    "You are fairly open and give a little more detail.",
    "You feel safe with this student and are willing to share what really worries you.",
    "You trust this student completely.",
]


@dataclass
class Ledger:
    trust: float = 2.0
    asked: set[str] = field(default_factory=set)
    revealed: set[str] = field(default_factory=set)
    surface: set[str] = field(default_factory=set)
    improvised: list[str] = field(default_factory=list)
    leaks: list[str] = field(default_factory=list)
    inventions: list[str] = field(default_factory=list)
    contradictions: list[str] = field(default_factory=list)
    student_jargon: list[str] = field(default_factory=list)
    patient_jargon: list[str] = field(default_factory=list)
    out_of_character: int = 0
    acts: list[str] = field(default_factory=list)
    trust_history: list[float] = field(default_factory=list)
    closed_streak: int = 0
    interruptions: int = 0

    @classmethod
    def for_case(cls, case: dict) -> "Ledger":
        start = float(case.get("trust", {}).get("start", 2))
        return cls(trust=start, trust_history=[start])

    def apply(self, case: dict, audit: dict, interrupted: bool = False) -> dict:
        """Merge one Director audit into the ledger. Returns what changed this turn."""
        tiers = fact_tiers(case)
        valid = set(tiers)
        asked = set(audit["asked_fact_ids"]) & valid
        revealed = set(audit["revealed_fact_ids"]) & valid
        surface = {f for f in audit["surface_given_ids"] if tiers.get(f) == 3}  # only tier-3 facts have a surface answer

        self.asked |= asked
        # A leak is a tier-2+ fact told before the student ever asked about it.
        new_leaks = sorted(f for f in revealed - self.asked - self.revealed if tiers[f] >= 2)
        new_revealed = sorted(revealed - self.revealed)
        self.revealed |= revealed
        new_surface = sorted(surface - self.revealed - self.surface)
        self.surface = (self.surface | surface) - self.revealed

        act = audit["student_act"]
        self.acts.append(act)
        self.closed_streak = self.closed_streak + 1 if act == "closed" else 0
        delta = ACT_DELTA.get(act, 0.0)
        if self.closed_streak >= 6:  # a long interrogation of yes/no questions feels cold
            delta -= 0.25
        if interrupted:
            delta -= 0.25
            self.interruptions += 1
        before = self.trust
        self.trust = max(0.0, min(5.0, self.trust + delta))
        self.trust_history.append(self.trust)

        self.leaks += new_leaks
        self.inventions += audit["inventions"]
        self.contradictions += audit["contradictions"]
        self.improvised += audit["improvised"]
        self.student_jargon += audit["jargon_terms"]
        self.patient_jargon += audit["patient_jargon"]
        self.out_of_character += int(audit["out_of_character"])

        return {
            "trust_before": before,
            "trust_delta": round(self.trust - before, 2),
            "revealed": new_revealed,
            "surface": new_surface,
            "leaks": new_leaks,
        }

    # ---- prompt helpers -------------------------------------------------
    def said_summary(self, case: dict) -> str:
        by_id = {f["id"]: f for f in case["facts"]}
        lines = []
        for fid in sorted(self.revealed):
            lines.append(f"- you told the student: {by_id[fid]['truth']}")
        for fid in sorted(self.surface):
            lines.append(f"- you only said \"{by_id[fid]['surface']}\" about [{fid}] so far")
        lines += [f"- you mentioned: {x}" for x in self.improvised[-10:]]
        return "\n".join(lines)

    def trust_style(self) -> str:
        return TRUST_STYLE[int(self.trust)]

    # ---- views ----------------------------------------------------------
    def view(self, case: dict) -> dict:
        facts = []
        for f in case["facts"]:
            if f["id"] in self.revealed:
                state = "on"
            elif f["id"] in self.surface:
                state = "surface"
            elif f["tier"] == 4 and self.trust < f.get("min_trust", 4):
                state = "locked"
            else:
                state = "off"
            facts.append({
                "id": f["id"],
                "section": f["section"],
                "section_title": SECTION_TITLES.get(f["section"], f["section"]),
                "label": f.get("chart", f["truth"]),
                "surface": f.get("surface"),
                "concealed": bool(f.get("concealed")),
                "tier": f["tier"],
                "min_trust": f.get("min_trust"),
                "red_flag": f["id"] in case.get("red_flags", []),
                "state": state,
            })
        return {
            "trust": self.trust,
            "trust_history": self.trust_history,
            "facts": facts,
            "found": len(self.revealed),
            "total": len(case["facts"]),
            "leaks": self.leaks,
            "inventions": self.inventions,
            "contradictions": self.contradictions,
            "patient_jargon": self.patient_jargon,
            "out_of_character": self.out_of_character,
            "interruptions": self.interruptions,
        }

    def to_dict(self) -> dict:
        return {
            "trust": self.trust,
            "asked": sorted(self.asked),
            "revealed": sorted(self.revealed),
            "surface_only": sorted(self.surface),
            "improvised": self.improvised,
        }
