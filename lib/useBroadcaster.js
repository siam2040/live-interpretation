'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { socket } from './socket';

// Audio format sent to the server: 16-bit mono PCM.
export const SAMPLE_RATE = 16000; // the standard rate for speech recognition
export const CHUNK_MS = 1500; // length of each chunk; lower = less delay, more messages

function describeMicError(err) {
  switch (err && err.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Microphone access was blocked. Allow the microphone for this site in your browser, then try again.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No microphone was found. Plug one in and try again.';
    case 'NotReadableError':
      return 'The microphone is being used by another app. Close it and try again.';
    default:
      return 'Could not start the microphone. Please try again.';
  }
}

/**
 * Captures the host's microphone and streams it to the server.
 *
 *   state:      idle | starting | live | stopping
 *   analyser:   AnalyserNode for the on-screen meter (null when not live)
 *   chunksSent: chunks the server has confirmed receiving
 */
export function useBroadcaster(roomId) {
  const [state, setState] = useState('idle');
  const [error, setError] = useState('');
  const [analyser, setAnalyser] = useState(null);
  const [chunksSent, setChunksSent] = useState(0);
  const [startedAt, setStartedAt] = useState(null);

  // Everything belonging to the current broadcast: { stream, ctx, worklet, sourceLanguage, seq }
  const session = useRef(null);
  const roomIdRef = useRef(roomId);
  useEffect(() => {
    roomIdRef.current = roomId;
  }, [roomId]);

  // Releases the microphone and audio graph.
  const teardown = useCallback(() => {
    const s = session.current;
    session.current = null;
    if (s) {
      s.worklet.port.onmessage = null;
      s.stream.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
      s.ctx.close().catch(() => {});
    }
    setAnalyser(null);
    setStartedAt(null);
    setState('idle');
  }, []);

  const start = useCallback(
    async (sourceLanguage) => {
      if (session.current || state !== 'idle') return;
      setError('');

      if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
        // Browsers only expose the microphone on https:// pages (and on localhost).
        setError(
          window.isSecureContext
            ? 'This browser cannot capture audio. Use a recent version of Chrome, Edge, Safari or Firefox.'
            : 'The microphone only works on a secure (https://) address.'
        );
        return;
      }

      setState('starting');
      let stream = null;
      let ctx = null;

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });

        // Ask the browser to run at 16 kHz. Some browsers refuse a rate that
        // differs from the microphone's; then use their default rate and let
        // the worklet downsample.
        let source;
        try {
          ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
          source = ctx.createMediaStreamSource(stream);
        } catch {
          if (ctx) ctx.close().catch(() => {});
          ctx = new AudioContext();
          source = ctx.createMediaStreamSource(stream);
        }

        await ctx.audioWorklet.addModule('/pcm-worklet.js');
        await ctx.resume();

        const meter = ctx.createAnalyser();
        meter.fftSize = 1024;
        source.connect(meter);

        const worklet = new AudioWorkletNode(ctx, 'pcm-chunker', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
          channelCountMode: 'explicit',
          processorOptions: { targetSampleRate: SAMPLE_RATE, chunkMs: CHUNK_MS },
        });
        source.connect(worklet);

        // Keeps the worklet running in every browser without playing the
        // microphone back through the speakers.
        const silent = ctx.createGain();
        silent.gain.value = 0;
        worklet.connect(silent).connect(ctx.destination);

        session.current = { stream, ctx, worklet, sourceLanguage, seq: 0 };

        // Tell the server (and through it the listeners) that we are live.
        const res = await socket.timeout(8000).emitWithAck('broadcast:start', { sourceLanguage });
        if (!res.ok) throw new Error('BROADCAST_REJECTED');
        if (!session.current) return; // stopped while we were waiting

        worklet.port.onmessage = ({ data }) => {
          const s = session.current;
          if (!s || data.type !== 'chunk') return;
          const seq = s.seq++;
          // While offline, drop the audio instead of queueing it: in live
          // interpretation, late audio is worse than a short gap.
          if (!socket.connected) return;
          socket.emit(
            'audio:chunk',
            {
              roomId: roomIdRef.current,
              sourceLanguage: s.sourceLanguage,
              seq,
              sampleRate: SAMPLE_RATE,
              data: data.pcm, // ArrayBuffer — Socket.io sends it as binary
            },
            (ack) => {
              if (ack && ack.ok) setChunksSent((n) => n + 1);
            }
          );
        };

        // Microphone unplugged or permission revoked mid-broadcast.
        stream.getAudioTracks()[0].onended = () => {
          if (socket.connected) socket.emit('broadcast:stop');
          teardown();
          setError('The microphone was disconnected. Broadcasting has stopped.');
        };

        setChunksSent(0);
        setAnalyser(meter);
        setStartedAt(Date.now());
        setState('live');
      } catch (err) {
        if (session.current) {
          teardown();
        } else {
          if (stream) stream.getTracks().forEach((track) => track.stop());
          if (ctx) ctx.close().catch(() => {});
          setState('idle');
        }
        const serverSide = err && (err.message === 'BROADCAST_REJECTED' || err.message === 'operation has timed out');
        setError(
          serverSide
            ? 'Could not reach the server to start broadcasting. Check your connection and try again.'
            : describeMicError(err)
        );
      }
    },
    [state, teardown]
  );

  const stop = useCallback(async () => {
    const s = session.current;
    if (!s || state !== 'live') return;
    setState('stopping');

    // Ask the worklet for the last partial chunk before shutting down.
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 500);
      const forward = s.worklet.port.onmessage;
      s.worklet.port.onmessage = (event) => {
        if (forward) forward(event);
        if (event.data.type === 'flushed') {
          clearTimeout(timer);
          resolve();
        }
      };
      s.worklet.port.postMessage('flush');
    });

    if (socket.connected) socket.emit('broadcast:stop');
    teardown();
  }, [state, teardown]);

  // Call after the socket reconnects so the server knows we are still live.
  const reannounce = useCallback(() => {
    const s = session.current;
    if (s && socket.connected) {
      socket.emit('broadcast:start', { sourceLanguage: s.sourceLanguage });
    }
  }, []);

  // Leaving the page releases the microphone.
  useEffect(
    () => () => {
      if (session.current) {
        if (socket.connected) socket.emit('broadcast:stop');
        teardown();
      }
    },
    [teardown]
  );

  return { state, error, analyser, chunksSent, startedAt, start, stop, reannounce };
}
