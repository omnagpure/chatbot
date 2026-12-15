# AskBot

A simple web chatbot: a friendly, concise AI assistant built with **Python (Flask)** and **Google Gemini**.

## Features
- Chat interface with a message box, a **Send** button and a **Clear chat** button
- Real LLM replies from Google Gemini (free tier), **streamed word by word** as they are written
- AskBot's personality comes from a system prompt: helpful, short answers, simple language, says so when it doesn't know
- **Stop** button to cut a reply short, and a **Copy** button on every reply
- The chat is **saved in your browser**, so it survives a page refresh
- **Light / dark theme toggle** (remembers your choice; follows your system until you pick one)
- Clean black-and-grey design: IBM Plex type, one accent colour, timestamps, a typing cursor, character counter; works on phones
- Suggestion buttons on the empty screen, and the active model shown in the header
- Friendly error messages with a **Try again** button
- **Automatic retries:** when Gemini is busy, AskBot waits a moment and tries again (exponential backoff), then switches to a backup model
- Safe to share: the API key stays on the server, debug mode is off by default, a production server (waitress) is used, and each user is limited to 20 messages a minute

## Setup

1. **Get a free API key** at https://aistudio.google.com/apikey (sign in with a Google account, then click *Create API key*).
2. **Install the dependencies:**
   ```bash
   python -m venv .venv
   .venv\Scripts\activate        # Windows  (macOS/Linux: source .venv/bin/activate)
   pip install -r requirements.txt
   ```
3. **Add your key:** copy `.env.example` to `.env` and paste in your key:
   ```
   GEMINI_API_KEY=your-key-here
   ```
4. **Run it:**
   ```bash
   python app.py
   ```
   Then open http://localhost:5000

## Settings (in `.env`, all optional except the key)
| Setting | Default | What it does |
|---|---|---|
| `GEMINI_API_KEY` | – | Your Gemini API key (required) |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Main model |
| `GEMINI_FALLBACK_MODEL` | `gemini-3.1-flash-lite` | Backup model used when the main one is busy |
| `RATE_LIMIT_PER_MINUTE` | `20` | Max messages per user per minute |
| `RETRY_ATTEMPTS` | `2` | Extra tries per model when Gemini is busy (waits ~0.5s, then ~1s) |
| `PORT` / `HOST` | `5000` / `127.0.0.1` | Where the server listens (use `HOST=0.0.0.0` when hosting online) |
| `FLASK_DEBUG` | `0` | Set to `1` for auto-reload and the debugger while developing. **Never online.** |

## Tests
The tests use a fake Gemini, so they need no API key or internet:
```bash
pip install -r requirements-dev.txt
python -m pytest
```
They also run automatically on GitHub (GitHub Actions) on every push.

## Project structure
```
app.py                     Flask server: system prompt, streaming /api/chat endpoint,
                           backup model, rate limiting, error handling
templates/index.html       Chat page
static/style.css           Styles (responsive, light and dark)
static/script.js           Streams replies, stop/copy/clear, saves the chat in the browser
tests/test_app.py          Automated tests
.github/workflows/tests.yml  Runs the tests on GitHub
```

## How it works
The browser keeps the conversation and sends it to `POST /api/chat`. The server adds the AskBot system prompt and asks Gemini for a reply, trying the backup model if the main one is busy. The reply is streamed back as one JSON line per piece (`{"delta": "..."}`, then `{"done": true}`), and the page adds each piece to the chat bubble as it arrives. If something fails, the server sends a short, readable error and the page shows it with a Try again button.
