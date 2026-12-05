/**
 * Plays interpreted audio clips strictly one after another.
 *
 * - A clip never starts until the one before it has ended, so clips cannot
 *   overlap or cut each other off.
 * - If clips arrive faster than they can be played, the oldest waiting ones are
 *   dropped so the listener stays close to the live speaker.
 * - While muted, nothing is decoded or played and the audio hardware is
 *   released, which saves battery.
 *
 * Browsers (phones especially) only allow sound after the person taps
 * something, so start() must be called from a button's click handler.
 */

const MAX_WAITING_CLIPS = 3; // clips allowed to wait behind the one playing

export class AudioQueue {
  /** @param {(state: 'off' | 'on' | 'paused') => void} onStateChange */
  constructor(onStateChange) {
    this.onStateChange = onStateChange;
    this.ctx = null;
    this.gain = null;
    this.started = false;
    this.muted = false;
    this.volume = 0.8;
    this.waiting = []; // decoded clips not yet played
    this.current = null; // the clip playing now
    this.decoding = Promise.resolve(); // decodes run in arrival order
    this.generation = 0; // bumped by clear() so late decodes are discarded
  }

  /** 'off' = never started, 'on' = working, 'paused' = the browser stopped it. */
  get state() {
    if (!this.started) return 'off';
    if (this.muted) return 'on';
    return this.ctx.state === 'running' ? 'on' : 'paused';
  }

  report() {
    this.onStateChange(this.state);
  }

  /** Call from a tap. Also used to resume after the browser pauses audio. */
  async start() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      // "playback" favours low power use over the lowest possible latency.
      this.ctx = new Ctx({ latencyHint: 'playback' });
      this.gain = this.ctx.createGain();
      this.gain.connect(this.ctx.destination);
      this.applyGain();
      this.ctx.onstatechange = () => {
        this.report();
        this.playNext();
      };
      // iPhone: play even when the ring/silent switch is set to silent.
      try {
        if (navigator.audioSession) navigator.audioSession.type = 'playback';
      } catch {
        /* not supported — fine */
      }
    }

    await this.ctx.resume();

    // A moment of silence inside the tap fully unlocks audio on iOS.
    const unlock = this.ctx.createBufferSource();
    unlock.buffer = this.ctx.createBuffer(1, 1, 22050);
    unlock.connect(this.ctx.destination);
    unlock.start(0);

    this.started = true;
    this.report();
    this.playNext();
  }

  /** Called when the page becomes visible again. Works only if the browser allows it. */
  tryResume() {
    if (this.started && !this.muted && this.ctx.state !== 'running') {
      this.ctx.resume().catch(() => {});
    }
  }

  /** @param {number} volume 0..1 from the slider */
  setVolume(volume) {
    this.volume = Math.min(1, Math.max(0, volume));
    this.applyGain();
  }

  setMuted(muted) {
    this.muted = muted;
    if (!this.started) return;
    if (muted) {
      this.clear();
      this.ctx.suspend().catch(() => {}); // release the audio hardware
    } else {
      this.ctx.resume().catch(() => {});
    }
    this.report();
  }

  applyGain() {
    if (!this.gain) return;
    // Squaring matches how loudness is heard, so the slider feels even.
    const value = this.volume * this.volume;
    this.gain.gain.setTargetAtTime(value, this.ctx.currentTime, 0.015);
  }

  /** Adds one clip (an ArrayBuffer of MP3 audio) to the end of the queue. */
  enqueue(data) {
    if (!this.started || this.muted || this.ctx.state !== 'running') return;
    const generation = this.generation;
    this.decoding = this.decoding
      .then(() => this.decode(data.slice(0)))
      .then((buffer) => {
        if (generation !== this.generation) return; // queue was cleared meanwhile
        this.waiting.push(buffer);
        while (this.waiting.length > MAX_WAITING_CLIPS) this.waiting.shift();
        this.playNext();
      })
      .catch(() => {
        /* a clip that cannot be decoded is skipped */
      });
  }

  decode(data) {
    // Callback form: works on older Safari as well as current browsers.
    return new Promise((resolve, reject) => this.ctx.decodeAudioData(data, resolve, reject));
  }

  playNext() {
    if (!this.started || this.current || this.muted || this.ctx.state !== 'running') return;
    const buffer = this.waiting.shift();
    if (!buffer) return;

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain);
    source.onended = () => {
      if (this.current === source) this.current = null;
      this.playNext(); // the next clip starts only now
    };
    this.current = source;
    source.start();
  }

  /** Keeps only the newest waiting clip (used after the page was in the background). */
  catchUp() {
    if (this.waiting.length > 1) this.waiting = this.waiting.slice(-1);
  }

  /** Stops everything (used when the listener switches language). */
  clear() {
    this.generation += 1;
    this.waiting = [];
    const source = this.current;
    this.current = null;
    if (source) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        /* already finished */
      }
    }
  }

  destroy() {
    this.clear();
    if (this.ctx) {
      this.ctx.onstatechange = null;
      this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.started = false;
  }
}
