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
    body: "T",
  },
  {
    url: "https://models.readyplayer.me/64bfa15f0e72c63d7c3934a6.glb?morphTargets=ARKit,Oculus+Visemes,mouthOpen,mouthSmile,eyesClosed,eyesLookUp,eyesLookDown&textureSizeLimit=1024&textureFormat=png",
    body: "T",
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
    cameraView: "full", // head-to-legs, full body visible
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

  function pickVoice(lang) {
    const voices = window.speechSynthesis.getVoices();
    if (lang && lang.startsWith("ur")) {
      // Real Urdu (ur-PK) voices are rare in browsers; Hindi (hi-IN) is the
      // closest widely-available fallback since it's phonetically close.
      return (
        voices.find((v) => /^ur/i.test(v.lang)) ||
        voices.find((v) => /^hi/i.test(v.lang)) ||
        voices.find((v) => /en-US|en-GB/.test(v.lang) && /Natural|Google|Neural/i.test(v.name))
      );
    }
    return voices.find((v) => /en-US|en-GB/.test(v.lang) && /Natural|Google|Neural/i.test(v.name));
  }

  function speak(text, { rate = 1.02, lang = "en-US" } = {}) {
    return new Promise((resolve) => {
      resumeAudio();
      window.speechSynthesis.cancel();
      clearInterval(mouthTimer);

      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = rate;
      utter.pitch = 1.0;
      utter.lang = lang;
      const preferred = pickVoice(lang);
      if (preferred) utter.voice = preferred;

      const finish = () => {
        clearInterval(mouthTimer);
        releaseViseme();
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

  function speak(text, { rate = 1.02, lang = "en-US" } = {}) {
    return new Promise((resolve) => {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = rate;
      utter.pitch = 1.0;
      utter.lang = lang;
      const voices = window.speechSynthesis.getVoices();
      const preferred =
        lang && lang.startsWith("ur")
          ? voices.find((v) => /^ur/i.test(v.lang)) || voices.find((v) => /^hi/i.test(v.lang))
          : voices.find((v) => /en-US|en-GB/.test(v.lang) && /Natural|Google|Neural/i.test(v.name));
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