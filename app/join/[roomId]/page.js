'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { socket } from '../../../lib/socket';
import { LANGUAGES } from '../../../lib/languages';
import { useInterpretationPlayer, useWakeLock } from '../../../lib/useInterpretationPlayer';

const LANGUAGE_KEY = 'interpretation:language';
const TEXT_SIZE_KEY = 'interpretation:text-size';
const DEFAULT_LANGUAGE = LANGUAGES[0].code;
const RTL_LANGUAGES = new Set(['ar']);

// Subtitle sizes for the A- / A+ buttons (full class names so Tailwind keeps them).
const TEXT_SIZES = ['text-xl', 'text-2xl', 'text-3xl', 'text-4xl', 'text-5xl'];
const DEFAULT_TEXT_SIZE = 1;

const controlButton =
  'inline-flex h-12 min-w-12 items-center justify-center rounded-xl border border-slate-700 bg-slate-900 px-3 text-base font-semibold text-white active:bg-slate-800 disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400';

export default function JoinRoomPage() {
  const params = useParams();
  const roomId = String(params.roomId || '').toUpperCase();

  // connecting | joined | reconnecting | not-found | closed
  const [status, setStatus] = useState('connecting');
  const [language, setLanguage] = useState(DEFAULT_LANGUAGE);
  // Whether the host is broadcasting right now, and in which language.
  const [broadcast, setBroadcast] = useState({ live: false, sourceLanguage: null });
  const [textSize, setTextSize] = useState(DEFAULT_TEXT_SIZE);

  // The latest choice, readable from socket callbacks without re-subscribing.
  const languageRef = useRef(DEFAULT_LANGUAGE);
  const lastLineRef = useRef(null);

  // Subtitles and the audio queue for the chosen language.
  const player = useInterpretationPlayer(language);
  const audioOn = player.audioState === 'on';

  // Keep the screen awake only while there is something to listen to.
  useWakeLock(audioOn && !player.muted && broadcast.live);

  useEffect(() => {
    // Restore this listener's language and text size from last time.
    try {
      const saved = localStorage.getItem(LANGUAGE_KEY);
      if (LANGUAGES.some((l) => l.code === saved)) {
        languageRef.current = saved;
        setLanguage(saved);
      }
      const size = parseInt(localStorage.getItem(TEXT_SIZE_KEY), 10);
      if (size >= 0 && size < TEXT_SIZES.length) setTextSize(size);
    } catch {
      /* storage unavailable — keep the defaults */
    }

    // Runs on first connect and on every automatic reconnect.
    function onConnect() {
      socket.emit('listener:join', { roomId, language: languageRef.current }, (res) => {
        if (res.ok) {
          setStatus('joined');
          setBroadcast(res.broadcast);
        } else {
          setStatus('not-found');
          socket.disconnect();
        }
      });
    }

    function onDisconnect(reason) {
      // "io client disconnect" means we closed it on purpose (room ended / not found).
      if (reason !== 'io client disconnect') setStatus('reconnecting');
    }

    function onClosed() {
      setStatus('closed');
      socket.disconnect();
    }

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('room:closed', onClosed);
    socket.on('broadcast:state', setBroadcast);
    socket.connect();

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('room:closed', onClosed);
      socket.off('broadcast:state', setBroadcast);
      socket.disconnect();
    };
  }, [roomId]);

  // Keep the newest subtitle in view.
  useEffect(() => {
    if (lastLineRef.current) lastLineRef.current.scrollIntoView({ block: 'end' });
  }, [player.lines, textSize]);

  function changeLanguage(event) {
    const next = event.target.value;
    languageRef.current = next;
    setLanguage(next);
    try {
      localStorage.setItem(LANGUAGE_KEY, next);
    } catch {
      /* ignore */
    }
    player.reset(); // drop subtitles and audio from the previous language
    // If we are offline right now, the choice is sent on the next reconnect.
    if (socket.connected) socket.emit('listener:language', { language: next });
  }

  function changeTextSize(step) {
    const next = Math.min(TEXT_SIZES.length - 1, Math.max(0, textSize + step));
    setTextSize(next);
    try {
      localStorage.setItem(TEXT_SIZE_KEY, String(next));
    } catch {
      /* ignore */
    }
  }

  // ---------- Event ended / not found ----------

  if (status === 'not-found' || status === 'closed') {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center bg-slate-950 px-6 text-center text-white">
        <p className="text-xs font-semibold tracking-widest text-slate-400 uppercase">Room ID</p>
        <p className="mt-2 font-mono text-4xl font-bold tracking-[0.3em]">{roomId}</p>
        <h1 className="mt-8 text-2xl font-bold">
          {status === 'closed' ? 'This event has ended' : 'Event not found'}
        </h1>
        <p className="mt-2 max-w-xs text-slate-400">
          {status === 'closed'
            ? 'The host has closed this event.'
            : 'Check the Room ID with the host, or scan the QR code again.'}
        </p>
        <Link href="/join" className={`${controlButton} mt-8 px-6`}>
          Enter another Room ID
        </Link>
      </main>
    );
  }

  // ---------- Listening screen ----------

  const joined = status === 'joined';
  const speakerLanguage = LANGUAGES.find((l) => l.code === broadcast.sourceLanguage)?.label;

  let statusText = 'Connecting…';
  if (status === 'reconnecting') statusText = 'Reconnecting…';
  else if (joined && broadcast.live) statusText = speakerLanguage ? `Live · speaker in ${speakerLanguage}` : 'Live';
  else if (joined) statusText = 'Waiting for the speaker';

  const dotColor = !joined ? 'bg-amber-400' : broadcast.live ? 'bg-emerald-400' : 'bg-slate-500';

  return (
    <main className="flex h-dvh flex-col bg-slate-950 text-white">
      {/* Top bar: room, status, language */}
      <header className="border-b border-slate-800 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="font-mono text-lg font-bold tracking-[0.2em]">{roomId}</p>
            <p className="flex items-center gap-2 truncate text-sm text-slate-400" role="status">
              <span className={`h-2 w-2 shrink-0 rounded-full ${dotColor}`} />
              {statusText}
            </p>
          </div>

          <div className="shrink-0">
            <label htmlFor="language" className="sr-only">
              Listening language
            </label>
            <select
              id="language"
              value={language}
              onChange={changeLanguage}
              className="h-12 rounded-xl border border-slate-700 bg-slate-900 px-3 text-base text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
            >
              {LANGUAGES.map(({ code, label }) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </header>

      {/* Subtitles: the newest line is bright, earlier lines are dimmed */}
      <section
        className="flex-1 overflow-y-auto overscroll-contain px-5"
        aria-label="Live subtitles"
        aria-live="polite"
        lang={language}
        dir={RTL_LANGUAGES.has(language) ? 'rtl' : 'ltr'}
      >
        <div
          className={`mx-auto flex min-h-full max-w-2xl flex-col justify-end gap-4 py-6 leading-snug font-medium ${TEXT_SIZES[textSize]}`}
        >
          {player.lines.length === 0 ? (
            <p className="text-slate-500" lang="en" dir="ltr">
              {broadcast.live
                ? 'Subtitles will appear here as the speaker talks.'
                : 'Subtitles will appear here when the speaker starts.'}
            </p>
          ) : (
            player.lines.map((line, i) => {
              const newest = i === player.lines.length - 1;
              return (
                <p
                  key={line.segment}
                  ref={newest ? lastLineRef : null}
                  className={newest ? 'text-white' : 'text-slate-500'}
                >
                  {line.text}
                </p>
              );
            })
          )}
        </div>
      </section>

      {/* Bottom bar: audio controls, within thumb reach */}
      <footer className="border-t border-slate-800 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {joined && broadcast.live && language === broadcast.sourceLanguage && (
          <p className="mx-auto mb-2 max-w-2xl text-sm text-amber-300" role="status">
            The speaker is talking in {speakerLanguage}, the language you chose, so there is no
            interpretation audio, only subtitles. Choose another language to hear it interpreted.
          </p>
        )}
        {audioOn && player.voiceMissing && language !== broadcast.sourceLanguage && (
          <p className="mx-auto mb-2 max-w-2xl text-sm text-amber-300" role="status">
            This phone has no {LANGUAGES.find((l) => l.code === language)?.label} voice, so this language is
            subtitles only.
          </p>
        )}
        <div className="mx-auto flex max-w-2xl items-center gap-2">
          {audioOn ? (
            <>
              <button
                onClick={player.toggleMute}
                aria-pressed={player.muted}
                className={`${controlButton} w-24 ${player.muted ? 'border-amber-500 text-amber-300' : ''}`}
              >
                {player.muted ? 'Unmute' : 'Mute'}
              </button>
              <label htmlFor="volume" className="sr-only">
                Volume
              </label>
              <input
                id="volume"
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={player.volume}
                onChange={(e) => player.changeVolume(parseFloat(e.target.value))}
                disabled={player.muted}
                className="h-12 min-w-0 flex-1 accent-indigo-400 disabled:opacity-40"
              />
            </>
          ) : (
            <button
              onClick={player.startAudio}
              className="inline-flex h-12 min-w-0 flex-1 items-center justify-center rounded-xl bg-indigo-500 px-4 text-base font-semibold text-white active:bg-indigo-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
            >
              {player.audioState === 'paused' ? 'Tap to Resume Audio' : 'Tap to Start Audio'}
            </button>
          )}

          <button
            onClick={() => changeTextSize(-1)}
            disabled={textSize === 0}
            aria-label="Smaller subtitles"
            className={`${controlButton} text-sm`}
          >
            A−
          </button>
          <button
            onClick={() => changeTextSize(1)}
            disabled={textSize === TEXT_SIZES.length - 1}
            aria-label="Larger subtitles"
            className={`${controlButton} text-lg`}
          >
            A+
          </button>
        </div>
      </footer>
    </main>
  );
}
