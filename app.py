"""AskBot - a friendly, concise AI chatbot (Flask + Google Gemini)."""

import json
import os
import random
import threading
import time
from collections import defaultdict, deque

from dotenv import load_dotenv
from flask import Flask, Response, jsonify, render_template, request, stream_with_context
from google import genai
from google.genai import errors, types

load_dotenv()

MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
FALLBACK_MODEL = os.getenv("GEMINI_FALLBACK_MODEL", "gemini-3.1-flash-lite")  # used if MODEL is overloaded
MAX_MESSAGE_CHARS = 4000
MAX_HISTORY = 20  # only send the most recent messages to the model
RATE_LIMIT = int(os.getenv("RATE_LIMIT_PER_MINUTE", "20"))  # messages per user (IP) per minute
RETRY_ATTEMPTS = int(os.getenv("RETRY_ATTEMPTS", "2"))  # extra tries per model when Gemini is busy
RETRY_BASE_DELAY = 0.5  # seconds before the first retry; doubles each time
RETRY_BUDGET = 10  # max seconds spent waiting between retries for one message

SYSTEM_PROMPT = """You are AskBot, a friendly and concise AI assistant.
- Be helpful and warm.
- Keep answers short: usually 1-4 sentences, or a few bullet points when a list really helps.
- Use simple, everyday language. Avoid jargon; if you must use a technical term, explain it briefly.
- If you don't know something or aren't sure, say so honestly. Never make things up.
- Don't pad answers with unnecessary detail. The user can ask follow-up questions for more.
- Write plain text only: no Markdown (no **bold**, # headings or tables). For lists, start lines with "- "."""

app = Flask(__name__)

_client = None


class MissingKeyError(RuntimeError):
    pass


def get_client():
    """Create the Gemini client lazily so the app can start without a key."""
    global _client
    if _client is None:
        api_key = os.getenv("GEMINI_API_KEY")
        if not api_key:
            raise MissingKeyError()
        # Give up after 40 seconds (timeout is in milliseconds) so users aren't left waiting.
        _client = genai.Client(api_key=api_key, http_options=types.HttpOptions(timeout=40_000))
    return _client


# ---------- rate limiting (simple in-memory sliding window) ----------

_hits = defaultdict(deque)
_hits_lock = threading.Lock()


def rate_limited(key):
    """Return True if `key` has sent RATE_LIMIT messages in the last 60 seconds."""
    now = time.monotonic()
    with _hits_lock:
        q = _hits[key]
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= RATE_LIMIT:
            return True
        q.append(now)
        return False


# ---------- errors ----------

def is_timeout(e):
    return "timeout" in type(e).__name__.lower() or "timed out" in str(e).lower()


def is_quick_failure(e):
    """Busy / rate-limited errors that come back fast and often clear up in a second:
    worth waiting briefly and trying the SAME model again."""
    return isinstance(e, errors.APIError) and e.code in (429, 500, 503)


def is_retryable(e):
    """Overloaded or slow: worth trying the backup model.
    (Slow failures - 504 or a timeout - go straight to the backup: retrying would just wait again.)"""
    return is_quick_failure(e) or (isinstance(e, errors.APIError) and e.code == 504) or is_timeout(e)


def backoff_delay(attempt):
    """Exponential backoff with jitter: ~0.5s, ~1s, ~2s... Jitter avoids everyone retrying at once."""
    return RETRY_BASE_DELAY * (2 ** attempt) * random.uniform(0.8, 1.2)


def friendly_error(e):
    """Turn any exception into (message for the user, HTTP status)."""
    if isinstance(e, MissingKeyError):
        return ("AskBot isn't set up yet: the server has no API key. "
                "Add GEMINI_API_KEY to the .env file and restart."), 500
    if isinstance(e, errors.APIError):
        app.logger.warning("Gemini API error %s: %s", e.code, e)
        if e.code == 429:
            return "AskBot is getting too many requests right now. Please wait a moment and try again.", 502
        if e.code in (401, 403) or (e.code == 400 and "API key" in str(e)):
            return "The AI service rejected the API key. Check GEMINI_API_KEY in your .env file.", 502
        if e.code in (500, 503, 504):
            return "The AI service is very busy right now. Please try again in a minute.", 502
        if e.code == 404:
            return "The AI model wasn't found. Check GEMINI_MODEL and GEMINI_FALLBACK_MODEL in your .env file.", 502
        return "The AI service had a problem. Please try again in a moment.", 502
    if is_timeout(e):
        return "AskBot took too long to answer. Please try again.", 504
    app.logger.exception("Unexpected error talking to Gemini", exc_info=e)
    return "Couldn't reach the AI service. Check your internet connection and try again.", 502


