/**
 * The AI interpretation pipeline.
 *
 * server.js calls:
 *   init(hooks)                                 once, at startup
 *   startStream({ roomId, sourceLanguage })     when the host starts broadcasting
 *   pushChunk({ roomId, seq, sampleRate, pcm }) for every audio chunk (16-bit mono PCM)
 *   endStream(roomId)                           when the host stops or leaves
 *
 * What happens to the audio:
 *   1. Chunks are joined into a "segment" that ends when the speaker pauses, or
 *      after SEGMENT_MAX_MS if they do not pause. Silent chunks are thrown away.
 *      (Translating each 1.5 s chunk on its own would cut words and sentences in
 *      half; cutting at pauses gives the translator whole phrases.)
 *   2. If nobody is listening in the room, the segment is dropped — no API calls.
 *   3. The segment is transcribed (speech-to-text).
 *   4. For each language that at least one listener has selected, the text is
 *      translated and turned into speech, all languages in parallel.
 *   5. Subtitles and audio go only to the listeners of that language.
 */
const fs = require('node:fs');
const path = require('node:path');
const ai = require('./ai-clients');
const { config } = require('./config');

const FRAME_MS = 30; // loudness is measured in 30 ms slices
const PAUSE_MS = 350; // this much quiet at the end of a chunk counts as a pause
const MIN_SPEECH_RATIO = 0.08; // below this, a chunk is treated as silence
const MAX_BACKLOG = 4; // segments allowed in progress before new ones are dropped
const ERROR_REPEAT_MS = 10000; // do not show the host the same error more often than this
const DEBUG_MAX_BYTES = 16000 * 2 * 60 * 10; // 10 minutes

let hooks = {
  getTargetLanguages: () => [], // (roomId) -> language codes with at least one listener
  sendText: () => {}, // (roomId, language, { segment, text, sourceLanguage, speak })
  sendAudio: () => {}, // (roomId, language, { segment, audio, mime })
  onTranscript: () => {}, // (roomId, { segment, text })
  onError: () => {}, // (roomId, message)
  onRecovered: () => {}, // (roomId) interpretation reached listeners again after an error
};

const streams = new Map(); // roomId -> stream state

function init(serverHooks) {
  hooks = { ...hooks, ...serverHooks };
}

function startStream({ roomId, sourceLanguage }) {
  endStream(roomId);
  streams.set(roomId, {
    roomId,
    sourceLanguage,
    sampleRate: 16000,
    startedAt: Date.now(),
    parts: [], // chunks of the segment being built
    partsBytes: 0,
    nextSegment: 0,
    transcribing: Promise.resolve(), // transcriptions run one after another, in order
    delivery: new Map(), // language -> promise chain that keeps output in order
    backlog: 0,
    history: [], // recent transcripts, used as context
    lastErrors: new Map(), // message -> time last shown
    errorShowing: false, // the host is looking at an error message
    stats: { chunks: 0, bytes: 0, segments: 0, noListeners: 0, dropped: 0 },
    debug: config.debugDir ? [] : null,
  });
  console.log(`[audio] ${roomId} started (${sourceLanguage})`);
}

function pushChunk({ roomId, sampleRate, pcm }) {
  const stream = streams.get(roomId);
  if (!stream) return;
  stream.sampleRate = sampleRate;
  stream.stats.chunks += 1;
  stream.stats.bytes += pcm.length;
  if (stream.debug && stream.stats.bytes <= DEBUG_MAX_BYTES) stream.debug.push(pcm);

  const { speechRatio, trailingSilenceMs } = measure(pcm, sampleRate);

  if (speechRatio < MIN_SPEECH_RATIO) {
    // A silent chunk: the speaker has paused. Send what we have; skip the silence.
    flushSegment(stream);
    return;
  }

  stream.parts.push(pcm);
  stream.partsBytes += pcm.length;

  const segmentMs = (stream.partsBytes / 2 / sampleRate) * 1000;
  if (trailingSilenceMs >= PAUSE_MS || segmentMs >= config.segmentMaxMs) flushSegment(stream);
}

function endStream(roomId) {
  const stream = streams.get(roomId);
  if (!stream) return;
  flushSegment(stream); // interpret the speaker's last words
  streams.delete(roomId);

  const { chunks, bytes, segments, noListeners, dropped } = stream.stats;
  const seconds = (bytes / 2 / stream.sampleRate).toFixed(1);
  console.log(
    `[audio] ${roomId} stopped: ${chunks} chunks, ${seconds}s of audio, ${segments} segments interpreted` +
      (noListeners ? `, ${noListeners} skipped (no listeners)` : '') +
      (dropped ? `, ${dropped} dropped (backlog)` : '')
  );

  if (stream.debug && stream.debug.length) {
    try {
      fs.mkdirSync(config.debugDir, { recursive: true });
      const file = path.join(config.debugDir, `${roomId}-${stream.startedAt}.wav`);
      fs.writeFileSync(file, toWav(Buffer.concat(stream.debug), stream.sampleRate));
      console.log(`[audio] saved ${file}`);
    } catch (err) {
      console.error('[audio] could not save debug recording:', err.message);
    }
  }
}

// ---------------------------------------------------------------------------

