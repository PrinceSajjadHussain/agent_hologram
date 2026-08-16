import { createAvatar } from "/js/avatar.js";

(() => {
  const $ = (id) => document.getElementById(id);

  const stage = $("stage");
  const floatWidget = $("floatWidget");
  const stageWrap = floatWidget; // state dataset now lives on the floating widget
  const stateChip = $("stateChip");
  const stateChipIcon = $("stateChipIcon");
  const stateChipText = $("stateChipText");
  const caption = $("caption");
  const captionLabel = $("captionLabel");
  const captionText = $("captionText");
  const micBtn = $("micBtn");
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

  function setCaption(label, text) {
    captionLabel.textContent = label;
    captionText.textContent = text;
  }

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
    setCaption("UNSUPPORTED", "Your browser doesn't support the Web Speech API. Try Chrome or Edge.");
  } else {
    recognition = new SpeechRecognition();
    recognition.lang = "en-US";
    recognition.interimResults = true;
    recognition.continuous = false;

    recognition.onstart = () => {
      isListening = true;
      setState("listening");
      setCaption("LISTENING", "…");
    };

    recognition.onresult = (event) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i++) transcript += event.results[i][0].transcript;
      setCaption("LISTENING", transcript);
      if (event.results[event.results.length - 1].isFinal) {
        handleUserMessage(transcript.trim());
      }
    };

    recognition.onerror = (event) => {
      isListening = false;
      setState("idle");
      if (event.error === "no-speech") {
        setCaption("SAY HELLO", "Didn't catch that — tap the mic and try again.");
      } else if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        showToast("Microphone access was denied. Check your browser's site permissions.");
        setCaption("MIC BLOCKED", "Microphone access is blocked for this page.");
      } else {
        showToast(`Speech recognition error: ${event.error}`);
      }
    };

    recognition.onend = () => {
      isListening = false;
      if (stageWrap.dataset.state === "listening") setState("idle");
    };
  }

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
    setCaption("YOU SAID", message);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, message }),
      });
      const data = await res.json();

      if (!res.ok) {
        setState("error");
        setCaption("ERROR", data.error || "Something went wrong.");
        showToast(`Chat failed: ${data.error || "unknown error"}`);
        setTimeout(() => setState("idle"), 1800);
        return;
      }

      await speak(data.reply);
    } catch (err) {
      setState("error");
      setCaption("ERROR", err.message);
      showToast(`Request failed: ${err.message}`);
      setTimeout(() => setState("idle"), 1800);
    }
  }

  async function speak(text) {
    setState("speaking");
    setCaption("REPLYING", text);

    if (!avatar) await avatarReady;
    await avatar.speak(text);

    setState("idle");
    setCaption("SAY HELLO", "Tap the mic and start talking.");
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
    // Ignore drags started on the state chip so it stays purely informational.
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