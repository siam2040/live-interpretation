# Live Interpretation — Modules 1 to 4

Module 1: room creation and QR codes. Module 2: host audio capture and real-time streaming.
Module 3: the AI interpretation pipeline (speech-to-text, translation, text-to-speech).
Module 4: the listener screen (live subtitles and a smooth audio queue).

Next.js (App Router) + Tailwind CSS + Socket.io, served together by one Node.js server.

## Requirements

- Node.js 20.9 or newer (check with `node -v`)

## Run it on your computer

Open a terminal inside this folder and run:

```
npm install
npm run dev
```

Then open http://localhost:3000

## Run it in production

```
npm install
npm run build
npm start
```

The server listens on port 3000 by default. Set the `PORT` environment variable to change it.

## Run it on Render

`render.yaml` sets everything up. Push this folder to a GitHub repository, then in Render
choose **New > Blueprint**, pick the repository, and paste your `GROQ_API_KEY` and
`ANTHROPIC_API_KEY` when asked. No database is needed. The free plan sleeps after 15 idle
minutes (the first visit after that takes about a minute); the Starter plan stays awake.

## Packages

If you are adding this module to an existing project instead of using this folder as-is:

```
npm install next react react-dom socket.io socket.io-client qrcode.react cross-env dotenv
npm install -D tailwindcss @tailwindcss/postcss postcss
```

## Files

| File | What it does |
| --- | --- |
| `server.js` | Starts Next.js and Socket.io on one port. Creates Room IDs, tracks listeners, sends live counts to the host. |
| `lib/languages.js` | The language list (English, Bengali, Spanish, Arabic, Hindi). Add a line here to add a language. |
| `lib/socket.js` | The browser's Socket.io connection. |
| `app/page.js` | Landing page with "Host an Event" and "Join as Listener". |
| `app/host/page.js` | Host screen: broadcast controls, Room ID, QR code, live listener count with a per-language breakdown. |
| `app/host/AudioMeter.js` | (Module 2) The moving volume bars that show the microphone is working. |
| `lib/useBroadcaster.js` | (Module 2) Captures the microphone and sends audio chunks to the server. |
| `public/pcm-worklet.js` | (Module 2) Cuts the microphone audio into 1.5-second chunks inside the browser. |
| `lib/audio-pipeline.js` | (Module 3) The pipeline: groups chunks into phrases, then transcribes, translates, voices and delivers them. |
| `lib/ai-clients.js` | (Module 3) The calls to Groq (speech to text), Claude (translation) and, optionally, OpenAI or ElevenLabs (voice), with timeouts, retries and error messages. |
| `lib/speech-queue.js` | (Module 4) Reads translations aloud with the listener's phone voice, one line at a time. |
| `lib/config.js` | (Module 3) Reads the settings from `.env`. |
| `lib/audio-queue.js` | (Module 4) Plays interpreted audio clips one after another, never overlapping. |
| `lib/useInterpretationPlayer.js` | (Module 4) Connects the listener page to the subtitles, the audio queue and the screen wake lock. |
| `.env.example` | (Module 3) Template for your API keys and settings. |
| `app/join/page.js` | Listener types a Room ID by hand (for people who cannot scan). |
| `app/join/[roomId]/page.js` | Listener screen: language choice, live subtitles and audio controls. |
| `app/layout.js`, `app/globals.css` | Page shell and Tailwind styles. |
| `app/manifest.js`, `app/icon.svg` | Web app manifest and icon (first PWA building block). |
| `postcss.config.mjs` | Enables Tailwind. |
| `package.json` | Package list and the `dev` / `build` / `start` commands. |

## How it behaves

- Room IDs are 6 characters and never use 0, O, 1, I or L, so they are easy to read aloud.
- If the host refreshes the page or loses connection, the room is kept for 2 minutes and the
  host rejoins it automatically with the same Room ID and QR code.
- When the host clicks "End event", every listener sees "This event has ended".
- A listener who loses connection rejoins automatically with the language they chose.

## Things to know

- **Testing the QR code with a phone:** on your own computer the QR code points to
  `localhost`, which a phone cannot open. Open the site using your computer's Wi-Fi address
  (for example `http://192.168.0.105:3000`) and the QR code will use that address. Once the app
  is on a real domain this is not needed. If the public address ever differs from the one in
  the browser bar, set `NEXT_PUBLIC_APP_URL=https://your-domain.com` before `npm run build`.
- **Hosting:** this app needs a server that keeps a Node.js process running (a VPS, or cPanel's
  "Setup Node.js App" with `server.js` as the startup file). It cannot be uploaded as plain
  files through File Manager like a PHP site.
