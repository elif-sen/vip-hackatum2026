# Runs Pico as a public demo, e.g. on Hugging Face Spaces (Docker SDK, port 7860).
# The OpenAI key comes from the host's secrets as OPENAI_API_KEY; it is never in the image.
FROM python:3.13-slim
RUN useradd -m -u 1000 user
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY --chown=user backend backend
COPY --chown=user cases cases
COPY --chown=user web web
COPY --chown=user results results
RUN mkdir -p data && chown user data
USER user
ENV PUBLIC_DEMO=1 SPEND_CAP_USD=10 PORT=7860
EXPOSE 7860
CMD ["sh", "-c", "uvicorn backend.main:app --host 0.0.0.0 --port ${PORT}"]
