import { createAvatar as createProceduralAvatar } from "/js/avatar-procedural.js";

/**
 * Real humanoid avatar candidates, tried in order. These are GLB files
 * with Mixamo-compatible rigs + ARKit/Oculus viseme blend shapes, which
 * is what the TalkingHead library needs to animate a face and lip-sync.
 *
 *  1. brunette.glb — ships inside the TalkingHead GitHub repo itself,
 *     served via jsDelivr's GitHub CDN. Doesn't depend on Ready Player Me
 *     being alive, so this is the reliable primary choice.
 *  2. A models.readyplayer.me URL used in TalkingHead's own docs. Ready
 *     Player Me's *editor/creator* product was shut down after the
 *     Netflix acquisition (Jan 2026), but CDN-hosted GLBs that already
 *     exist sometimes keep resolving. Kept as a second attempt only.
 */
const AVATAR_CANDIDATES = [
  {
    url: "https://cdn.jsdelivr.net/gh/met4citizen/TalkingHead@main/avatars/brunette.glb",
    body: "F",
  },
  {
    url: "https://models.readyplayer.me/64bfa15f0e72c63d7c3934a6.glb?morphTargets=ARKit,Oculus+Visemes,mouthOpen,mouthSmile,eyesClosed,eyesLookUp,eyesLookDown&textureSizeLimit=1024&textureFormat=png",
    body: "F",
  },
];

/**
 * Builds the real, rigged avatar. Returns an object with the same
 * setListening/setThinking API as the procedural avatar, plus a real
 * speak(text) that drives actual facial lip-sync (not a scaling box).
 */
