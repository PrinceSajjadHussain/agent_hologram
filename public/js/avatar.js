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

  function setListening() {}
  function setThinking() {}
  function setMouthOpen() {
    // no-op: real lip-sync is driven internally by speak(), not per-frame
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
   * Speaks text with real viseme lip-sync. We use the free browser
   * SpeechSynthesis engine for the actual audible voice (no paid TTS key
   * needed), and hand TalkingHead a silent audio buffer of matching
   * duration plus estimated word timings so its English lip-sync module
   * (LipsyncEn) can compute and play real mouth-shape visemes in time
   * with the words. Timing is estimated (Web Speech doesn't expose
   * per-word audio timestamps before playback), so sync is close but not
   * frame-perfect — that's an inherent limit of the free TTS path, not a
   * bug.
   */
  function speak(text, { rate = 1.02 } = {}) {
    return new Promise((resolve) => {
      resumeAudio(); // must happen before speakAudio or visemes silently never play
      window.speechSynthesis.cancel();

      const words = text.split(/\s+/).filter(Boolean);
      const msPerWord = 60000 / (170 * rate); // ~170wpm baseline
      const durationMs = Math.max(300, words.length * msPerWord);

      const wtimes = words.map((_, i) => Math.round(i * msPerWord));
      const wdurations = words.map(() => Math.round(msPerWord * 0.9));

      // Silent PCM16 buffer just long enough to time the viseme playback.
      const sampleRate = 22050;
      const numSamples = Math.round((durationMs / 1000) * sampleRate);
      const silentPCM = new Int16Array(numSamples); // all zeros == silence

      try {
        // lipsyncType: "words" is the key option — without it TalkingHead
        // just plays the (silent) audio and never converts words -> visemes,
        // so the mouth stays shut. This is what was missing before.
        head.speakAudio(
          { audio: silentPCM, words, wtimes, wdurations },
          { lipsyncLang: "en", lipsyncType: "words" }
        );
      } catch (err) {
        console.warn("[hologram] viseme playback failed, mouth will stay still:", err);
      }

      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = rate;
      utter.pitch = 1.0;
      const voices = window.speechSynthesis.getVoices();
      const preferred = voices.find(
        (v) => /en-US|en-GB/.test(v.lang) && /Natural|Google|Neural/i.test(v.name)
      );
      if (preferred) utter.voice = preferred;

      utter.onend = () => resolve();
      utter.onerror = () => resolve();
      window.speechSynthesis.speak(utter);
    });
  }

  function stopSpeaking() {
    window.speechSynthesis.cancel();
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

  function speak(text, { rate = 1.02 } = {}) {
    return new Promise((resolve) => {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = rate;
      utter.pitch = 1.0;
      const voices = window.speechSynthesis.getVoices();
      const preferred = voices.find(
        (v) => /en-US|en-GB/.test(v.lang) && /Natural|Google|Neural/i.test(v.name)
      );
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