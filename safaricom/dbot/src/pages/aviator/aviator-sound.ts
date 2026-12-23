/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Aviator sound effects and background music.
 *
 * Everything is synthesised with the Web Audio API, so nothing has to be shipped.
 * To use your own (licensed) recordings instead, put them in `public/aviator/sounds/`
 * with these names and they are picked up automatically:
 *   bet.mp3, takeoff.mp3, engine.mp3 (looped; pitch follows the multiplier), cashout.mp3, crash.mp3,
 *   tick.mp3 (countdown before take-off), milestone.mp3 (passing 2x, 5x, 10x…), music.mp3 (looped)
 *
 * Browsers only allow audio after the user interacts with the page, so nothing plays until
 * `unlock()` has been called from a click/tap.
 */

type SoundName = 'bet' | 'takeoff' | 'engine' | 'cashout' | 'crash' | 'tick' | 'milestone' | 'music';

const SOUND_FILES: SoundName[] = ['bet', 'takeoff', 'engine', 'cashout', 'crash', 'tick', 'milestone', 'music'];
const SOUND_PATH = '/aviator/sounds/';
const MUTE_KEY = 'aviator_muted';
const MUSIC_KEY = 'aviator_music';
const MASTER_VOLUME = 0.7;
const ENGINE_VOLUME = 0.16;
const MUSIC_VOLUME = 0.35;
const MUSIC_BPM = 100;
// Am - F - C - G as MIDI notes, one bar each
const MUSIC_CHORDS = [
    [57, 60, 64],
    [53, 57, 60],
    [48, 52, 55],
    [55, 59, 62],
];
const ARP_PATTERN = [0, 1, 2, 1];

const midiHz = (note: number) => 440 * Math.pow(2, (note - 69) / 12);

type Engine = { stop: () => void; setMultiplier: (m: number) => void };
type Loop = { stop: () => void };

class AviatorSound {
    private ctx: AudioContext | null = null;
    private master: GainNode | null = null;
    private buffers = new Map<SoundName, AudioBuffer>();
    private filesRequested = false;
    private engine: Engine | null = null;
    private music: Loop | null = null;
    muted = false;
    musicOn = true;

    constructor() {
        try {
            this.muted = localStorage.getItem(MUTE_KEY) === '1';
            this.musicOn = localStorage.getItem(MUSIC_KEY) !== '0';
        } catch {
            // storage unavailable; default to sound and music on
        }
    }

    get isUnlocked() {
        return !!this.ctx && this.ctx.state === 'running';
    }

    /** Call from a click/tap. Resolves true once the browser is actually playing audio. */
    async unlock(): Promise<boolean> {
        if (!this.ctx) {
            const Ctx = window.AudioContext || (window as any).webkitAudioContext;
            if (!Ctx) return false;
            this.ctx = new Ctx();
            this.master = this.ctx.createGain();
            this.master.gain.value = this.muted ? 0 : MASTER_VOLUME;
            this.master.connect(this.ctx.destination);
            this.loadFiles();
        }
        if (this.ctx.state !== 'running') {
            try {
                await this.ctx.resume();
            } catch {
                return false;
            }
        }
        return this.ctx.state === 'running';
    }

    setMuted(muted: boolean) {
        this.muted = muted;
        try {
            localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
        } catch {
            // ignore
        }
        if (this.master && this.ctx) {
            this.master.gain.setTargetAtTime(muted ? 0 : MASTER_VOLUME, this.ctx.currentTime, 0.05);
        }
    }

    setMusicOn(on: boolean) {
        this.musicOn = on;
        try {
            localStorage.setItem(MUSIC_KEY, on ? '1' : '0');
        } catch {
            // ignore
        }
        if (!on) this.stopMusic();
    }

    private ready() {
        return !!this.ctx && !!this.master && this.ctx.state === 'running';
    }

    private loadFiles() {
        if (this.filesRequested || !this.ctx) return;
        this.filesRequested = true;
        const ctx = this.ctx;
        SOUND_FILES.forEach(name => {
            fetch(`${SOUND_PATH}${name}.mp3`)
                .then(res => {
                    const type = res.headers.get('content-type') || '';
                    // The dev server answers missing files with index.html; only accept real audio
                    if (!res.ok || !type.startsWith('audio/')) throw new Error('missing');
                    return res.arrayBuffer();
                })
                .then(data => ctx.decodeAudioData(data))
                .then(buffer => this.buffers.set(name, buffer))
                .catch(() => undefined);
        });
    }

    private playBuffer(name: SoundName, volume = 1) {
        const buffer = this.buffers.get(name);
        if (!buffer || !this.ready()) return false;
        const src = this.ctx!.createBufferSource();
        const gain = this.ctx!.createGain();
        gain.gain.value = volume;
        src.buffer = buffer;
        src.connect(gain).connect(this.master!);
        src.start();
        return true;
    }

