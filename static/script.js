const form = document.getElementById("chat-form");
const input = document.getElementById("input");
const sendBtn = document.getElementById("send-btn");
const clearBtn = document.getElementById("clear-btn");
const themeBtn = document.getElementById("theme-btn");
const counter = document.getElementById("counter");
const messagesEl = document.getElementById("messages"); // the scrolling area
const thread = document.getElementById("thread"); // where message rows go
const emptyState = document.getElementById("empty-state");

const STORAGE_KEY = "askbot-history";
const THEME_KEY = "askbot-theme";
const MAX_SAVED = 50; // messages kept in the browser
const MAX_CHARS = Number(input.maxLength) || 4000;

// Conversation history sent to the server: [{ role: "user" | "assistant", content, time }]
let history = loadHistory();
let busy = false;
let controller = null; // AbortController for the reply in progress
let chatVersion = 0; // bumped by Clear chat, so a reply still arriving is ignored

const ICON_COPY = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg>';
const ICON_CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>';

// ---------- theme ----------

function currentTheme() {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const next = theme === "dark" ? "light" : "dark";
  themeBtn.setAttribute("aria-label", `Switch to ${next} mode`);
  themeBtn.title = `Switch to ${next} mode`;
}

themeBtn.addEventListener("click", () => {
  const theme = currentTheme() === "dark" ? "light" : "dark";
  applyTheme(theme);
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* not saved, still switches */ }
});

// Until the user picks a theme, follow the computer's setting, even if it changes.
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
  let saved = null;
  try { saved = localStorage.getItem(THEME_KEY); } catch { /* ignore */ }
  if (!saved) applyTheme(e.matches ? "dark" : "light");
});

// ---------- saving the chat in the browser ----------

function loadHistory() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(saved)
      ? saved.filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
      : [];
  } catch {
    return [];
  }
}

function saveHistory() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(history.slice(-MAX_SAVED)));
  } catch {
    /* storage full or disabled: the chat still works, it just won't be saved */
  }
}

// ---------- drawing messages ----------

function formatTime(ms) {
  return new Date(ms || Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function isNearBottom() {
  return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 120;
}

function scrollToBottom(force = false) {
  if (force || isNearBottom()) messagesEl.scrollTop = messagesEl.scrollHeight;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text; // textContent avoids HTML injection
  return node;
}

// Adds a message row. kind: "user" | "bot" | "error". Returns the message text element.
function addMessage(text, kind, time = Date.now()) {
  emptyState.hidden = true;

  const row = el("div", `row ${kind}`);
  const meta = el("div", "meta");
  const body = el("div", "msg", text);

  if (kind === "user") {
    meta.append(el("span", "time", formatTime(time)));
    row.append(body, meta);
  } else {
    meta.append(el("span", "who", kind === "error" ? "Error" : "AskBot"));
    if (kind === "bot") meta.append(el("span", "time", formatTime(time)));
    row.append(meta, body);
  }

  thread.append(row);
  scrollToBottom(true);
  return body;
}

function addCopyButton(body) {
  const btn = el("button", "copy-btn");
  btn.type = "button";
  btn.title = "Copy reply";
  btn.innerHTML = `${ICON_COPY}<span>Copy</span>`;
  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(body.dataset.text || body.textContent);
      btn.innerHTML = `${ICON_CHECK}<span>Copied</span>`;
      btn.classList.add("done");
    } catch {
      btn.innerHTML = `${ICON_COPY}<span>Couldn't copy</span>`;
    }
    setTimeout(() => {
      btn.innerHTML = `${ICON_COPY}<span>Copy</span>`;
      btn.classList.remove("done");
    }, 1500);
  });
  body.parentElement.querySelector(".meta").append(btn);
}

// An empty AskBot message with a blinking cursor, filled in as the reply streams.
function showPending() {
  const body = addMessage("", "bot");
  body.classList.add("streaming");
  body.setAttribute("aria-busy", "true");
  return body;
}

// beforeRetry: optional cleanup to run before resending (e.g. remove an incomplete reply).
function showError(message, failedText, beforeRetry) {
  const body = addMessage(message, "error");
  const retry = el("button", "retry", "Try again");
  retry.type = "button";
  retry.addEventListener("click", () => {
    if (busy) return;
    body.parentElement.remove();
    beforeRetry?.();
    // Resend the failed message on its own; the user's message is already on screen.
    sendMessage(failedText, { retry: true });
  });
  body.append(document.createElement("br"), retry);
}

function renderHistory() {
  history.forEach((m) => {
    const body = addMessage(m.content, m.role === "user" ? "user" : "bot", m.time);
    if (m.role === "assistant") {
      body.dataset.text = m.content;
      addCopyButton(body);
    }
  });
}

