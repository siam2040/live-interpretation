/**
 * Reads translated subtitles aloud with the phone's own voice (the browser's
 * built-in speech synthesis). Free, no API key, nothing sent to the server.
 *
 * - Lines are spoken strictly one after another.
 * - If lines arrive faster than they can be spoken, the oldest waiting ones are
 *   dropped so the listener stays close to the live speaker.
 * - Some phones have no voice for some languages (Bengali and Arabic are the
 *   usual gaps). Then nothing is spoken, rather than reading the text with an
 *   English voice, and onVoiceMissing(true) lets the page say so.
 *
 * Phones only allow speech after a tap, so unlock() must be called directly
 * from a button's click handler, before any `await`.
 */

const MAX_WAITING_LINES = 2; // lines allowed to wait behind the one being spoken

// Preferred regional voice for each language code in lib/languages.js.
const LOCALES = { en: 'en-US', bn: 'bn-BD', es: 'es-ES', ar: 'ar-SA', hi: 'hi-IN' };

export class SpeechQueue {
  /** @param {(missing: boolean) => void} onVoiceMissing */
  constructor(onVoiceMissing) {
    this.onVoiceMissing = onVoiceMissing;
    this.synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
    this.started = false;
    this.muted = false;
    this.volume = 0.8;
    this.waiting = []; // { text, language }
    this.current = null; // the utterance being spoken (kept so it is not garbage-collected)
    this.watchdog = null;
    this.voices = [];

    if (this.synth) {
      this.loadVoices = () => {
        this.voices = this.synth.getVoices();
      };
      this.loadVoices();
      // Most browsers load the voice list a moment after the page opens.
      this.synth.addEventListener?.('voiceschanged', this.loadVoices);
    }
  }

  get supported() {
    return Boolean(this.synth && typeof window.SpeechSynthesisUtterance === 'function');
  }

  /** Call from a tap. A silent utterance inside the tap unlocks speech on iPhone. */
  unlock() {
    if (!this.supported) return;
    this.started = true;
    const silent = new SpeechSynthesisUtterance(' ');
    silent.volume = 0;
    this.synth.speak(silent);
  }

  /** The best installed voice for a language code, or null if there is none. */
  findVoice(language) {
    if (!this.voices.length) this.voices = this.synth.getVoices();
    const locale = (LOCALES[language] || language).toLowerCase();
    const matches = this.voices.filter((v) => v.lang.toLowerCase().replace('_', '-').startsWith(language));
    if (!matches.length) return null;
    return (
      matches.find((v) => v.lang.toLowerCase().replace('_', '-') === locale && v.localService) ||
      matches.find((v) => v.lang.toLowerCase().replace('_', '-') === locale) ||
      matches.find((v) => v.localService) ||
      matches[0]
    );
  }

  /** Adds one line to the end of the queue. */
  say(text, language) {
    if (!this.supported || !this.started || this.muted || !text) return;

    // An empty list means the browser has not loaded its voices yet; try anyway
    // with the language tag. Otherwise skip languages the phone cannot speak.
    if (this.voices.length || this.synth.getVoices().length) {
      const missing = !this.findVoice(language);
      this.onVoiceMissing(missing);
      if (missing) return;
    }

    this.waiting.push({ text, language });
    while (this.waiting.length > MAX_WAITING_LINES) this.waiting.shift();
    this.speakNext();
  }

  speakNext() {
    if (this.current || this.muted) return;
    const line = this.waiting.shift();
    if (!line) return;

    const utterance = new SpeechSynthesisUtterance(line.text);
    const voice = this.voices.length ? this.findVoice(line.language) : null;
    if (voice) utterance.voice = voice;
    utterance.lang = voice ? voice.lang : LOCALES[line.language] || line.language;
    utterance.volume = this.volume * this.volume; // matches the audio slider's curve

    const done = () => {
      if (this.current !== utterance) return;
      clearTimeout(this.watchdog);
      this.current = null;
      this.speakNext(); // the next line starts only now
    };
    utterance.onend = done;
    utterance.onerror = done;
    // Some browsers occasionally never fire "end"; do not let that stall the queue.
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(done, 4000 + line.text.length * 150);

    this.current = utterance;
    // Chrome sometimes leaves speech stuck in a paused state (for example after
    // the screen was off); resuming first makes sure the line is heard.
    if (this.synth.paused) this.synth.resume();
    this.synth.speak(utterance);
  }

  /** @param {number} volume 0..1 from the slider; applies from the next line. */
  setVolume(volume) {
    this.volume = Math.min(1, Math.max(0, volume));
  }

  setMuted(muted) {
    this.muted = muted;
    if (muted) this.clear();
  }

  /** Keeps only the newest waiting line (used after the page was in the background). */
  catchUp() {
    if (this.waiting.length > 1) this.waiting = this.waiting.slice(-1);
  }

  /** Stops speaking and forgets waiting lines (used on mute and language change). */
  clear() {
    this.waiting = [];
    this.current = null;
    clearTimeout(this.watchdog);
    if (this.supported) this.synth.cancel();
  }

  destroy() {
    this.clear();
    if (this.synth) this.synth.removeEventListener?.('voiceschanged', this.loadVoices);
    this.started = false;
  }
}