    private noise(seconds: number) {
        const ctx = this.ctx!;
        const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        return src;
    }

    private tone(
        freq: number,
        start: number,
        length: number,
        type: OscillatorType,
        volume: number,
        endFreq?: number,
        dest: AudioNode = this.master!
    ) {
        const ctx = this.ctx!;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, start);
        if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, start + length);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(volume, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
        osc.connect(gain).connect(dest);
        osc.start(start);
        osc.stop(start + length + 0.05);
    }

    // Two slightly detuned saws through a low-pass that swell in and fade over the bar
    private pad(freq: number, start: number, length: number, dest: AudioNode) {
        const ctx = this.ctx!;
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        filter.type = 'lowpass';
        filter.frequency.value = 900;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.05, start + 0.5);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + length + 0.3);
        filter.connect(gain).connect(dest);
        [-7, 7].forEach(detune => {
            const osc = ctx.createOscillator();
            osc.type = 'sawtooth';
            osc.frequency.value = freq;
            osc.detune.value = detune;
            osc.connect(filter);
            osc.start(start);
            osc.stop(start + length + 0.35);
        });
    }

    private whoosh(from: number, to: number, seconds: number, volume: number) {
        const ctx = this.ctx!;
        const t = ctx.currentTime;
        const src = this.noise(seconds);
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        filter.type = 'bandpass';
        filter.Q.value = 1.4;
        filter.frequency.setValueAtTime(from, t);
        filter.frequency.exponentialRampToValueAtTime(to, t + seconds * 0.9);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(volume, t + seconds * 0.25);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
        src.connect(filter).connect(gain).connect(this.master!);
        src.start(t);
        src.stop(t + seconds + 0.05);
    }

    bet() {
        if (!this.ready() || this.playBuffer('bet')) return;
        const t = this.ctx!.currentTime;
        this.tone(660, t, 0.08, 'triangle', 0.25);
        this.tone(990, t + 0.06, 0.12, 'triangle', 0.2);
    }

    /** One beep per second before take-off. */
    countdown() {
        if (!this.ready() || this.playBuffer('tick')) return;
        this.tone(880, this.ctx!.currentTime, 0.12, 'sine', 0.2);
    }

    takeoff() {
        if (!this.ready() || this.playBuffer('takeoff')) return;
        // Air rushing past plus the engine revving up
        this.whoosh(250, 2200, 1.3, 0.35);
        this.tone(70, this.ctx!.currentTime, 1.1, 'sawtooth', 0.1, 160);
    }

    startEngine() {
        if (!this.ready() || this.engine) return;
        const ctx = this.ctx!;
        const t = ctx.currentTime;
        const out = ctx.createGain();
        out.gain.setValueAtTime(0.0001, t);
        out.gain.exponentialRampToValueAtTime(ENGINE_VOLUME, t + 0.8);
        out.connect(this.master!);

        const file = this.buffers.get('engine');
        if (file) {
            const src = ctx.createBufferSource();
            src.buffer = file;
            src.loop = true;
            src.connect(out);
            src.start();
            this.engine = {
                setMultiplier: m =>
                    src.playbackRate.setTargetAtTime(Math.min(1 + Math.log(m) * 0.5, 2), ctx.currentTime, 0.3),
                stop: () => {
                    out.gain.cancelScheduledValues(ctx.currentTime);
                    out.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.1);
                    src.stop(ctx.currentTime + 0.6);
                },
            };
            return;
        }

        // A low saw plus a sub-octave square through a resonant low-pass gives the drone; a gentle
        // sine tremolo on top is the propeller flutter, and band-passed noise is the wind, which
        // gets louder and brighter as the plane climbs. All changes glide, so nothing clicks.
        const base = 82;
        const saw = ctx.createOscillator();
        const sub = ctx.createOscillator();
        saw.type = 'sawtooth';
        sub.type = 'square';
        saw.frequency.value = base;
        sub.frequency.value = base / 2;
        const subGain = ctx.createGain();
        subGain.gain.value = 0.35;

        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 520;
        filter.Q.value = 3;

        const flutter = ctx.createGain();
        flutter.gain.value = 0.8;
        const lfo = ctx.createOscillator();
        const lfoDepth = ctx.createGain();
        lfo.type = 'sine';
        lfo.frequency.value = 24;
        lfoDepth.gain.value = 0.2;
        lfo.connect(lfoDepth).connect(flutter.gain);

        const wind = this.noise(2);
        wind.loop = true;
        const windFilter = ctx.createBiquadFilter();
        windFilter.type = 'bandpass';
        windFilter.frequency.value = 700;
        windFilter.Q.value = 0.8;
        const windGain = ctx.createGain();
        windGain.gain.value = 0.25;
        wind.connect(windFilter).connect(windGain).connect(out);

        saw.connect(filter);
        sub.connect(subGain).connect(filter);
        filter.connect(flutter).connect(out);
        const sources = [saw, sub, lfo, wind];
        sources.forEach(s => s.start(t));

        this.engine = {
            setMultiplier: m => {
                const now = ctx.currentTime;
                const lift = Math.min(Math.log(Math.max(m, 1)) * 1.2, 1.8);
                saw.frequency.setTargetAtTime(base * (1 + lift), now, 0.35);
                sub.frequency.setTargetAtTime((base / 2) * (1 + lift), now, 0.35);
                lfo.frequency.setTargetAtTime(24 + lift * 16, now, 0.35);
                filter.frequency.setTargetAtTime(520 + lift * 900, now, 0.35);
                windFilter.frequency.setTargetAtTime(700 + lift * 1400, now, 0.35);
                windGain.gain.setTargetAtTime(0.25 + lift * 0.35, now, 0.35);
            },
            stop: () => {
                const now = ctx.currentTime;
                out.gain.cancelScheduledValues(now);
                out.gain.setTargetAtTime(0.0001, now, 0.08);
                sources.forEach(s => s.stop(now + 0.5));
            },
        };
    }

    setMultiplier(m: number) {
        this.engine?.setMultiplier(m);
    }

    stopEngine() {
        this.engine?.stop();
        this.engine = null;
    }

    /** A soft chime as the flight passes 2x, 5x, 10x… */
    milestone() {
        if (!this.ready() || this.playBuffer('milestone')) return;
        const t = this.ctx!.currentTime;
        this.tone(1568, t, 0.5, 'sine', 0.14);
        this.tone(2349, t + 0.05, 0.6, 'sine', 0.08);
    }

    cashout() {
        if (!this.ready() || this.playBuffer('cashout')) return;
        const t = this.ctx!.currentTime;
        // A quick coin ping, then a rising major arpeggio with a bright tail
        this.tone(1976, t, 0.06, 'square', 0.08);
        this.tone(2637, t + 0.05, 0.18, 'square', 0.07);
        [880, 1175, 1568].forEach((f, i) => this.tone(f, t + 0.1 + i * 0.09, 0.35, 'triangle', 0.3));
        this.tone(2093, t + 0.4, 0.5, 'sine', 0.15);
    }

    crash() {
        this.stopEngine();
        if (!this.ready() || this.playBuffer('crash')) return;
        const t = this.ctx!.currentTime;
        // The plane races past and away: falling whoosh, engine note dropping off, and a low thud
        this.whoosh(2600, 180, 1.1, 0.45);
        this.tone(480, t, 0.9, 'sawtooth', 0.12, 80);
        this.tone(130, t + 0.05, 0.5, 'sine', 0.35, 40);
    }

    startMusic() {
        if (!this.ready() || this.music || !this.musicOn) return;
        const ctx = this.ctx!;
        const out = ctx.createGain();
        out.gain.setValueAtTime(0.0001, ctx.currentTime);
        out.gain.exponentialRampToValueAtTime(MUSIC_VOLUME, ctx.currentTime + 1.5);
        out.connect(this.master!);
        const fadeOut = () => {
            const now = ctx.currentTime;
            out.gain.cancelScheduledValues(now);
            out.gain.setTargetAtTime(0.0001, now, 0.25);
            return now;
        };

        const file = this.buffers.get('music');
        if (file) {
            const src = ctx.createBufferSource();
            src.buffer = file;
            src.loop = true;
            src.connect(out);
            src.start();
            this.music = { stop: () => src.stop(fadeOut() + 1.2) };
            return;
        }

        // Four-chord loop: a pad each bar, sub bass on beats 1 and 3 and a soft arpeggio on the
        // eighths. Notes are queued a little ahead on the audio clock so the timing stays steady.
        const eighth = 60 / MUSIC_BPM / 2;
        let step = 0;
        let next = ctx.currentTime + 0.1;
        const queue = () => {
            // After a stall, pick up from now instead of firing every missed note at once
            if (next < ctx.currentTime) next = ctx.currentTime + 0.05;
            while (next < ctx.currentTime + 0.4) {
                const chord = MUSIC_CHORDS[Math.floor(step / 8) % MUSIC_CHORDS.length];
                const beat = step % 8;
                if (beat === 0) chord.forEach(note => this.pad(midiHz(note), next, eighth * 8, out));
                if (beat % 4 === 0) this.tone(midiHz(chord[0] - 12), next, eighth * 3.5, 'sine', 0.3, undefined, out);
                this.tone(midiHz(chord[ARP_PATTERN[beat % 4]] + 12), next, eighth * 1.6, 'triangle', 0.1, undefined, out);
                next += eighth;
                step++;
            }
        };
        queue();
        const timer = setInterval(queue, 100);
        this.music = {
            stop: () => {
                clearInterval(timer);
                fadeOut();
                setTimeout(() => out.disconnect(), 1500);
            },
        };
    }

    stopMusic() {
        this.music?.stop();
        this.music = null;
    }
}

export const aviatorSound = new AviatorSound();
