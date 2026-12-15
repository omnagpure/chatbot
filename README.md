# AskBot

A simple web chatbot: a friendly, concise AI assistant built with **Python (Flask)** and **Google Gemini**.

## Features
- Chat interface with a message box, a **Send** button and a **Clear chat** button
- Real LLM replies from Google Gemini, which has a free tier
- AskBot's personality comes from a system prompt: helpful, short answers, simple language, says so when it doesn't know
- Friendly error messages for a missing or wrong key, rate limits, network problems and server errors
- Responsive layout for desktop and mobile
- The API key stays on the server and never reaches the browser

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

## Project structure
```
app.py               Flask server: system prompt, /api/chat endpoint, error handling
templates/index.html Chat page
static/style.css     Styles (responsive)
static/script.js     Sends messages, shows replies, clears the chat
```

## How it works
The browser keeps the conversation and sends it to `POST /api/chat`. The server adds the AskBot system prompt, calls Gemini and sends back the reply. If something fails, the server returns a short, readable error, and the page shows it in red without crashing.

To use a different model, set `GEMINI_MODEL` in `.env`.
