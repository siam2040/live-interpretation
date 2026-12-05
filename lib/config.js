// All settings come from the .env file (see .env.example). server.js loads
// that file before this module is first required.

// Tolerates common paste mistakes in hosting dashboards: surrounding quotes,
// stray spaces or line breaks, and the "NAME=" prefix copied from .env.
const text = (name, fallback = '') => {
  let value = String(process.env[name] || '').trim();
  if (value.startsWith(`${name}=`)) value = value.slice(name.length + 1).trim();
  value = value.replace(/^(["'])(.*)\1$/s, '$2').trim();
  return value || fallback;
};
const number = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

const config = {
  // Speech to text. Any OpenAI-compatible transcription service works; the
  // default is Groq's free Whisper.
  stt: {
    apiKey: text('GROQ_API_KEY'),
    baseUrl: text('STT_BASE_URL', 'https://api.groq.com/openai/v1').replace(/\/+$/, ''),
    model: text('STT_MODEL', 'whisper-large-v3'),
  },
  // Translation.
  anthropic: {
    apiKey: text('ANTHROPIC_API_KEY'),
    translateModel: text('TRANSLATE_MODEL', 'claude-haiku-5-5'),
    effort: text('TRANSLATE_EFFORT', 'low'),
  },
  // Only used when TTS_PROVIDER=openai.
  openai: {
    apiKey: text('OPENAI_API_KEY'),
    baseUrl: text('OPENAI_BASE_URL', 'https://api.openai.com/v1').replace(/\/+$/, ''),
    ttsModel: text('TTS_MODEL', 'tts-1'),
    ttsVoice: text('TTS_VOICE', 'alloy'),
  },
  // Only used when TTS_PROVIDER=elevenlabs.
  elevenlabs: {
    apiKey: text('ELEVENLABS_API_KEY'),
    baseUrl: text('ELEVENLABS_BASE_URL', 'https://api.elevenlabs.io').replace(/\/+$/, ''),
    voiceId: text('ELEVENLABS_VOICE_ID'),
    model: text('ELEVENLABS_MODEL', 'eleven_v3'),
  },
  // "browser" = each listener's phone reads the translation aloud (free).
  ttsProvider: text('TTS_PROVIDER', 'browser').toLowerCase(),
  segmentMaxMs: number('SEGMENT_MAX_MS', 6000),
  silenceThreshold: number('SILENCE_THRESHOLD', 300),
  requestTimeoutMs: number('REQUEST_TIMEOUT_MS', 20000),
  debugDir: text('AUDIO_DEBUG_DIR') || null,
};

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** Returns a list of setup problems in plain English (empty when all is well). */
function configProblems() {
  const problems = [];
  if (!config.stt.apiKey) {
    problems.push('GROQ_API_KEY is missing (used for speech-to-text). Add it to the .env file and restart the server.');
  }
  if (!config.anthropic.apiKey) {
    problems.push('ANTHROPIC_API_KEY is missing (used for translation). Add it to the .env file and restart the server.');
  }
  if (!EFFORTS.includes(config.anthropic.effort)) {
    problems.push(`TRANSLATE_EFFORT must be one of: ${EFFORTS.join(', ')}.`);
  }
  if (!['browser', 'openai', 'elevenlabs'].includes(config.ttsProvider)) {
    problems.push('TTS_PROVIDER must be "browser", "openai" or "elevenlabs".');
  }
  if (config.ttsProvider === 'openai' && !config.openai.apiKey) {
    problems.push('OPENAI_API_KEY is missing from the .env file (needed because TTS_PROVIDER=openai).');
  }
  if (config.ttsProvider === 'elevenlabs') {
    if (!config.elevenlabs.apiKey) problems.push('ELEVENLABS_API_KEY is missing from the .env file.');
    if (!config.elevenlabs.voiceId) problems.push('ELEVENLABS_VOICE_ID is missing from the .env file.');
  }
  return problems;
}

module.exports = { config, configProblems };