- **Rooms live in memory:** restarting the server ends all open rooms. This is fine for one
  server; running several servers later needs Redis.
- **Not built yet:** host login/payments and offline support (service worker).

## Module 2: broadcasting

- The host picks the speaker's language, presses **Start Broadcasting** and allows the
  microphone. Audio is sent to the server every 1.5 seconds as 16 kHz, 16-bit mono PCM,
  tagged with the Room ID, the speaker's language and a sequence number.
- To change the chunk length, edit `CHUNK_MS` in `lib/useBroadcaster.js`.
- **The microphone needs HTTPS.** Browsers only allow microphone access on `https://`
  addresses and on `localhost`. On a Wi-Fi address like `http://192.168.0.105:3000` the host
  page will load but the microphone will be refused. Listeners are not affected.
- **To hear what the server received,** start it with a debug folder and each broadcast is
  saved there as a `.wav` file when the host stops:
  - Mac/Linux: `AUDIO_DEBUG_DIR=./recordings npm run dev`
  - Windows (PowerShell): `$env:AUDIO_DEBUG_DIR="./recordings"; npm run dev`

  Leave this off on the live server.
- If the host's connection drops, audio from that gap is skipped, not sent late, and
  broadcasting carries on by itself when the connection returns. Refreshing the host page
  stops the broadcast (the browser releases the microphone); the room stays open.

## Module 3: AI interpretation

### API keys

| Step | Service | Key |
| --- | --- | --- |
| Speech to text | Groq Whisper (free tier, with hourly and daily limits) | `GROQ_API_KEY` from https://console.groq.com/keys |
| Translation | Claude (Haiku 5.5 by default) | `ANTHROPIC_API_KEY` from https://platform.claude.com |
| Voice | The listener's phone (built-in voice, free) | none |

A Claude.ai Pro/Max subscription does not include API access: the API key is billed
separately, by usage, on platform.claude.com.

1. In this folder, make a copy of `.env.example` and name the copy `.env`.
2. Open `.env` and paste your keys after `GROQ_API_KEY=` and `ANTHROPIC_API_KEY=`
   (no spaces, no quotes).
3. Restart the server. Changes to `.env` only take effect after a restart.

`.env` must sit in the same folder as `server.js`. Keep it private: it is already listed in
`.gitignore`, and it must never be sent to anyone or placed in a public web folder.

**Voice options.** With `TTS_PROVIDER=browser` (the default), each listener's phone reads the
translation aloud. It costs nothing, but the voice depends on the phone: many phones have no
Bengali or Arabic voice, and those listeners see a note and get subtitles only. For a
server-made voice that sounds the same on every phone, set `TTS_PROVIDER=openai` (fill in
`OPENAI_API_KEY`) or `TTS_PROVIDER=elevenlabs` (fill in `ELEVENLABS_API_KEY` and
`ELEVENLABS_VOICE_ID`).

### What happens to each piece of speech

1. Audio chunks are joined into a phrase that ends when the speaker pauses, or after
   `SEGMENT_MAX_MS` (6 seconds) if they do not pause. Silence is thrown away.
2. If nobody is listening in the room, nothing is sent to the AI services.
3. The phrase is transcribed.
4. For each language that at least one listener has selected, it is translated and voiced.
   Languages nobody selected cost nothing.
5. Subtitles and audio go only to the listeners of that language.

Listeners who choose the speaker's own language get subtitles only, with no audio.

### When something goes wrong

Each AI call has a time limit and is retried once. If it still fails, that phrase is skipped
and the host sees a plain message in the Broadcast panel (wrong key, out of credit, service
down). If only the voice step fails, subtitles are still delivered. The full error is printed
in the server's terminal.

### Model names

The model names are settings in `.env`, so they can be changed without touching code when a
provider retires a model.

## Module 4: listener screen

- **Tap to Start Audio:** phones do not allow a web page to play sound until the listener
  taps something. Subtitles work without it.
- **Audio queue:** each clip starts only when the previous one has finished. If clips arrive
  faster than they can be played, the oldest waiting ones are skipped so the listener stays
  close to the live speaker (at most 3 clips wait; change `MAX_WAITING_CLIPS` in
  `lib/audio-queue.js`).
- **Mute** stops playback and releases the phone's audio hardware; subtitles continue.
- **Volume** and **subtitle size** (A− / A+) are remembered on the listener's phone.
- **Battery:** dark screen, no animations, nothing decoded while muted. The screen is kept
  awake only while audio is on and the speaker is live, because a locked phone stops the audio.
- If the listener leaves the page and comes back, missed audio is skipped. If the phone paused
  the audio (for example for a phone call), the button changes to **Tap to Resume Audio**.