# ---------- talking to Gemini ----------

def start_stream(contents):
    """Start a streamed reply and wait for its first piece.

    Retry plan:
      1. Main model. On a quick "busy" error (429/500/503), wait a little and try it again,
         up to RETRY_ATTEMPTS extra times, with growing waits (exponential backoff).
      2. If it still fails, or was slow (504/timeout), switch to the backup model,
         which gets the same retries.
      3. Never spend more than RETRY_BUDGET seconds waiting between tries.
    Returns (first_chunk, rest_of_stream). Errors surface here, before anything is
    sent to the browser, so they can still be returned as a normal error response.
    """
    config = types.GenerateContentConfig(system_instruction=SYSTEM_PROMPT, temperature=0.7)
    models = [MODEL] + ([FALLBACK_MODEL] if FALLBACK_MODEL and FALLBACK_MODEL != MODEL else [])
    waited = 0.0  # seconds spent sleeping between retries for this message
    for i, model in enumerate(models):
        for attempt in range(RETRY_ATTEMPTS + 1):
            try:
                stream = iter(get_client().models.generate_content_stream(
                    model=model, contents=contents, config=config))
                first = next(stream, None)
                if attempt or i:
                    app.logger.warning("Recovered: %s answered on try %d", model, attempt + 1)
                return first, stream
            except Exception as e:
                delay = backoff_delay(attempt)
                within_budget = waited + delay <= RETRY_BUDGET
                if is_quick_failure(e) and attempt < RETRY_ATTEMPTS and within_budget:
                    app.logger.warning("%s busy (%s); waiting %.1fs, then retry %d of %d",
                                       model, getattr(e, "code", e), delay, attempt + 1, RETRY_ATTEMPTS)
                    time.sleep(delay)
                    waited += delay
                    continue
                if i < len(models) - 1 and is_retryable(e):
                    app.logger.warning("%s failed (%s); switching to backup %s",
                                       model, getattr(e, "code", e), models[i + 1])
                    break  # on to the backup model
                raise


def ndjson(**fields):
    return json.dumps(fields) + "\n"


# ---------- routes ----------

@app.get("/")
def index():
    return render_template("index.html", model=MODEL)


@app.post("/api/chat")
def chat():
    if rate_limited(request.remote_addr or "unknown"):
        return jsonify(error=f"Slow down a little! You can send up to {RATE_LIMIT} messages a minute."), 429

    data = request.get_json(silent=True) or {}
    history = data.get("messages")

    # --- validate input ---
    if not isinstance(history, list) or not history:
        return jsonify(error="Please send a message."), 400

    contents = []
    for msg in history[-MAX_HISTORY:]:
        if not isinstance(msg, dict):
            continue
        role = "model" if msg.get("role") == "assistant" else "user"
        text = str(msg.get("content", "")).strip()[:MAX_MESSAGE_CHARS]
        if text:
            contents.append(types.Content(role=role, parts=[types.Part(text=text)]))

    if not contents or contents[-1].role != "user":
        return jsonify(error="Please send a message."), 400

    # --- call the model ---
    try:
        first, stream = start_stream(contents)
    except Exception as e:
        msg, status = friendly_error(e)
        return jsonify(error=msg), status

    # Stream the reply as newline-delimited JSON: {"delta": "..."} lines, then {"done": true}.
    # An error after the reply has started arrives as {"error": "..."}.
    def generate():
        got_text = False
        try:
            if first is not None and first.text:
                got_text = True
                yield ndjson(delta=first.text)
            for chunk in stream:
                if chunk.text:
                    got_text = True
                    yield ndjson(delta=chunk.text)
            if got_text:
                yield ndjson(done=True)
            else:
                yield ndjson(error="AskBot couldn't come up with an answer. Try rephrasing?")
        except Exception as e:
            yield ndjson(error=friendly_error(e)[0])

    return Response(stream_with_context(generate()), mimetype="application/x-ndjson",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


if __name__ == "__main__":
    port = int(os.getenv("PORT", "5000"))
    if os.getenv("FLASK_DEBUG") == "1":
        # Development only: auto-reload and the interactive debugger. Never use this online.
        app.run(debug=True, port=port)
    else:
        from waitress import serve

        host = os.getenv("HOST", "127.0.0.1")
        print(f"AskBot is running on http://localhost:{port}  (press Ctrl+C to stop)")
        serve(app, host=host, port=port, threads=8)
