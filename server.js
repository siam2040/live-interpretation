/**
 * Custom server: runs Next.js and Socket.io together on one port.
 *
 *   Development:  npm run dev
 *   Production:   npm run build   then   npm start
 */
require('dotenv').config({ quiet: true }); // loads the .env file (API keys) before anything else

const { createServer } = require('node:http');
const { randomInt, randomUUID } = require('node:crypto');
const next = require('next');
const { Server } = require('socket.io');
const { LANGUAGES } = require('./lib/languages');
const audioPipeline = require('./lib/audio-pipeline');
const { configProblems } = require('./lib/config');
const { checkKeys } = require('./lib/ai-clients');

const dev = process.env.NODE_ENV !== 'production';
// Listen on every network address. (Not HOSTNAME: Linux hosts such as Render
// set that to the machine's own name, which would hide the server.)
const hostname = process.env.BIND_HOST || '0.0.0.0';
const port = parseInt(process.env.PORT || '3000', 10);

// No 0/O/1/I/L, so IDs are easy to read aloud and type.
const ID_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const ID_LENGTH = 6;
const ROOM_ID_PATTERN = new RegExp(`^[${ID_ALPHABET}]{${ID_LENGTH}}$`);
const LANGUAGE_CODES = new Set(LANGUAGES.map((l) => l.code));

// How long a room survives after the host's connection drops
// (page refresh, Wi-Fi blip) before it is closed for everyone.
const HOST_GRACE_MS = 2 * 60 * 1000;
const MAX_ROOMS = 5000;

// Audio chunks are 16-bit mono PCM. 16 kHz x 2 bytes x 1.5 s = 48 KB, so
// anything far above that is not a real chunk.
const MAX_CHUNK_BYTES = 256 * 1024;
const ALLOWED_SAMPLE_RATES = new Set([16000]);

/**
 * roomId -> {
 *   hostKey:       secret that lets the host reclaim the room after a refresh
 *   hostSocketId:  current host socket, or null while the host is disconnected
 *   listeners:     Map(socketId -> language code)
 *   broadcast:     { live, sourceLanguage } — whether the host is streaming audio
 *   closeTimer:    pending timeout while the host is away
 * }
 * Held in memory: rooms are lost if the server restarts. To run several server
 * instances, move this to Redis and add the Socket.io Redis adapter.
 */
const rooms = new Map();

function generateRoomId() {
  let id;
  do {
    id = '';
    for (let i = 0; i < ID_LENGTH; i++) {
      id += ID_ALPHABET[randomInt(ID_ALPHABET.length)];
    }
  } while (rooms.has(id));
  return id;
}

function normaliseRoomId(value) {
  const id = String(value || '').trim().toUpperCase();
  return ROOM_ID_PATTERN.test(id) ? id : null;
}

function roomStats(room) {
  const byLanguage = {};
  for (const { code } of LANGUAGES) byLanguage[code] = 0;
  for (const language of room.listeners.values()) byLanguage[language] += 1;
  return { count: room.listeners.size, byLanguage };
}

function broadcastState(room) {
  return { live: room.broadcast.live, sourceLanguage: room.broadcast.sourceLanguage };
}

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