async function createRealAvatar(container) {
  const { TalkingHead } = await import("talkinghead");

  const head = new TalkingHead(container, {
    ttsEndpoint: null, // we never call built-in TTS — we drive it ourselves
    lipsyncModules: ["en"],
    lipsyncLang: "en",
    cameraView: "mid", // waist-up — face is legible enough to actually see lip-sync
    cameraRotateEnable: true, // drag inside the canvas to orbit in 3D
    cameraPanEnable: false,
    cameraZoomEnable: true,
    avatarMood: "neutral",
    modelFPS: 30,
  });

  let lastError = null;
  let loaded = false;
  for (const candidate of AVATAR_CANDIDATES) {
    try {
      await head.showAvatar({
        url: candidate.url,
        body: candidate.body,
        lipsyncLang: "en",
      });
      loaded = true;
      break;
    } catch (err) {
      lastError = err;
      console.warn("[hologram] avatar failed to load:", candidate.url, err);
    }
  }

  if (!loaded) {
    throw lastError || new Error("No avatar GLB could be loaded");
  }

  /**
   * "Avatar only, no background" — TalkingHead builds its own Three.js
   * scene/renderer internally and doesn't expose a documented "transparent"
   * option, so we reach into the internals it's known to expose
   * (head.renderer / head.scene) and force a transparent clear color +
   * null scene background. Wrapped in try/catch and done defensively since
   * these are undocumented internals that could change between versions —
   * if they're not there, the CSS on .h-stage-wrap/.h-stage already keeps
   * the DOM chrome around the canvas transparent regardless.
   */
  function makeBackgroundTransparent() {
    try {
      if (head.renderer && typeof head.renderer.setClearColor === "function") {
        head.renderer.setClearColor(0x000000, 0);
      }
      if (head.renderer && head.renderer.domElement) {
        head.renderer.domElement.style.background = "transparent";
      }
      if (head.scene) {
        head.scene.background = null;
        head.scene.environment = head.scene.environment || null;
      }
    } catch (err) {
      console.warn("[hologram] couldn't force a transparent background:", err);
    }
  }
  makeBackgroundTransparent();

  function setListening() {}
  function setThinking() {}
  function setMouthOpen() {
    // no-op: lip-sync below drives visemes directly, not a single scalar
  }

  /**
   * Browsers create AudioContexts in a "suspended" state until a real user
   * gesture resumes them. TalkingHead builds its AudioContext the moment
   * the class is constructed (on page load, no gesture yet), so without an
   * explicit resume its internal speech clock never advances and visemes
   * never fire even though speakAudio() was called correctly. This is the
   * actual root cause of "not lip-syncing" — not the viseme data itself.
   */
  function resumeAudio() {
    try {
      if (head.audioCtx && head.audioCtx.state === "suspended") {
        head.audioCtx.resume();
      }
    } catch {}
  }
  resumeAudio();

  /**
   * ---- Lip-sync, take two ----
   * The previous approach fed TalkingHead's speakAudio() a *silent* PCM
   * buffer plus an estimated word timeline, hoping its internal English
   * lip-sync engine (LipsyncEn) would derive visemes from that and play
   * them on its own audio clock — running in parallel to, and completely
   * disconnected from, the actual audible voice coming out of
   * window.speechSynthesis. Two independent clocks with no shared anchor
   * is exactly why the mouth never moved: if that internal clock didn't
   * advance (suspended/newly-created AudioContext, a queued-but-not-yet-
   * started source, etc.) nothing failed loudly — the mouth just stayed
   * shut while the voice played fine. This is also the exact failure
   * TalkingHead's own author has confirmed: Web Speech API doesn't expose
   * real audio or per-word timestamps, so trying to synchronize against it
   * indirectly "doesn't give good results" (see met4citizen/TalkingHead
   * README, "Web Speech API" section, and issue #18 where speakText()
   * silently no-ops the same way for the same reason).
   *
   * The fix: stop trying to synchronize two clocks. Drive the avatar's
   * viseme blend shapes *directly* with head.setFixedValue(name, value) —
   * a documented, always-available primitive that overrides the model's
   * animation state immediately, no internal audio pipeline involved —
   * and trigger it from the SpeechSynthesisUtterance's own real lifecycle
   * events (onstart / onboundary / onend). Those events fire from the
   * actual browser TTS engine that's actually making sound, so the mouth
   * now moves in step with real speech progress instead of a guess.
   */
  const VISEME_CYCLE = [
    "viseme_aa", "viseme_E", "viseme_I", "viseme_O", "viseme_U",
    "viseme_PP", "viseme_FF", "viseme_TH", "viseme_DD", "viseme_kk",
    "viseme_CH", "viseme_SS", "viseme_nn", "viseme_RR",
  ];
  const canDriveVisemes = typeof head.setFixedValue === "function";
  let currentViseme = null;
  let mouthTimer = null;

  function applyViseme(name, value) {
    if (!canDriveVisemes) return;
    try {
      if (currentViseme && currentViseme !== name) head.setFixedValue(currentViseme, null);
      head.setFixedValue(name, value);
      currentViseme = name;
    } catch {
      /* if a given viseme name doesn't exist on this rig, just skip it */
    }
  }

  function releaseViseme() {
    if (!canDriveVisemes || !currentViseme) return;
    try {
      head.setFixedValue(currentViseme, null);
    } catch {}
    currentViseme = null;
  }

  function pulseMouth() {
    const name = VISEME_CYCLE[Math.floor(Math.random() * VISEME_CYCLE.length)];
    applyViseme(name, 0.55 + Math.random() * 0.4);
  }

  /**
   * The STT-language toggle (EN/Urdu) only controls what the *mic* listens
   * for — the reply text itself can be Urdu script regardless (Gemini
   * replies in whatever script fits the conversation). If we blindly speak
   * with lang="en-US" against Urdu-script text, most TTS engines just
   * produce no audio at all rather than mispronouncing it, which is why
   * "API replies but the avatar doesn't talk" was happening. Fix: detect
   * the actual script of the text being spoken and pick voice/lang from
   * that, with a fallback chain that always lands on *some* voice so we
   * never end up in total silence.
   */
  const URDU_ARABIC_SCRIPT_RE = /[\u0600-\u06FF]/;

  function resolveSpeechLang(text, requestedLang) {
    if (URDU_ARABIC_SCRIPT_RE.test(text)) return "ur-PK";
    return requestedLang || "en-US";
  }

  function pickVoice(lang) {
    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return null;
    if (lang && lang.startsWith("ur")) {
      // Real ur-PK voices are rare in browsers; Hindi (hi-IN) and Arabic
      // are the closest widely-available fallbacks phonetically.
      return (
        voices.find((v) => /^ur/i.test(v.lang)) ||
        voices.find((v) => /^hi/i.test(v.lang)) ||
        voices.find((v) => /^ar/i.test(v.lang)) ||
        voices.find((v) => v.default) ||
        voices[0]
      );
    }
    return (
      voices.find((v) => /en-US|en-GB/.test(v.lang) && /Natural|Google|Neural/i.test(v.name)) ||
      voices.find((v) => /^en/i.test(v.lang)) ||
      voices.find((v) => v.default) ||
      voices[0]
    );
  }

  /**
   * ---- Hand gestures + mood ----
   * TalkingHead ships named hand gestures (handup, index, ok, thumbup,
   * thumbdown, side, shrug) via head.playGesture(name, seconds, mirror,
   * transitionMs), and an overall mood (neutral/happy/angry/sad/fear/
   * disgust/love/sleep) via head.setMood(name) that shapes idle/talking
   * animation intensity and expression. Both are driven here from a light
   * heuristic read of the reply text, then reset to neutral once done.
   */
  const canGesture = typeof head.playGesture === "function";
  const canMood = typeof head.setMood === "function";
  const GESTURES = ["handup", "index", "ok", "thumbup", "side", "shrug"];

  function detectMood(text) {
    if (/[!]|great|awesome|zabardast|khushi|amazing|love it|excited|😄|😊|😁/i.test(text)) return "happy";
    if (/sorry|unfortunately|sad|afsos|dukh|😢|😞/i.test(text)) return "sad";
    if (/\?/.test(text)) return "neutral";
    return "neutral";
  }

  function pickGesture(text) {
    if (/\?/.test(text)) return "shrug";
    if (/[!]/.test(text) || /great|awesome|yes|zaroor|zabardast/i.test(text)) return "thumbup";
    if (/\b(one|first|point|ye|yeh|this)\b/i.test(text)) return "index";
    return GESTURES[Math.floor(Math.random() * GESTURES.length)];
  }

  if (!canGesture) {
    console.warn("[hologram] this TalkingHead build has no playGesture() — gestures disabled");
  }

  function animateForSpeech(text, approxDurationSec) {
    try {
      if (canMood) head.setMood(detectMood(text));
    } catch (err) {
      console.warn("[hologram] setMood failed:", err);
    }
    try {
      if (canGesture) {
        const gesture = pickGesture(text);
        const dur = Math.min(4.5, Math.max(1.6, approxDurationSec * 0.6));
        // name, dur(seconds), mirror(right hand), transition ms — per TalkingHead API
        head.playGesture(gesture, dur, Math.random() < 0.5, 300);
      }
    } catch (err) {
      console.warn("[hologram] playGesture failed:", err);
    }
  }

  function resetAnimationState() {
    try {
      if (canMood) head.setMood("neutral");
    } catch (err) {
      console.warn("[hologram] setMood(neutral) failed:", err);
    }
    try {
      if (canGesture && typeof head.stopGesture === "function") head.stopGesture(400);
    } catch (err) {
      console.warn("[hologram] stopGesture failed:", err);
    }
  }

  function speak(text, { rate = 1.02, lang = "en-US" } = {}) {
    return new Promise((resolve) => {
      resumeAudio();
      window.speechSynthesis.cancel();
      clearInterval(mouthTimer);

      const effectiveLang = resolveSpeechLang(text, lang);
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = rate;
      utter.pitch = 1.0;
      utter.lang = effectiveLang;
      const preferred = pickVoice(effectiveLang);
      if (preferred) utter.voice = preferred;

      const words = text.split(/\s+/).filter(Boolean).length;
      animateForSpeech(text, Math.max(1.2, words / 2.6));

      const finish = () => {
        clearInterval(mouthTimer);
        releaseViseme();
        resetAnimationState();
        resolve();
      };

      // onstart / onboundary are real events from the engine that's
      // actually producing sound — this is the sync anchor that was
      // missing before. A steady interval fills the gaps between word
      // boundaries (browsers don't fire one per syllable) so the mouth
      // keeps moving smoothly rather than freezing mid-word.
      utter.onstart = () => {
        pulseMouth();
        mouthTimer = setInterval(pulseMouth, 110);
      };
      utter.onboundary = (event) => {
        if (event.name === "word" || event.name === undefined) pulseMouth();
      };
      utter.onend = finish;
      utter.onerror = finish;

      window.speechSynthesis.speak(utter);
    });
  }

  function stopSpeaking() {
    window.speechSynthesis.cancel();
    clearInterval(mouthTimer);
    releaseViseme();
    resetAnimationState();
    try {
      head.stopSpeaking();
    } catch {}
  }

  return { mode: "real", setMouthOpen, setListening, setThinking, speak, stopSpeaking, resumeAudio };
}

