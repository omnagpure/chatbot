const form = document.getElementById("chat-form");
const input = document.getElementById("input");
const sendBtn = document.getElementById("send-btn");
const clearBtn = document.getElementById("clear-btn");
const messagesEl = document.getElementById("messages");
const emptyState = document.getElementById("empty-state");

// Conversation history sent to the server: [{ role: "user" | "assistant", content }]
let history = [];
let busy = false;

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

function showTyping() {
  const bubble = addMessage("", "bot");
  bubble.innerHTML = '<span class="typing" aria-label="AskBot is typing"><span></span><span></span><span></span></span>';
  return bubble.parentElement; // the whole row, so it can be removed
}

function showError(message, failedText) {
  const bubble = addMessage(`Oops! ${message}`, "error");
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "retry";
  retry.textContent = "Try again";
  retry.addEventListener("click", () => {
    if (busy) return;
    bubble.parentElement.remove();
    sendMessage(failedText, { retry: true });
  });
  bubble.appendChild(document.createElement("br"));
  bubble.appendChild(retry);
}

function updateSendButton() {
  sendBtn.disabled = busy || input.value.trim() === "";
}

function setBusy(value) {
  busy = value;
  updateSendButton();
}

async function sendMessage(text, { retry = false } = {}) {
  history.push({ role: "user", content: text });
  if (!retry) addMessage(text, "user"); // on retry the user's bubble is already shown
  setBusy(true);
  const typing = showTyping();

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: history }),
    });
    const data = await res.json().catch(() => ({}));

    if (!res.ok || !data.reply) {
      throw new Error(data.error || "Something went wrong. Please try again.");
    }
    typing.remove();
    history.push({ role: "assistant", content: data.reply });
    addMessage(data.reply, "bot");
  } catch (err) {
    typing.remove();
    history.pop(); // drop the failed turn so a retry starts clean
    const msg = err instanceof TypeError ? "Couldn't reach the server. Is it running?" : err.message;
    showError(msg, text);
  } finally {
    setBusy(false);
    input.focus();
  }
}

function submitInput() {
  const text = input.value.trim();
  if (!text || busy) return;
  input.value = "";
  autoResize();
  updateSendButton();
  sendMessage(text);
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  submitInput();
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
  history = [];
  messagesEl.querySelectorAll(".row").forEach((el) => el.remove());
  emptyState.hidden = false;
  input.value = "";
  autoResize();
  updateSendButton();
  input.focus();
});

input.focus();