app.prepare().then(() => {
  const httpServer = createServer((req, res) => handle(req, res));
  const io = new Server(httpServer);

  const listenerChannel = (roomId) => `room:${roomId}`;
  // One channel per room and language, so each listener only receives the
  // interpretation for the language they chose.
  const languageChannel = (roomId, language) => `room:${roomId}:lang:${language}`;

  const setupProblems = configProblems();
  setupProblems.forEach((problem) => console.warn(`[setup] ${problem}`));
  // Try the keys once at startup so a wrong key shows up as a clear message
  // (in this log and on the host's screen) instead of failed phrases later.
  checkKeys()
    .then((problems) => {
      problems.forEach((problem) => console.warn(`[setup] ${problem}`));
      setupProblems.push(...problems);
      if (!setupProblems.length) console.log('[setup] Speech-to-text and Claude keys work.');
    })
    .catch((err) => console.warn('[setup] Could not check the API keys:', err.message));

  function tellHost(roomId, event, payload) {
    const room = rooms.get(roomId);
    if (room && room.hostSocketId) io.to(room.hostSocketId).emit(event, payload);
  }

  audioPipeline.init({
    // Which languages have at least one listener in this room right now.
    getTargetLanguages(roomId) {
      const room = rooms.get(roomId);
      return room ? [...new Set(room.listeners.values())] : [];
    },
    sendText: (roomId, language, payload) =>
      io.to(languageChannel(roomId, language)).emit('interp:text', payload),
    sendAudio: (roomId, language, payload) =>
      io.to(languageChannel(roomId, language)).emit('interp:audio', payload),
    onTranscript: (roomId, payload) => tellHost(roomId, 'interp:source', payload),
    onError: (roomId, message) => tellHost(roomId, 'pipeline:error', { message }),
    onRecovered: (roomId) => tellHost(roomId, 'pipeline:ok'),
  });

  function sendStatsToHost(roomId) {
    const room = rooms.get(roomId);
    if (room && room.hostSocketId) {
      io.to(room.hostSocketId).emit('room:stats', roomStats(room));
    }
  }

  // Turns the room's broadcast on or off and tells the listeners.
  function setBroadcast(roomId, live, sourceLanguage) {
    const room = rooms.get(roomId);
    if (!room) return;
    const changed = room.broadcast.live !== live || (live && room.broadcast.sourceLanguage !== sourceLanguage);
    if (!changed) return;

    room.broadcast.live = live;
    if (live) {
      room.broadcast.sourceLanguage = sourceLanguage;
      audioPipeline.startStream({ roomId, sourceLanguage });
    } else {
      audioPipeline.endStream(roomId);
    }
    io.to(listenerChannel(roomId)).emit('broadcast:state', broadcastState(room));
  }

  function closeRoom(roomId) {
    const room = rooms.get(roomId);
    if (!room) return;
    setBroadcast(roomId, false);
    clearTimeout(room.closeTimer);
    rooms.delete(roomId);
    io.to(listenerChannel(roomId)).emit('room:closed');
    io.in(listenerChannel(roomId)).socketsLeave(listenerChannel(roomId));
    for (const { code } of LANGUAGES) {
      io.in(languageChannel(roomId, code)).socketsLeave(languageChannel(roomId, code));
    }
  }

  function removeListener(socket) {
    const { roomId } = socket.data;
    if (socket.data.role !== 'listener' || !roomId) return;
    const room = rooms.get(roomId);
    socket.leave(listenerChannel(roomId));
    if (socket.data.language) socket.leave(languageChannel(roomId, socket.data.language));
    socket.data.language = null;
    socket.data.role = null;
    socket.data.roomId = null;
    if (room && room.listeners.delete(socket.id)) sendStatsToHost(roomId);
  }

  io.on('connection', (socket) => {
    const reply = (ack, payload) => typeof ack === 'function' && ack(payload);

    // ---------- Host ----------

    socket.on('host:create', (ack) => {
      if (socket.data.role) return reply(ack, { ok: false, error: 'ALREADY_IN_ROOM' });
      if (rooms.size >= MAX_ROOMS) return reply(ack, { ok: false, error: 'SERVER_FULL' });

      const roomId = generateRoomId();
      const hostKey = randomUUID();
      const room = {
        hostKey,
        hostSocketId: socket.id,
        listeners: new Map(),
        closeTimer: null,
        broadcast: { live: false, sourceLanguage: null },
      };
      rooms.set(roomId, room);
      socket.data.role = 'host';
      socket.data.roomId = roomId;
      reply(ack, { ok: true, roomId, hostKey, stats: roomStats(room) });
    });

    // The host's browser calls this after a refresh or a dropped connection.
    socket.on('host:resume', (payload, ack) => {
      const roomId = normaliseRoomId(payload && payload.roomId);
      const room = roomId && rooms.get(roomId);
      if (!room || room.hostKey !== (payload && payload.hostKey)) {
        return reply(ack, { ok: false, error: 'ROOM_NOT_FOUND' });
      }
      clearTimeout(room.closeTimer);
      room.closeTimer = null;
      room.hostSocketId = socket.id;
      socket.data.role = 'host';
      socket.data.roomId = roomId;
      reply(ack, { ok: true, roomId, stats: roomStats(room) });
    });

    socket.on('host:end', (ack) => {
      if (socket.data.role === 'host') {
        closeRoom(socket.data.roomId);
        socket.data.role = null;
        socket.data.roomId = null;
      }
      reply(ack, { ok: true });
    });

    // ---------- Host audio ----------

    socket.on('broadcast:start', (payload, ack) => {
      const sourceLanguage = payload && payload.sourceLanguage;
      if (socket.data.role !== 'host' || !rooms.has(socket.data.roomId)) {
        return reply(ack, { ok: false, error: 'NOT_HOST' });
      }
      if (!LANGUAGE_CODES.has(sourceLanguage)) return reply(ack, { ok: false, error: 'BAD_LANGUAGE' });
      setBroadcast(socket.data.roomId, true, sourceLanguage);
      reply(ack, { ok: true });
      // Audio will arrive but cannot be interpreted until the setup is fixed.
      if (setupProblems.length) socket.emit('pipeline:error', { message: setupProblems[0] });
    });

    socket.on('broadcast:stop', (ack) => {
      if (socket.data.role === 'host') setBroadcast(socket.data.roomId, false);
      reply(ack, { ok: true });
    });

    // One chunk of microphone audio: { roomId, sourceLanguage, seq, sampleRate, data }
    socket.on('audio:chunk', (payload, ack) => {
      const room = socket.data.role === 'host' && rooms.get(socket.data.roomId);
      if (!room || !room.broadcast.live) return reply(ack, { ok: false, error: 'NOT_BROADCASTING' });

      const { roomId, sourceLanguage, seq, sampleRate, data } = payload || {};
      const valid =
        roomId === socket.data.roomId && // a host can only send audio into their own room
        sourceLanguage === room.broadcast.sourceLanguage &&
        Number.isSafeInteger(seq) &&
        seq >= 0 &&
        ALLOWED_SAMPLE_RATES.has(sampleRate) &&
        Buffer.isBuffer(data) &&
        data.length > 0 &&
        data.length <= MAX_CHUNK_BYTES &&
        data.length % 2 === 0; // 16-bit samples
      if (!valid) return reply(ack, { ok: false, error: 'BAD_CHUNK' });

      audioPipeline.pushChunk({ roomId, seq, sampleRate, pcm: data });
      reply(ack, { ok: true, seq });
    });

    // ---------- Listener ----------

    socket.on('listener:join', (payload, ack) => {
      const roomId = normaliseRoomId(payload && payload.roomId);
      const language = payload && payload.language;
      const room = roomId && rooms.get(roomId);
      if (!room) return reply(ack, { ok: false, error: 'ROOM_NOT_FOUND' });
      if (!LANGUAGE_CODES.has(language)) return reply(ack, { ok: false, error: 'BAD_LANGUAGE' });
      if (socket.data.role === 'host') return reply(ack, { ok: false, error: 'ALREADY_IN_ROOM' });

      removeListener(socket); // in case this socket was in another room
      room.listeners.set(socket.id, language);
      socket.data.role = 'listener';
      socket.data.roomId = roomId;
      socket.data.language = language;
      socket.join(listenerChannel(roomId));
      socket.join(languageChannel(roomId, language));
      sendStatsToHost(roomId);
      reply(ack, { ok: true, roomId, broadcast: broadcastState(room) });
    });

    socket.on('listener:language', (payload, ack) => {
      const language = payload && payload.language;
      const room = socket.data.role === 'listener' && rooms.get(socket.data.roomId);
      if (!room || !LANGUAGE_CODES.has(language)) return reply(ack, { ok: false });
      room.listeners.set(socket.id, language);
      socket.leave(languageChannel(socket.data.roomId, socket.data.language));
      socket.join(languageChannel(socket.data.roomId, language));
      socket.data.language = language;
      sendStatsToHost(socket.data.roomId);
      reply(ack, { ok: true });
    });

    // ---------- Disconnect ----------

    socket.on('disconnect', () => {
      const { role, roomId } = socket.data;
      if (role === 'listener') {
        removeListener(socket);
      } else if (role === 'host') {
        const room = rooms.get(roomId);
        // Ignore if the host has already reconnected on a newer socket.
        if (room && room.hostSocketId === socket.id) {
          room.hostSocketId = null;
          setBroadcast(roomId, false); // no host connection, no audio
          room.closeTimer = setTimeout(() => closeRoom(roomId), HOST_GRACE_MS);
        }
      }
    });
  });

  httpServer
    .once('error', (err) => {
      console.error(err);
      process.exit(1);
    })
    .listen(port, hostname, () => {
      console.log(`> Ready on http://localhost:${port} (${dev ? 'development' : 'production'})`);
    });
});
