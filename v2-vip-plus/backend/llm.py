from openai import AsyncOpenAI

from backend.config import OPENAI_API_KEY

_client: AsyncOpenAI | None = None


class MissingKey(RuntimeError):
    pass


def client() -> AsyncOpenAI:
    """Created lazily so the server starts (and serves the UI) without a key."""
    global _client
    if not OPENAI_API_KEY:
        raise MissingKey("OPENAI_API_KEY is not set. Copy .env.example to .env and add your key.")
    if _client is None:
        _client = AsyncOpenAI(api_key=OPENAI_API_KEY)
    return _client


def sampling(model: str, temperature: float) -> dict:
    """Reasoning models (o-series, gpt-5 family) reject temperature, so only send it to the others."""
    if model.startswith(("o1", "o3", "o4", "gpt-5")):
        return {}
    return {"temperature": temperature}


# USD per 1M tokens: (input, cached input, output). Check https://openai.com/api/pricing before trusting.
TEXT_PRICES = {
    "gpt-4.1-mini": (0.40, 0.10, 1.60),
    "gpt-4.1-nano": (0.10, 0.025, 0.40),
    "gpt-4.1": (2.00, 0.50, 8.00),
    "gpt-4o-mini": (0.15, 0.075, 0.60),
}


def cost_of(model: str, usage) -> float:
    """Cost of one Responses API call. Unknown models count as 0 (add them to TEXT_PRICES)."""
    if usage is None:
        return 0.0
    price = next((p for name, p in sorted(TEXT_PRICES.items(), key=lambda kv: -len(kv[0]))
                  if model.startswith(name)), None)
    if price is None:
        return 0.0
    cached = getattr(getattr(usage, "input_tokens_details", None), "cached_tokens", 0) or 0
    fresh = usage.input_tokens - cached
    return (fresh * price[0] + cached * price[1] + usage.output_tokens * price[2]) / 1e6