/** Takes the chunks collected so far and sends them through the pipeline. */
function flushSegment(stream) {
  if (!stream.parts.length) return;
  const pcm = Buffer.concat(stream.parts);
  stream.parts = [];
  stream.partsBytes = 0;

  // Step 1 — is anybody listening? Checked before any API call is made.
  if (hooks.getTargetLanguages(stream.roomId).length === 0) {
    stream.stats.noListeners += 1;
    return;
  }

  // If the AI services are slower than the speaker, skip speech and stay live
  // instead of drifting further and further behind.
  if (stream.backlog >= MAX_BACKLOG) {
    stream.stats.dropped += 1;
    report(stream, null, 'Interpretation is running behind, so some speech was skipped.');
    return;
  }

  const segment = stream.nextSegment++;
  stream.backlog += 1;
  stream.stats.segments += 1;

  stream.transcribing = stream.transcribing
    .then(() => interpretSegment(stream, segment, pcm))
    .catch((err) => report(stream, err))
    .finally(() => {
      stream.backlog -= 1;
    });
}

async function interpretSegment(stream, segment, pcm) {
  const { roomId, sourceLanguage } = stream;

  // Step 2 — speech to text.
  const text = await ai.transcribe({
    wav: toWav(pcm, stream.sampleRate),
    language: sourceLanguage,
    prompt: stream.history.join(' ').slice(-200),
  });
  if (!text) return;

  const context = stream.history.slice(-2).join(' ');
  stream.history.push(text);
  if (stream.history.length > 4) stream.history.shift();
  hooks.onTranscript(roomId, { segment, text });

  // Steps 3-5 — once per language that has listeners right now. These are not
  // awaited here, so the next segment can start transcribing straight away.
  for (const language of hooks.getTargetLanguages(roomId)) {
    deliver(stream, language, segment, text, context);
  }
}

function deliver(stream, language, segment, text, context) {
  const { roomId, sourceLanguage } = stream;
  const sameLanguage = language === sourceLanguage;

  // Listeners who chose the speaker's own language get subtitles only: there is
  // nothing to translate, and re-voicing the speaker would only add cost.
  const translated = sameLanguage
    ? Promise.resolve(text)
    : ai.translate({ text, sourceLanguage, targetLanguage: language, context });
  // With TTS_PROVIDER=browser the listener's phone reads the text aloud, so the
  // server makes no voice call; the subtitle is flagged with `speak` instead.
  const browserVoice = config.ttsProvider === 'browser';
  const audio =
    sameLanguage || browserVoice ? null : translated.then((t) => (t ? ai.speak({ text: t }) : null));

  // The work above runs immediately, in parallel. Only the sending below waits
  // its turn, so every language receives its segments in the right order.
  translated.catch(() => {});
  if (audio) audio.catch(() => {});

  const previous = stream.delivery.get(language) || Promise.resolve();
  const next = previous.then(async () => {
    let subtitle;
    try {
      subtitle = await translated;
    } catch (err) {
      return report(stream, err);
    }
    if (!subtitle) return;
    hooks.sendText(roomId, language, {
      segment,
      text: subtitle,
      sourceLanguage,
      speak: browserVoice && !sameLanguage,
    });
    if (stream.errorShowing) {
      stream.errorShowing = false;
      hooks.onRecovered(roomId);
    }

    if (!audio) return;
    try {
      const mp3 = await audio;
      if (mp3 && mp3.length) hooks.sendAudio(roomId, language, { segment, audio: mp3, mime: 'audio/mpeg' });
    } catch (err) {
      report(stream, err); // subtitles were still delivered
    }
  });
  stream.delivery.set(language, next);
}

/** Logs a failure and tells the host, without repeating the same message constantly. */
function report(stream, err, message) {
  if (err) console.error(`[pipeline] ${stream.roomId}: ${err.message || err}`);
  const text =
    message ||
    (err instanceof ai.ApiError
      ? err.userMessage
      : 'Something went wrong while interpreting. Some speech was skipped.');
  const now = Date.now();
  if (now - (stream.lastErrors.get(text) || 0) < ERROR_REPEAT_MS) return;
  stream.lastErrors.set(text, now);
  stream.errorShowing = true;
  hooks.onError(stream.roomId, text);
}

/** How much of a chunk is speech, and how long the quiet stretch at its end is. */
function measure(pcm, sampleRate) {
  const frameSamples = Math.round((sampleRate * FRAME_MS) / 1000);
  const totalSamples = pcm.length >> 1;
  let frames = 0;
  let speechFrames = 0;
  let trailingQuietFrames = 0;

  for (let start = 0; start + frameSamples <= totalSamples; start += frameSamples) {
    let sumSquares = 0;
    for (let i = start; i < start + frameSamples; i++) {
      const sample = pcm.readInt16LE(i * 2);
      sumSquares += sample * sample;
    }
    frames += 1;
    if (Math.sqrt(sumSquares / frameSamples) >= config.silenceThreshold) {
      speechFrames += 1;
      trailingQuietFrames = 0;
    } else {
      trailingQuietFrames += 1;
    }
  }

  return {
    speechRatio: frames ? speechFrames / frames : 0,
    trailingSilenceMs: trailingQuietFrames * FRAME_MS,
  };
}

/** Wraps raw PCM in a WAV header so the speech-to-text API can read it. */
function toWav(pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); // fmt chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // bytes per second
  header.writeUInt16LE(2, 32); // bytes per sample
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

module.exports = { init, startStream, pushChunk, endStream };
