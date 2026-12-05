/**
 * Runs on the browser's audio thread. Takes microphone audio, converts it to
 * 16-bit mono PCM at the target sample rate, and posts it to the page in
 * fixed-length chunks. Every chunk is plain PCM, so each one can be used on
 * its own by speech-to-text / translation later (unlike MediaRecorder chunks,
 * where only the first one carries the file header).
 */
class PcmChunker extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { targetSampleRate, chunkMs } = options.processorOptions;

    // `sampleRate` is a global here: the rate the browser is really running at.
    this.ratio = Math.max(1, sampleRate / targetSampleRate);
    this.chunkSamples = Math.round((targetSampleRate * chunkMs) / 1000);
    this.buffer = new Int16Array(this.chunkSamples);
    this.filled = 0;

    // Downsampler state (averages input samples into each output sample).
    this.sum = 0;
    this.sumCount = 0;
    this.position = 0;

    this.finished = false;
    this.port.onmessage = (event) => {
      if (event.data === 'flush') {
        this.postChunk(); // send whatever is left when the host presses Stop
        this.finished = true;
        this.port.postMessage({ type: 'flushed' });
      }
    };
  }

  postChunk() {
    if (this.filled === 0) return;
    const pcm = this.buffer.slice(0, this.filled).buffer;
    this.port.postMessage({ type: 'chunk', pcm }, [pcm]);
    this.filled = 0;
  }

  process(inputs) {
    if (this.finished) return false;
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;

    for (let i = 0; i < channel.length; i++) {
      this.sum += channel[i];
      this.sumCount += 1;
      this.position += 1;

      if (this.position >= this.ratio) {
        this.position -= this.ratio;
        const sample = Math.max(-1, Math.min(1, this.sum / this.sumCount));
        this.buffer[this.filled++] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
        this.sum = 0;
        this.sumCount = 0;
        if (this.filled === this.chunkSamples) this.postChunk();
      }
    }
    return true;
  }
}

registerProcessor('pcm-chunker', PcmChunker);
