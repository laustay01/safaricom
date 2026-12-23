// Lightweight WebAudio cues for trade outcomes — no audio assets needed.
let ctx: AudioContext | null = null;

const getCtx = () => {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const AC =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  return ctx;
};

const tone = (
  audio: AudioContext,
  freq: number,
  start: number,
  duration: number,
  gainPeak = 0.18,
) => {
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, audio.currentTime + start);
  gain.gain.setValueAtTime(0.0001, audio.currentTime + start);
  gain.gain.exponentialRampToValueAtTime(gainPeak, audio.currentTime + start + 0.02);
  gain.gain.exponentialRampToValueAtTime(
    0.0001,
    audio.currentTime + start + duration,
  );
  osc.connect(gain).connect(audio.destination);
  osc.start(audio.currentTime + start);
  osc.stop(audio.currentTime + start + duration + 0.02);
};

export const playWinSound = () => {
  const audio = getCtx();
  if (!audio) return;
  if (audio.state === "suspended") void audio.resume();
  // ascending happy arpeggio
  tone(audio, 523.25, 0, 0.16); // C5
  tone(audio, 659.25, 0.12, 0.16); // E5
  tone(audio, 783.99, 0.24, 0.22); // G5
};

export const playLossSound = () => {
  const audio = getCtx();
  if (!audio) return;
  if (audio.state === "suspended") void audio.resume();
  // descending sad pair
  tone(audio, 392.0, 0, 0.18, 0.16); // G4
  tone(audio, 261.63, 0.16, 0.3, 0.16); // C4
};

/** Resume the audio context after a user gesture (browser autoplay policy). */
export const primeAudio = () => {
  const audio = getCtx();
  if (audio && audio.state === "suspended") void audio.resume();
};

// ---- Aviator game cues ----

/** Rising whoosh as the plane takes off / a bet is placed. */
export const playTakeoff = () => {
  const audio = getCtx();
  if (!audio) return;
  if (audio.state === "suspended") void audio.resume();
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = "sawtooth";
  const t = audio.currentTime;
  osc.frequency.setValueAtTime(160, t);
  osc.frequency.exponentialRampToValueAtTime(520, t + 0.5);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.12, t + 0.08);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + 0.62);
};

/** Bright ascending chime when the player cashes out a win. */
export const playCashout = () => {
  const audio = getCtx();
  if (!audio) return;
  if (audio.state === "suspended") void audio.resume();
  tone(audio, 659.25, 0, 0.12, 0.2); // E5
  tone(audio, 880.0, 0.1, 0.12, 0.2); // A5
  tone(audio, 1174.66, 0.2, 0.2, 0.22); // D6
};

/** Explosive descending noise burst when the plane flies away (crash). */
export const playCrash = () => {
  const audio = getCtx();
  if (!audio) return;
  if (audio.state === "suspended") void audio.resume();
  const t = audio.currentTime;
  // Noise burst
  const bufferSize = Math.floor(audio.sampleRate * 0.5);
  const buffer = audio.createBuffer(1, bufferSize, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < bufferSize; i++) {
    data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
  }
  const noise = audio.createBufferSource();
  noise.buffer = buffer;
  const nGain = audio.createGain();
  nGain.gain.setValueAtTime(0.25, t);
  nGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
  noise.connect(nGain).connect(audio.destination);
  noise.start(t);
  noise.stop(t + 0.5);
  // Downward tone
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = "sawtooth";
  osc.frequency.setValueAtTime(400, t);
  osc.frequency.exponentialRampToValueAtTime(80, t + 0.5);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.16, t + 0.05);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + 0.52);
};

/** Soft repeating tick while the plane is in flight. */
export const playFlyTick = () => {
  const audio = getCtx();
  if (!audio) return;
  if (audio.state === "suspended") return;
  tone(audio, 880, 0, 0.03, 0.05);
};

// ---- Spoken announcements (Web Speech API) ----
let voicesPrimed = false;

const pickVoice = (synth: SpeechSynthesis): SpeechSynthesisVoice | null => {
  const voices = synth.getVoices();
  if (!voices.length) return null;
  return (
    voices.find((v) => /en[-_]US/i.test(v.lang) && /female|samantha|google/i.test(v.name)) ||
    voices.find((v) => /^en/i.test(v.lang)) ||
    voices[0]
  );
};

/** Speak a short phrase out loud. No-op if speech synthesis is unavailable. */
export const speak = (text: string) => {
  if (typeof window === "undefined") return;
  const synth = window.speechSynthesis;
  if (!synth) return;
  try {
    if (!voicesPrimed) {
      // Touch getVoices() to trigger async voice loading on first use.
      synth.getVoices();
      voicesPrimed = true;
    }
    const utter = new SpeechSynthesisUtterance(text);
    const voice = pickVoice(synth);
    if (voice) utter.voice = voice;
    utter.rate = 1;
    utter.pitch = 1;
    utter.volume = 1;
    synth.cancel(); // drop any queued/overlapping speech
    synth.speak(utter);
  } catch {
    /* ignore */
  }
};