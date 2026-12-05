'use client';

import { useEffect, useRef } from 'react';

const BAR_COUNT = 56;
const SILENCE_LEVEL = 0.008; // below this the mic is picking up nothing
const SILENCE_AFTER_MS = 4000;

/**
 * Scrolling volume bars drawn from the microphone's AnalyserNode.
 * Draws straight to a canvas so React does not re-render 60 times a second.
 */
export default function AudioMeter({ analyser, onSilenceChange }) {
  const canvasRef = useRef(null);
  const silenceCallback = useRef(onSilenceChange);
  useEffect(() => {
    silenceCallback.current = onSilenceChange;
  }, [onSilenceChange]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const g = canvas.getContext('2d');
    const levels = new Array(BAR_COUNT).fill(0);

    function resize() {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(canvas.clientWidth * dpr);
      canvas.height = Math.round(canvas.clientHeight * dpr);
    }

    function draw() {
      const { width, height } = canvas;
      const slot = width / BAR_COUNT;
      const barWidth = Math.max(2, slot * 0.6);
      g.clearRect(0, 0, width, height);
      g.fillStyle = analyser ? '#4f46e5' : '#cbd5e1';
      for (let i = 0; i < BAR_COUNT; i++) {
        const barHeight = Math.max(barWidth, levels[i] * height * 0.92);
        g.beginPath();
        g.roundRect(i * slot + (slot - barWidth) / 2, (height - barHeight) / 2, barWidth, barHeight, barWidth / 2);
        g.fill();
      }
    }

    resize();
    draw();
    window.addEventListener('resize', resize);

    if (!analyser) {
      const redraw = () => draw();
      window.addEventListener('resize', redraw);
      return () => {
        window.removeEventListener('resize', resize);
        window.removeEventListener('resize', redraw);
      };
    }

    const samples = new Uint8Array(analyser.fftSize);
    let frame = 0;
    let raf = 0;
    let quietSince = null;
    let silent = false;

    function tick(now) {
      raf = requestAnimationFrame(tick);
      analyser.getByteTimeDomainData(samples);

      // Loudness of this instant (root mean square), 0..1.
      let sumSquares = 0;
      for (let i = 0; i < samples.length; i++) {
        const v = (samples[i] - 128) / 128;
        sumSquares += v * v;
      }
      const rms = Math.sqrt(sumSquares / samples.length);

      // Add a new bar every third frame so the bars scroll at a readable speed.
      if (frame++ % 3 === 0) {
        levels.shift();
        levels.push(Math.min(1, Math.pow(rms * 4, 0.7)));
      }
      draw();

      // Tell the page when the mic has been silent for a while.
      if (rms < SILENCE_LEVEL) {
        if (quietSince === null) quietSince = now;
        if (!silent && now - quietSince > SILENCE_AFTER_MS) {
          silent = true;
          silenceCallback.current?.(true);
        }
      } else {
        quietSince = null;
        if (silent) {
          silent = false;
          silenceCallback.current?.(false);
        }
      }
    }
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      silenceCallback.current?.(false);
    };
  }, [analyser]);

  return (
    <canvas
      ref={canvasRef}
      className="h-20 w-full rounded-xl bg-slate-50"
      role="img"
      aria-label={analyser ? 'Microphone volume, live' : 'Microphone volume, off'}
    />
  );
}