// ---------- composer ----------

function updateSendButton() {
  if (busy) {
    sendBtn.disabled = false;
    sendBtn.classList.add("stop");
    sendBtn.title = "Stop";
    sendBtn.setAttribute("aria-label", "Stop the reply");
  } else {
    sendBtn.disabled = input.value.trim() === "";
    sendBtn.classList.remove("stop");
    sendBtn.title = "Send";
    sendBtn.setAttribute("aria-label", "Send");
  }
}

function updateCounter() {
  const n = input.value.length;
  counter.textContent = `${n} / ${MAX_CHARS}`;
  counter.hidden = n < MAX_CHARS * 0.75; // only show the counter when it matters
  counter.classList.toggle("near", n > MAX_CHARS * 0.9);
}

function setBusy(value) {
  busy = value;
  updateSendButton();
}

function autoResize() {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}

function resetInput(text = "") {
  input.value = text;
  autoResize();
  updateCounter();
  updateSendButton();
}

// ---------- talking to the server ----------

// Reads the streamed reply: one JSON object per line ({delta} | {done} | {error}).
async function readStream(res, onDelta) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const event = JSON.parse(line);
      if (event.error) throw new Error(event.error);
      if (event.delta) onDelta(event.delta);
      if (event.done) return;
    }
  }
  throw new Error("The reply was cut off. Please try again.");
}

async function sendMessage(text, { retry = false } = {}) {
  const now = Date.now();
  history.push({ role: "user", content: text, time: now });
  if (!retry) addMessage(text, "user", now); // on retry the user's message is already shown
  setBusy(true);
  controller = new AbortController();
  const version = chatVersion;

  const body = showPending();
  let reply = "";

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: history.map(({ role, content }) => ({ role, content })) }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "Something went wrong. Please try again.");
    }

    await readStream(res, (delta) => {
      reply += delta;
      body.textContent = reply;
      scrollToBottom();
    });
    finishReply(body, reply);
  } catch (err) {
    if (version !== chatVersion) return; // chat was cleared meanwhile
    if (err.name === "AbortError" && reply) {
      // Stopped by the user part-way: keep what arrived so far.
      finishReply(body, reply);
    } else if (reply) {
      // Failed part-way (e.g. Google got busy): keep the partial reply and explain below it.
      finishReply(body, reply);
      const partialRow = body.parentElement;
      const [userEntry, partialEntry] = history.slice(-2);
      const msg = err instanceof TypeError ? "The connection dropped." : err.message;
      showError(`${msg} The reply above is incomplete.`, text, () => {
        // Retrying replaces the incomplete reply: drop it and the question (it gets resent).
        partialRow.remove();
        history = history.filter((m) => m !== userEntry && m !== partialEntry);
      });
    } else {
      body.parentElement.remove();
      history.pop(); // drop the failed turn so a retry starts clean
      if (err.name === "AbortError") {
        // Stopped before any text arrived: take the message back so it can be edited or resent.
        [...thread.querySelectorAll(".row.user")].pop()?.remove();
        if (!thread.querySelector(".row")) emptyState.hidden = false;
        resetInput(text);
      } else {
        const msg = err instanceof TypeError ? "Couldn't reach the server. Is it running?" : err.message;
        showError(msg, text);
      }
    }
  } finally {
    controller = null;
    if (version === chatVersion) saveHistory();
    setBusy(false);
    input.focus();
  }
}

function finishReply(body, reply) {
  reply = reply.trim();
  body.classList.remove("streaming");
  body.removeAttribute("aria-busy");
  body.textContent = reply;
  body.dataset.text = reply;
  addCopyButton(body);
  history.push({ role: "assistant", content: reply, time: Date.now() });
}

function submitInput() {
  const text = input.value.trim();
  if (!text || busy) return;
  resetInput();
  sendMessage(text);
}

// ---------- events ----------

form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (busy) {
    controller?.abort(); // the button is a Stop button while AskBot is replying
  } else {
    submitInput();
  }
});

// Enter sends, Shift+Enter adds a new line.
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submitInput();
  }
});

input.addEventListener("input", () => {
  autoResize();
  updateCounter();
  updateSendButton();
});

// Suggestions send their prompt straight away.
document.querySelectorAll(".chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    if (!busy) sendMessage(chip.dataset.prompt);
  });
});

clearBtn.addEventListener("click", () => {
  if (history.length > 2 && !confirm("Clear the whole conversation?")) return;
  chatVersion++;
  controller?.abort();
  history = [];
  saveHistory();
  thread.replaceChildren();
  emptyState.hidden = false;
  resetInput();
  input.focus();
});

applyTheme(currentTheme());
renderHistory();
updateCounter();
updateSendButton();
scrollToBottom(true);
input.focus();