/**
 * Wraps the procedural (wireframe blob) avatar behind the same speak()
 * interface as the real avatar, so app.js never has to know which one
 * is active.
 */
function wrapProceduralAvatar(container) {
  const avatar = createProceduralAvatar(container);

  const URDU_ARABIC_SCRIPT_RE = /[\u0600-\u06FF]/;

  function speak(text, { rate = 1.02, lang = "en-US" } = {}) {
    return new Promise((resolve) => {
      window.speechSynthesis.cancel();
      const effectiveLang = URDU_ARABIC_SCRIPT_RE.test(text) ? "ur-PK" : lang || "en-US";
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = rate;
      utter.pitch = 1.0;
      utter.lang = effectiveLang;
      const voices = window.speechSynthesis.getVoices();
      const preferred =
        effectiveLang.startsWith("ur")
          ? voices.find((v) => /^ur/i.test(v.lang)) ||
            voices.find((v) => /^hi/i.test(v.lang)) ||
            voices.find((v) => /^ar/i.test(v.lang)) ||
            voices.find((v) => v.default) ||
            voices[0]
          : voices.find((v) => /en-US|en-GB/.test(v.lang) && /Natural|Google|Neural/i.test(v.name)) ||
            voices.find((v) => /^en/i.test(v.lang)) ||
            voices.find((v) => v.default) ||
            voices[0];
      if (preferred) utter.voice = preferred;

      utter.onboundary = (event) => {
        if (event.name === "word" || event.name === undefined) {
          avatar.setMouthOpen(0.55 + Math.random() * 0.45);
          setTimeout(() => avatar.setMouthOpen(0.1), 90);
        }
      };
      utter.onend = () => {
        avatar.setMouthOpen(0);
        resolve();
      };
      utter.onerror = () => {
        avatar.setMouthOpen(0);
        resolve();
      };
      window.speechSynthesis.speak(utter);
    });
  }

  function stopSpeaking() {
    window.speechSynthesis.cancel();
    avatar.setMouthOpen(0);
  }

  return { mode: "procedural", ...avatar, speak, stopSpeaking, resumeAudio() {} };
}

/**
 * Public entry point. Tries the real rigged-face avatar first; if the
 * TalkingHead library or every GLB candidate fails to load (offline,
 * blocked CDN, dead asset host, etc.), falls back to the procedural
 * wireframe avatar so the app still works end to end.
 */
export async function createAvatar(container) {
  try {
    return await createRealAvatar(container);
  } catch (err) {
    console.warn("[hologram] falling back to procedural avatar:", err);
    return wrapProceduralAvatar(container);
  }
}