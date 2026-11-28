import json
from functools import lru_cache

from backend.config import CASES_DIR

SECTION_TITLES = {
    "complaint": "Presenting complaint",
    "hpi": "History of presenting complaint",
    "pmh": "Past medical history",
    "meds": "Medication",
    "social": "Social history",
    "family": "Family history",
    "ice": "Ideas, concerns, expectations",
}


@lru_cache(maxsize=None)
def load_case(case_id: str) -> dict:
    path = CASES_DIR / f"{case_id}.json"
    if not path.is_file() or path.parent != CASES_DIR:
        raise KeyError(case_id)
    return json.loads(path.read_text())


def list_cases() -> list[dict]:
    out = []
    for path in sorted(CASES_DIR.glob("*.json")):
        c = load_case(path.stem)
        out.append({
            "id": c["id"],
            "name": c["patient"]["name"],
            "age": c["patient"]["age"],
            "job": c["patient"]["job"],
            "archetype": c["personality"]["archetype"],
            "teaching_goal": c.get("teaching_goal", ""),
            "specialty": c.get("specialty", "general medicine"),
            "bad_news": bool(c.get("bad_news")),
        })
    return out


def fact_tiers(case: dict) -> dict[str, int]:
    return {f["id"]: f["tier"] for f in case["facts"]}


def save_case(case: dict, overwrite: bool = False) -> str:
    """Write a validated case to cases/<id>.json. Without overwrite, a free id is chosen."""
    base, n = case["id"], 2
    path = CASES_DIR / f"{base}.json"
    while path.exists() and not overwrite:
        case["id"] = f"{base}-{n}"
        path, n = CASES_DIR / f"{case['id']}.json", n + 1
    if path.parent != CASES_DIR:
        raise KeyError(case["id"])
    path.write_text(json.dumps(case, indent=2, ensure_ascii=False) + "\n")
    load_case.cache_clear()
    return case["id"]
