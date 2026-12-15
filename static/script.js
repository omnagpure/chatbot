const form = document.getElementById("chat-form");
const input = document.getElementById("input");
const sendBtn = document.getElementById("send-btn");
const clearBtn = document.getElementById("clear-btn");
const messagesEl = document.getElementById("messages");
const emptyState = document.getElementById("empty-state");

const STORAGE_KEY = "askbot-history";
const MAX_SAVED = 50; // messages kept in the browser

// Conversation history sent to the server: [{ role: "user" | "assistant", content }]
let history = loadHistory();
let busy = false;
let controller = null; // AbortController for the reply in progress
let chatVersion = 0; // bumped by Clear chat, so a reply still arriving is ignored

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

function scrollToBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

// Adds a message row. kind: "user" | "bot" | "error". Returns the bubble element.
function addMessage(text, kind) {
  emptyState.hidden = true;

  const row = document.createElement("div");
  row.className = `row ${kind}`;

  if (kind !== "user") {
    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = kind === "error" ? "!" : "A";
    row.appendChild(avatar);
  }

  const bubble = document.createElement("div");
  bubble.className = "msg";
  bubble.textContent = text; // textContent avoids HTML injection
  row.appendChild(bubble);

  messagesEl.appendChild(row);
  scrollToBottom();
  return bubble;
}

function addCopyButton(bubble) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "copy-btn";
  btn.title = "Copy reply";
  btn.textContent = "Copy";
  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(bubble.dataset.text || bubble.textContent);
      btn.textContent = "Copied!";
    } catch {
      btn.textContent = "Couldn't copy";
    }
    setTimeout(() => (btn.textContent = "Copy"), 1500);
  });
  bubble.parentElement.appendChild(btn);
}

function showTyping() {
  const bubble = addMessage("", "bot");
  bubble.innerHTML = '<span class="typing" aria-label="AskBot is typing"><span></span><span></span><span></span></span>';
  return bubble;
}

// beforeRetry: optional cleanup to run before resending (e.g. remove an incomplete reply).
function showError(message, failedText, beforeRetry) {
  const bubble = addMessage(`Oops! ${message}`, "error");
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "retry";
  retry.textContent = "Try again";
  retry.addEventListener("click", () => {
    if (busy) return;
    bubble.parentElement.remove();
    beforeRetry?.();
    // Resend the failed message on its own; the user's bubble is already on screen.
    sendMessage(failedText, { retry: true });
  });
  bubble.appendChild(document.createElement("br"));
  bubble.appendChild(retry);
}

function renderHistory() {
  history.forEach((m) => {
    const bubble = addMessage(m.content, m.role === "user" ? "user" : "bot");
    if (m.role === "assistant") {
      bubble.dataset.text = m.content;
      addCopyButton(bubble);
    }
  });
}

// ---------- send / stop button ----------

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

function setBusy(value) {
  busy = value;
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
  history.push({ role: "user", content: text });
  if (!retry) addMessage(text, "user"); // on retry the user's bubble is already shown
  setBusy(true);
  controller = new AbortController();
  const version = chatVersion;

  const bubble = showTyping();
  let reply = "";

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: history }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "Something went wrong. Please try again.");
    }

    await readStream(res, (delta) => {
      reply += delta;
      bubble.textContent = reply;
      scrollToBottom();
    });
    finishReply(bubble, reply);
  } catch (err) {
    if (version !== chatVersion) return; // chat was cleared meanwhile
    if (err.name === "AbortError" && reply) {
      // Stopped by the user part-way: keep what arrived so far.
      finishReply(bubble, reply);
    } else if (reply) {
      // Failed part-way (e.g. Google got busy): keep the partial reply and explain below it.
      finishReply(bubble, reply);
      const partialRow = bubble.parentElement;
      const [userEntry, partialEntry] = history.slice(-2);
      const msg = err instanceof TypeError ? "The connection dropped." : err.message;
      showError(`${msg} The reply above is incomplete.`, text, () => {
        // Retrying replaces the incomplete reply: drop it and the question (it gets resent).
        partialRow.remove();
        history = history.filter((m) => m !== userEntry && m !== partialEntry);
      });
    } else {
      bubble.parentElement.remove();
      history.pop(); // drop the failed turn so a retry starts clean
      if (err.name === "AbortError") {
        // Stopped before any text arrived: take the message back so it can be edited or resent.
        [...messagesEl.querySelectorAll(".row.user")].pop()?.remove();
        if (!messagesEl.querySelector(".row")) emptyState.hidden = false;
        input.value = text;
        autoResize();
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

function finishReply(bubble, reply) {
  reply = reply.trim();
  bubble.textContent = reply;
  bubble.dataset.text = reply;
  addCopyButton(bubble);
  history.push({ role: "assistant", content: reply });
}

function submitInput() {
  const text = input.value.trim();
  if (!text || busy) return;
  input.value = "";
  autoResize();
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

function autoResize() {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}
input.addEventListener("input", () => {
  autoResize();
  updateSendButton();
});

// Suggestion chips send their text straight away.
document.querySelectorAll(".chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    if (!busy) sendMessage(chip.textContent.trim());
  });
});

clearBtn.addEventListener("click", () => {
  if (history.length > 2 && !confirm("Clear the whole chat?")) return;
  chatVersion++;
  controller?.abort();
  history = [];
  saveHistory();
  messagesEl.querySelectorAll(".row").forEach((el) => el.remove());
  emptyState.hidden = false;
  input.value = "";
  autoResize();
  updateSendButton();
  input.focus();
});

renderHistory();
updateSendButton();
input.focus();
