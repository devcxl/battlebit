// AudioWorkletProcessor: mixes input to mono 48kHz PCM and posts 20ms frames
// (default 960 samples) to the main thread. Writes silence to its output so the
// node stays pull-active without feeding the microphone back to speakers.
class BattlebitVoiceCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.frameSize = opts.frameSize || 960;
    this.buffer = new Float32Array(this.frameSize);
    this.filled = 0;
    this.port.onmessage = (event) => {
      if (event.data && event.data.type === 'flush' && this.filled > 0) {
        const partial = this.buffer.slice(0, this.filled);
        this.port.postMessage(partial, [partial.buffer]);
        this.buffer = new Float32Array(this.frameSize);
        this.filled = 0;
      }
    };
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (output) {
      for (let c = 0; c < output.length; c++) output[c].fill(0);
    }
    if (!input || input.length === 0 || !input[0]) return true;
    const frames = input[0].length;
    const channels = input.length;
    for (let i = 0; i < frames; i++) {
      let sample = 0;
      for (let c = 0; c < channels; c++) {
        const channel = input[c];
        if (channel) sample += channel[i] || 0;
      }
      sample /= channels;
      this.buffer[this.filled++] = sample;
      if (this.filled >= this.frameSize) {
        const frame = this.buffer;
        this.buffer = new Float32Array(this.frameSize);
        this.filled = 0;
        this.port.postMessage(frame, [frame.buffer]);
      }
    }
    return true;
  }
}

registerProcessor('battlebit-voice-capture', BattlebitVoiceCaptureProcessor);
