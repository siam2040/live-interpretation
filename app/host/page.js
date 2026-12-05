'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import { socket } from '../../lib/socket';
import { LANGUAGES } from '../../lib/languages';
import { useBroadcaster } from '../../lib/useBroadcaster';
import AudioMeter from './AudioMeter';

// Remembers the room in this browser tab so a refresh does not end the event.
const STORAGE_KEY = 'interpretation:host-room';
const LANGUAGE_KEY = 'interpretation:source-language';

function readSavedRoom() {
  try {
    return JSON.parse(sessionStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

function saveRoom(room) {
  try {
    if (room) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(room));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable — the event still works, it just won't survive a refresh */
  }
}

function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${m}:${s}` : `${m}:${s}`;
}

export default function HostPage() {
  const router = useRouter();
  const [roomId, setRoomId] = useState(null);
  const [stats, setStats] = useState({ count: 0, byLanguage: {} });
  const [connected, setConnected] = useState(false);
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);

  // --- Module 2: broadcasting ---
  const [sourceLanguage, setSourceLanguage] = useState(LANGUAGES[0].code);
  const [micSilent, setMicSilent] = useState(false);
  const [now, setNow] = useState(0);
  // --- Module 3: what the AI heard, and any problem with the AI services ---
  const [heard, setHeard] = useState('');
  const [pipelineError, setPipelineError] = useState('');
  const broadcaster = useBroadcaster(roomId);
  const broadcasterRef = useRef(broadcaster);
  useEffect(() => {
    broadcasterRef.current = broadcaster;
  });

  const live = broadcaster.state === 'live';
  const busy = broadcaster.state === 'starting' || broadcaster.state === 'stopping';

  useEffect(() => {
    function createRoom() {
      socket.emit('host:create', (res) => {
        if (!res.ok) {
          setNotice('Could not start the event. Please refresh and try again.');
          return;
        }
        saveRoom({ roomId: res.roomId, hostKey: res.hostKey });
        setRoomId(res.roomId);
        setStats(res.stats);
        broadcasterRef.current.reannounce();
      });
    }

    // Runs on first connect and on every automatic reconnect.
    function onConnect() {
      setConnected(true);
      const saved = readSavedRoom();
      if (!saved) return createRoom();

      socket.emit('host:resume', saved, (res) => {
        if (res.ok) {
          setRoomId(res.roomId);
          setStats(res.stats);
          // If we were broadcasting when the connection dropped, carry on.
          broadcasterRef.current.reannounce();
        } else {
          // The old room expired (host away too long, or server restarted).
          saveRoom(null);
          setNotice('Your previous room expired, so a new Room ID was created.');
          createRoom();
        }
      });
    }

    const onDisconnect = () => setConnected(false);
    const onStats = (next) => setStats(next);
    const onHeard = ({ text }) => setHeard(text);
    const onPipelineError = ({ message }) => setPipelineError(message);
    // Sent only once interpretation actually reaches listeners again.
    const onPipelineOk = () => setPipelineError('');

    socket.on('connect', onConnect);
    socket.on('interp:source', onHeard);
    socket.on('pipeline:error', onPipelineError);
    socket.on('pipeline:ok', onPipelineOk);
    socket.on('disconnect', onDisconnect);
    socket.on('room:stats', onStats);
    socket.connect();

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('room:stats', onStats);
      socket.off('interp:source', onHeard);
      socket.off('pipeline:error', onPipelineError);
      socket.off('pipeline:ok', onPipelineOk);
      socket.disconnect();
    };
  }, []);

  // Restore the speaker language chosen last time.
  useEffect(() => {
    try {
      const saved = localStorage.getItem(LANGUAGE_KEY);
      if (LANGUAGES.some((l) => l.code === saved)) setSourceLanguage(saved);
    } catch {
      /* ignore */
    }
  }, []);

  // Ticks the "on air" clock once a second while broadcasting.
  useEffect(() => {
    if (!broadcaster.startedAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [broadcaster.startedAt]);

  // Set NEXT_PUBLIC_APP_URL if the public address differs from the one in the browser bar.
  const joinUrl = roomId
    ? `${process.env.NEXT_PUBLIC_APP_URL || window.location.origin}/join/${roomId}`
    : '';

  function changeSourceLanguage(event) {
    setSourceLanguage(event.target.value);
    try {
      localStorage.setItem(LANGUAGE_KEY, event.target.value);
    } catch {
      /* ignore */
    }
  }

  async function endEvent() {
    if (!window.confirm('End this event? All listeners will be disconnected.')) return;
    await broadcaster.stop();
    if (socket.connected) socket.emit('host:end');
    saveRoom(null);
    router.push('/');
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(joinUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked — the link is on screen to copy by hand */
    }
  }

  if (!roomId) {
    return (
      <main className="shell">
        <section className="card text-center">
          <p className="text-slate-600" role="status">
            {notice || 'Creating your room…'}
          </p>
        </section>
      </main>
    );
  }

  return (
    <main className="shell">
      <section className="card">
        <header className="flex items-center justify-between">
          <span className={`pill ${connected ? 'pill-on' : 'pill-off'}`}>
            <span
              className={`h-2 w-2 rounded-full ${connected ? 'bg-emerald-500' : 'bg-amber-500'}`}
            />
            {connected ? 'Connected' : 'Reconnecting…'}
          </span>
          <button
            onClick={endEvent}
            className="rounded-lg px-3 py-2 text-sm font-semibold text-red-600 hover:bg-red-50"
          >
            End event
          </button>
        </header>

        {notice && (
          <p className="mt-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800" role="status">
            {notice}
          </p>
        )}

        {/* ---------- Broadcast ---------- */}
        <div className="mt-6 rounded-2xl border border-slate-200 p-5">
          <div className="flex items-center justify-between">
            <p className="label">Broadcast</p>
            {live ? (
              <span className="pill bg-red-50 text-red-700">
                <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />
                On air · {formatElapsed(now - broadcaster.startedAt)}
              </span>
            ) : (
              <span className="pill bg-slate-100 text-slate-600">Off air</span>
            )}
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <div>
              <label htmlFor="sourceLanguage" className="text-sm font-medium text-slate-700">
                Speaker&apos;s language
              </label>
              <select
                id="sourceLanguage"
                value={sourceLanguage}
                onChange={changeSourceLanguage}
                disabled={live || busy}
                className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 focus:border-indigo-500 focus:ring-4 focus:ring-indigo-100 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500"
              >
                {LANGUAGES.map(({ code, label }) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            {live || broadcaster.state === 'stopping' ? (
              <button
                onClick={broadcaster.stop}
                disabled={busy}
                className="btn bg-red-600 text-white hover:bg-red-700"
              >
                {broadcaster.state === 'stopping' ? 'Stopping…' : 'Stop Broadcasting'}
              </button>
            ) : (
              <button
                onClick={() => {
                  setHeard('');
                  setPipelineError('');
                  broadcaster.start(sourceLanguage);
                }}
                disabled={busy || !connected}
                className="btn btn-primary"
              >
                {broadcaster.state === 'starting' ? 'Starting…' : 'Start Broadcasting'}
              </button>
            )}
          </div>

          <div className="mt-4">
            <AudioMeter analyser={broadcaster.analyser} onSilenceChange={setMicSilent} />
          </div>

          <p className="mt-2 text-sm text-slate-500" role="status">
            {!live && 'The microphone is off. Press Start Broadcasting and allow microphone access.'}
            {live && !connected && 'Connection lost — audio is paused until it comes back.'}
            {live && connected && micSilent && (
              <span className="text-amber-700">
                No sound detected. Check that the right microphone is selected and not muted.
              </span>
            )}
            {live && connected && !micSilent && (
              <>
                Microphone is working ·{' '}
                <span className="tabular-nums">{broadcaster.chunksSent}</span> audio chunks received
                by the server
              </>
            )}
          </p>

          {live && heard && (
            <p className="mt-3 rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-700" dir="auto">
              <span className="label mr-2">Heard</span>
              {heard}
            </p>
          )}

          {live && pipelineError && (
            <p className="mt-3 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800" role="alert">
              {pipelineError}
            </p>
          )}

          {broadcaster.error && (
            <p className="mt-3 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700" role="alert">
              {broadcaster.error}
            </p>
          )}
        </div>

        {/* ---------- Room & listeners ---------- */}
        <div className="mt-8 grid gap-10 sm:grid-cols-2">
          <div className="text-center">
            <p className="label">Room ID</p>
            <p className="room-id mt-2 pl-[0.3em]">{roomId}</p>

            <div className="mt-6 inline-block rounded-2xl border border-slate-200 bg-white p-4">
              <QRCodeSVG value={joinUrl} size={220} level="M" title={`Join room ${roomId}`} />
            </div>

            <p className="mt-4 text-sm text-slate-500">Scan to join, or open</p>
            <p className="mt-1 font-mono text-sm break-all text-slate-800">{joinUrl}</p>
            <button onClick={copyLink} className="btn btn-secondary mt-4 px-4 py-2 text-sm">
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </div>

          <div>
            <p className="label">Listeners joined</p>
            <p className="mt-2 text-7xl font-bold tabular-nums" aria-live="polite">
              {stats.count}
            </p>

            <ul className="mt-6 divide-y divide-slate-100 border-t border-slate-100">
              {LANGUAGES.map(({ code, label }) => (
                <li key={code} className="flex items-center justify-between py-3">
                  <span className="text-slate-600">{label}</span>
                  <span className="font-semibold tabular-nums">{stats.byLanguage[code] || 0}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>
    </main>
  );
}
