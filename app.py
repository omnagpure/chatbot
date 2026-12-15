"""AskBot - a friendly, concise AI chatbot (Flask + Google Gemini)."""

import os

from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request
from google import genai
from google.genai import errors, types

load_dotenv()

MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
FALLBACK_MODEL = os.getenv("GEMINI_FALLBACK_MODEL", "gemini-3.1-flash-lite")  # used if MODEL is overloaded
MAX_MESSAGE_CHARS = 4000
MAX_HISTORY = 20  # only send the most recent messages to the model

SYSTEM_PROMPT = """You are AskBot, a friendly and concise AI assistant.
- Be helpful and warm.
- Keep answers short: usually 1-4 sentences, or a few bullet points when a list really helps.
- Use simple, everyday language. Avoid jargon; if you must use a technical term, explain it briefly.
- If you don't know something or aren't sure, say so honestly. Never make things up.
- Don't pad answers with unnecessary detail. The user can ask follow-up questions for more.
- Write plain text only: no Markdown (no **bold**, # headings or tables). For lists, start lines with "- "."""

app = Flask(__name__)

_client = None


def get_client():
    """Create the Gemini client lazily so the app can start without a key."""
    global _client
    if _client is None:
        api_key = os.getenv("GEMINI_API_KEY")
        if not api_key:
            raise RuntimeError("missing_key")
        # Give up after 40 seconds (timeout is in milliseconds) so users aren't left waiting.
        _client = genai.Client(api_key=api_key, http_options=types.HttpOptions(timeout=40_000))
    return _client


def generate_with_fallback(contents):
    """Ask the main model; if it is overloaded or too slow (500/503/504), try the backup model once."""
    config = types.GenerateContentConfig(system_instruction=SYSTEM_PROMPT, temperature=0.7)
    try:
        return get_client().models.generate_content(model=MODEL, contents=contents, config=config)
    except Exception as e:
        overloaded = isinstance(e, errors.APIError) and e.code in (500, 503, 504)
        if not (overloaded or is_timeout(e)) or not FALLBACK_MODEL or FALLBACK_MODEL == MODEL:
            raise
        app.logger.warning("%s is overloaded or slow (%s); retrying with %s", MODEL, e, FALLBACK_MODEL)
        return get_client().models.generate_content(model=FALLBACK_MODEL, contents=contents, config=config)


def is_timeout(e):
    return "timeout" in type(e).__name__.lower() or "timed out" in str(e).lower()


@app.get("/")
def index():
    return render_template("index.html")


@app.post("/api/chat")
def chat():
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
        response = generate_with_fallback(contents)
        reply = (response.text or "").strip()
        if not reply:
            return jsonify(error="AskBot couldn't come up with an answer. Try rephrasing?"), 502
        return jsonify(reply=reply)

    except RuntimeError:
        return jsonify(error="AskBot isn't set up yet: the server has no API key. "
                             "Add GEMINI_API_KEY to the .env file and restart."), 500
    except errors.APIError as e:
        app.logger.warning("Gemini API error %s: %s", e.code, e)
        if e.code == 429:
            msg = "AskBot is getting too many requests right now. Please wait a moment and try again."
        elif e.code in (401, 403) or (e.code == 400 and "API key" in str(e)):
            msg = "The AI service rejected the API key. Check GEMINI_API_KEY in your .env file."
        elif e.code in (500, 503, 504):
            msg = "The AI service is very busy right now. Please try again in a minute."
        elif e.code == 404:
            msg = "The AI model wasn't found. Check GEMINI_MODEL and GEMINI_FALLBACK_MODEL in your .env file."
        else:
            msg = "The AI service had a problem. Please try again in a moment."
        return jsonify(error=msg), 502
    except Exception as e:
        if is_timeout(e):
            return jsonify(error="AskBot took too long to answer. Please try again."), 504
        app.logger.exception("Unexpected error talking to Gemini")
        return jsonify(error="Couldn't reach the AI service. Check your internet connection and try again."), 502


if __name__ == "__main__":
    app.run(debug=True, port=5000)
