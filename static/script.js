const form = document.getElementById("chat-form");
const input = document.getElementById("input");
const sendBtn = document.getElementById("send-btn");
const clearBtn = document.getElementById("clear-btn");
const messagesEl = document.getElementById("messages");
const emptyState = document.getElementById("empty-state");

// Conversation history sent to the server: [{ role: "user" | "assistant", content }]
let history = [];
let busy = false;

function addMessage(text, kind) {
  emptyState.hidden = true;
  const div = document.createElement("div");
  div.className = `msg ${kind}`;
  div.textContent = text; // textContent avoids HTML injection
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return div;
}

function showTyping() {
  const div = addMessage("", "bot");
  div.innerHTML = '<span class="typing" aria-label="AskBot is typing"><span></span><span></span><span></span></span>';
  return div;
}

function setBusy(value) {
  busy = value;
  sendBtn.disabled = value;
  sendBtn.textContent = value ? "…" : "Send";
}

async function sendMessage(text) {
  history.push({ role: "user", content: text });
  addMessage(text, "user");
  setBusy(true);
  const typing = showTyping();

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: history }),
    });
    const data = await res.json().catch(() => ({}));
    typing.remove();

    if (!res.ok || !data.reply) {
      throw new Error(data.error || "Something went wrong. Please try again.");
    }
    history.push({ role: "assistant", content: data.reply });
    addMessage(data.reply, "bot");
  } catch (err) {
    typing.remove();
    // Drop the failed user turn so the next attempt starts clean.
    history.pop();
    const msg = err instanceof TypeError
      ? "Couldn't reach the server. Is it running?"
      : err.message;
    addMessage(`⚠️ ${msg}`, "error");
  } finally {
    setBusy(false);
    input.focus();
  }
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || busy) return;
  input.value = "";
  autoResize();
  sendMessage(text);
});

// Enter sends, Shift+Enter adds a new line.
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    form.requestSubmit();
  }
});

function autoResize() {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}
input.addEventListener("input", autoResize);

clearBtn.addEventListener("click", () => {
  history = [];
  messagesEl.querySelectorAll(".msg").forEach((el) => el.remove());
  emptyState.hidden = false;
  input.focus();
});

input.focus();
