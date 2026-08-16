import { createAvatar } from "/js/avatar.js";

(() => {
  const $ = (id) => document.getElementById(id);

  const stage = $("stage");
  const floatWidget = $("floatWidget");
  const stageWrap = floatWidget; // state dataset now lives on the floating widget
  const stateChip = $("stateChip");
  const stateChipIcon = $("stateChipIcon");
  const stateChipText = $("stateChipText");
  const historyBtn = $("historyBtn");
  const historyBadge = $("historyBadge");
  const historyPanel = $("historyPanel");
  const historyClose = $("historyClose");
  const historyClear = $("historyClear");
  const historyList = $("historyList");
  const historyEmpty = $("historyEmpty");
  const micBtn = $("micBtn");
  const langToggle = $("langToggle");
  const micHint = $("micHint");
  const modelPill = $("modelPill");
  const modelPillText = $("modelPillText");
  const footerModel = $("footerModel");
  const toast = $("toast");
  const toastText = $("toastText");

  const footerAvatarMode = $("footerAvatarMode");
  const sessionId = "sess_" + Math.random().toString(36).slice(2);
  let avatar = null;
  let avatarReady = createAvatar(stage).then((a) => {
    avatar = a;
    footerAvatarMode.textContent =
      a.mode === "real"
        ? "TalkingHead 3D avatar · Web Speech STT/TTS · Gemini reasoning"
        : "Procedural avatar (fallback) · Web Speech STT/TTS · Gemini reasoning";
    if (a.mode !== "real") {
      showToast("Couldn't load the realistic 3D face — showing the fallback avatar instead.");
    }
    return a;
  });

  // -------------------- helpers --------------------
  function setState(state, label) {
    stageWrap.dataset.state = state;
    const map = {
      idle: ["◎", "IDLE"],
      listening: ["◐", "LISTENING"],
      thinking: ["◑", "THINKING"],
      speaking: ["●", "SPEAKING"],
      error: ["◆", "ERROR"],
    };
    const [icon, text] = map[state] || map.idle;
    stateChipIcon.textContent = icon;
    stateChipText.textContent = label || text;

    micBtn.classList.remove("is-listening", "is-thinking", "is-speaking");
    if (state === "listening") micBtn.classList.add("is-listening");
    if (state === "thinking") micBtn.classList.add("is-thinking");
    if (state === "speaking") micBtn.classList.add("is-speaking");

    if (avatar) {
      avatar.setListening(state === "listening");
      avatar.setThinking(state === "thinking");
    }
  }

  // -------------------- chat history (persisted transcript log) --------------------
  const HISTORY_KEY = "hologram_chat_history_v1";
  let chatHistory = [];
  try {
    chatHistory = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
  } catch {
    chatHistory = [];
  }

  function saveHistory() {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(chatHistory.slice(-200)));
    } catch {}
  }

  function renderHistory() {
    historyList.querySelectorAll(".h-history-turn").forEach((el) => el.remove());
    if (!chatHistory.length) {
      historyEmpty.hidden = false;
    } else {
      historyEmpty.hidden = true;
      for (const turn of chatHistory) {
        const row = document.createElement("div");
        row.className = "h-history-turn";
        const bubble = document.createElement("div");
        bubble.className = `h-history-msg is-${turn.role}`;
        const who = document.createElement("span");
        who.className = "h-history-who";
        who.textContent = turn.role === "user" ? "You" : "Agent";
        const body = document.createElement("span");
        body.textContent = turn.text;
        bubble.append(who, body);
        row.appendChild(bubble);
        historyList.appendChild(row);
      }
    }
    historyList.scrollTop = historyList.scrollHeight;
    if (chatHistory.length) {
      historyBadge.hidden = false;
      historyBadge.textContent = chatHistory.length > 99 ? "99+" : String(chatHistory.length);
    } else {
      historyBadge.hidden = true;
    }
  }

  function logTurn(role, text) {
    if (!text) return;
    chatHistory.push({ role, text, ts: Date.now() });
    saveHistory();
    renderHistory();
  }

  function toggleHistory(force) {
    const open = typeof force === "boolean" ? force : !historyPanel.classList.contains("is-open");
    historyPanel.classList.toggle("is-open", open);
    historyBtn.classList.toggle("is-active", open);
  }

  historyBtn.addEventListener("click", (e) => {
    e.stopPropagation(); // don't trigger the drag handle
    toggleHistory();
  });
  historyClose.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleHistory(false);
  });
  historyClear.addEventListener("click", (e) => {
    e.stopPropagation();
    chatHistory = [];
    saveHistory();
    renderHistory();
  });
  document.addEventListener("click", (e) => {
    if (!historyPanel.classList.contains("is-open")) return;
    if (historyPanel.contains(e.target) || historyBtn.contains(e.target)) return;
    toggleHistory(false);
  });

  renderHistory();

  // -------------------- language (EN / اردو) --------------------
  // Roman Urdu (Urdu written in Latin letters) isn't a real recognized
  // speech-recognition locale — browsers only understand actual Urdu
  // (ur-PK) or Hindi (hi-IN) audio, or English (en-US) audio. This toggle
  // switches what the mic listens for and what accent the reply is read
  // back in; Gemini itself already understands/replies in Roman Urdu text
  // regardless of this setting since that's just normal language handling
  // for an LLM, not a speech-engine concern.
  const LANG_KEY = "hologram_lang_v1";
  let sttLang = localStorage.getItem(LANG_KEY) || "en-US";

  function applyLangUI() {
    langToggle.textContent = sttLang === "en-US" ? "EN" : "اردو";
    langToggle.classList.toggle("is-active", sttLang !== "en-US");
    langToggle.title = sttLang === "en-US" ? "Switch to Urdu (ur-PK)" : "Switch to English (en-US)";
    if (recognition) recognition.lang = sttLang;
  }

  langToggle.addEventListener("click", (e) => {
    e.stopPropagation();
    sttLang = sttLang === "en-US" ? "ur-PK" : "en-US";
    localStorage.setItem(LANG_KEY, sttLang);
    applyLangUI();
    showToast(
      sttLang === "en-US"
        ? "Listening in English."
        : "Listening in Urdu — accuracy depends on your browser's Urdu speech support (Chrome/Edge on desktop work best)."
    );
  });

  function showToast(msg, ms = 4200) {
    toastText.textContent = msg;
    toast.classList.add("is-open");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toast.classList.remove("is-open"), ms);
  }

  // -------------------- server status --------------------
  async function checkStatus() {
    try {
      const res = await fetch("/api/status");
      const data = await res.json();
      if (data.ready) {
        modelPill.classList.add("is-ready");
        modelPillText.textContent = data.model;
        footerModel.textContent = `model: ${data.model}`;
        micBtn.disabled = false;
      } else {
        modelPill.classList.add("is-error");
        modelPillText.textContent = "no model available";
      }
    } catch {
      modelPill.classList.add("is-error");
      modelPillText.textContent = "server unreachable";
    }
  }
  checkStatus();

  // -------------------- speech recognition (STT) --------------------
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;
  let isListening = false;

  if (!SpeechRecognition) {
    micBtn.disabled = true;
    showToast("Your browser doesn't support the Web Speech API. Try Chrome or Edge.");
  } else {
    recognition = new SpeechRecognition();
    recognition.lang = sttLang;
    recognition.interimResults = true;
    recognition.continuous = false;

    recognition.onstart = () => {
      isListening = true;
      setState("listening");
    };

    recognition.onresult = (event) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i++) transcript += event.results[i][0].transcript;
      if (event.results[event.results.length - 1].isFinal) {
        handleUserMessage(transcript.trim());
      }
    };

    recognition.onerror = (event) => {
      isListening = false;
      setState("idle");
      if (event.error === "no-speech") {
        showToast("Didn't catch that — tap the mic and try again.");
      } else if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        showToast("Microphone access was denied. Check your browser's site permissions.");
      } else {
        showToast(`Speech recognition error: ${event.error}`);
      }
    };

    recognition.onend = () => {
      isListening = false;
      if (stageWrap.dataset.state === "listening") setState("idle");
    };
  }

  applyLangUI();

  micBtn.addEventListener("click", () => {
    if (!recognition) return;
    if (isListening) {
      recognition.stop();
      return;
    }
    // stop any ongoing TTS before capturing new input
    if (avatar) {
      avatar.resumeAudio(); // unlock AudioContext on this real user gesture
      avatar.stopSpeaking();
    } else {
      window.speechSynthesis.cancel();
    }
    try {
      recognition.start();
    } catch {
      // recognition can throw if start() is called twice in a row too fast; ignore
    }
  });

  // -------------------- chat + TTS --------------------
  async function handleUserMessage(message) {
    if (!message) {
      setState("idle");
      return;
    }
    setState("thinking");
    logTurn("user", message);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, message }),
      });
      const data = await res.json();

      if (!res.ok) {
        setState("error");
        showToast(`Chat failed: ${data.error || "unknown error"}`);
        setTimeout(() => setState("idle"), 1800);
        return;
      }

      await speak(data.reply);
    } catch (err) {
      setState("error");
      showToast(`Request failed: ${err.message}`);
      setTimeout(() => setState("idle"), 1800);
    }
  }

  async function speak(text) {
    setState("speaking");
    logTurn("agent", text);

    if (!avatar) await avatarReady;
    await avatar.speak(text, { lang: sttLang });

    setState("idle");
  }

  // Some browsers load voices asynchronously; warm the list.
  window.speechSynthesis.onvoiceschanged = () => window.speechSynthesis.getVoices();

  // -------------------- draggable + resizable floating widget --------------------
  const dragHandle = $("dragHandle");
  const resizeHandle = $("resizeHandle");

  function clampToViewport() {
    const rect = floatWidget.getBoundingClientRect();
    const maxLeft = window.innerWidth - rect.width - 4;
    const maxTop = window.innerHeight - rect.height - 4;
    const left = Math.min(Math.max(parseFloat(floatWidget.style.left) || rect.left, 4), Math.max(maxLeft, 4));
    const top = Math.min(Math.max(parseFloat(floatWidget.style.top) || rect.top, 4), Math.max(maxTop, 4));
    floatWidget.style.left = `${left}px`;
    floatWidget.style.top = `${top}px`;
  }

  function pinToLeftTop() {
    // Convert the initial right/bottom-anchored position to left/top so
    // dragging can move it freely to any edge of the screen.
    const rect = floatWidget.getBoundingClientRect();
    floatWidget.style.left = `${rect.left}px`;
    floatWidget.style.top = `${rect.top}px`;
    floatWidget.style.right = "auto";
    floatWidget.style.bottom = "auto";
  }

  let dragOffsetX = 0;
  let dragOffsetY = 0;

  dragHandle.addEventListener("pointerdown", (e) => {
    // Ignore drags started on the history button/state chip so they stay clickable.
    if (e.target.closest("#historyBtn")) return;
    pinToLeftTop();
    const rect = floatWidget.getBoundingClientRect();
    dragOffsetX = e.clientX - rect.left;
    dragOffsetY = e.clientY - rect.top;
    dragHandle.setPointerCapture(e.pointerId);

    function onMove(ev) {
      floatWidget.style.left = `${ev.clientX - dragOffsetX}px`;
      floatWidget.style.top = `${ev.clientY - dragOffsetY}px`;
      clampToViewport();
    }
    function onUp(ev) {
      dragHandle.releasePointerCapture(ev.pointerId);
      dragHandle.removeEventListener("pointermove", onMove);
      dragHandle.removeEventListener("pointerup", onUp);
    }
    dragHandle.addEventListener("pointermove", onMove);
    dragHandle.addEventListener("pointerup", onUp);
  });

  window.addEventListener("resize", () => {
    if (floatWidget.style.left) clampToViewport();
  });

  // Resize handle: drag the bottom-right corner to grow/shrink the widget.
  // The stage-wrap's aspect-ratio keeps it head-to-legs proportioned at any size.
  const MIN_WIDTH = 160;
  const MAX_WIDTH = 520;
  resizeHandle.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    pinToLeftTop();
    const startX = e.clientX;
    const startWidth = floatWidget.getBoundingClientRect().width;
    resizeHandle.setPointerCapture(e.pointerId);

    function onMove(ev) {
      const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + (ev.clientX - startX)));
      floatWidget.style.width = `${next}px`;
    }
    function onUp(ev) {
      resizeHandle.releasePointerCapture(ev.pointerId);
      resizeHandle.removeEventListener("pointermove", onMove);
      resizeHandle.removeEventListener("pointerup", onUp);
    }
    resizeHandle.addEventListener("pointermove", onMove);
    resizeHandle.addEventListener("pointerup", onUp);
  });
})();