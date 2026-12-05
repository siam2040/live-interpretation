'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { socket } from './socket';
import { AudioQueue } from './audio-queue';
import { SpeechQueue } from './speech-queue';

const MAX_LINES = 30; // subtitle lines kept for scrolling back
const VOLUME_KEY = 'interpretation:volume';

/**
 * Listener side of the interpretation: subtitle lines plus the audio queue.
 *
 *   lines       [{ segment, text }] oldest first
 *   audioState  'off' (not started) | 'on' | 'paused' (browser stopped it; tap to resume)
 *   voiceMissing  true when the phone has no voice for the chosen language
 *                 (only with TTS_PROVIDER=browser; subtitles still work)
 *
 * `language` is the listener's chosen language code, used to pick the phone's voice.
 */
export function useInterpretationPlayer(language) {
  const [lines, setLines] = useState([]);
  const [audioState, setAudioState] = useState('off');
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(0.8);
  const [voiceMissing, setVoiceMissing] = useState(false);
  const queueRef = useRef(null);
  const speechRef = useRef(null);
  const languageRef = useRef(language);
  languageRef.current = language;

  useEffect(() => {
    const queue = new AudioQueue(setAudioState);
    queueRef.current = queue;
    const speech = new SpeechQueue(setVoiceMissing);
    speechRef.current = speech;

    // Restore the volume chosen last time.
    try {
      const saved = parseFloat(localStorage.getItem(VOLUME_KEY));
      if (saved >= 0 && saved <= 1) {
        queue.setVolume(saved);
        speech.setVolume(saved);
        setVolume(saved);
      }
    } catch {
      /* storage unavailable */
    }

    function onText({ segment, text, speak }) {
      setLines((prev) => [...prev.filter((l) => l.segment !== segment), { segment, text }].slice(-MAX_LINES));
      if (speak) speech.say(text, languageRef.current); // the phone reads it aloud
    }
    const onAudio = ({ audio }) => queue.enqueue(audio);

    // Coming back from another app or a locked screen: skip what was missed
    // and carry on from the live point.
    function onVisibility() {
      if (document.visibilityState === 'visible') {
        queue.catchUp();
        speech.catchUp();
        queue.tryResume();
      }
    }

    socket.on('interp:text', onText);
    socket.on('interp:audio', onAudio);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      socket.off('interp:text', onText);
      socket.off('interp:audio', onAudio);
      document.removeEventListener('visibilitychange', onVisibility);
      queue.destroy();
      speech.destroy();
    };
  }, []);

  // Must be called from a tap (browser autoplay rules).
  const startAudio = useCallback(async () => {
    speechRef.current.unlock(); // must run inside the tap, before any await
    try {
      await queueRef.current.start();
    } catch {
      setAudioState('off');
    }
  }, []);

  const toggleMute = useCallback(() => {
    setMuted((was) => {
      queueRef.current.setMuted(!was);
      speechRef.current.setMuted(!was);
      return !was;
    });
  }, []);

  const changeVolume = useCallback((value) => {
    queueRef.current.setVolume(value);
    speechRef.current.setVolume(value);
    setVolume(value);
    try {
      localStorage.setItem(VOLUME_KEY, String(value));
    } catch {
      /* ignore */
    }
  }, []);

  // Clears subtitles and audio (used when the listener switches language).
  const reset = useCallback(() => {
    setLines([]);
    setVoiceMissing(false);
    queueRef.current.clear();
    speechRef.current.clear();
  }, []);

  return { lines, audioState, muted, volume, voiceMissing, startAudio, toggleMute, changeVolume, reset };
}

/**
 * Keeps the phone's screen from locking while `active` is true. A locked
 * phone stops the audio, so this is on only while interpretation is playing.
 */
export function useWakeLock(active) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let lock = null;
    let cancelled = false;

    async function acquire() {
      try {
        const next = await navigator.wakeLock.request('screen');
        if (cancelled) next.release().catch(() => {});
        else lock = next;
      } catch {
        /* refused (e.g. battery saver) — audio still works while the screen is on */
      }
    }
    // The browser drops the lock whenever the page is hidden; take it again on return.
    function onVisibility() {
      if (document.visibilityState === 'visible') acquire();
    }

    acquire();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (lock) lock.release().catch(() => {});
    };
  }, [active]);
}
