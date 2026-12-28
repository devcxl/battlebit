import workletUrl from './worklets/voice-capture-worklet.js?url';

export const VOICE_CAPTURE_WORKLET_URL = workletUrl;
export const CAPTURE_FRAME_SIZE = 960;

export interface CaptureHandle {
  stop(): void;
  mode: 'audioworklet' | 'scriptprocessor';
}

interface AudioNodeLike {
  connect(destination: unknown): unknown;
  disconnect?(): void;
}

interface CaptureContextLike {
  readonly destination: unknown;
  readonly sampleRate?: number;
  audioWorklet?: {
    addModule(url: string): Promise<void>;
  };
  createMediaStreamSource(stream: unknown): AudioNodeLike;
  createScriptProcessor?(bufferSize: number, inputs: number, outputs: number): ScriptProcessorLike;
}

interface ScriptProcessorLike extends AudioNodeLike {
  onaudioprocess: ((event: { inputBuffer: { getChannelData(channel: number): Float32Array } }) => void) | null;
}

interface WorkletNodeLike extends AudioNodeLike {
  port: {
    onmessage: ((event: { data: unknown }) => void) | null;
    postMessage?(message: unknown): void;
  };
}

export interface AudioCaptureOptions {
  context: unknown;
  stream: unknown;
  onFrame: (frame: Float32Array) => void;
  onError?: (err: Error) => void;
  workletUrl?: string;
  frameSize?: number;
}

/**
 * Starts microphone capture on a 48kHz mono AudioContext. Prefers AudioWorklet
 * (custom 20ms frame worklet) and falls back to ScriptProcessor when
 * AudioWorklet is missing or fails to load.
 */
export async function startAudioCapture(options: AudioCaptureOptions): Promise<CaptureHandle> {
  const ctx = options.context as CaptureContextLike;
  const frameSize = options.frameSize ?? CAPTURE_FRAME_SIZE;
  const source = ctx.createMediaStreamSource(options.stream);

  const WorkletNodeCtor = (globalThis as unknown as { AudioWorkletNode?: new (...args: unknown[]) => WorkletNodeLike })
    .AudioWorkletNode;
  if (ctx.audioWorklet && typeof WorkletNodeCtor === 'function') {
    try {
      await ctx.audioWorklet.addModule(options.workletUrl ?? VOICE_CAPTURE_WORKLET_URL);
      const node = new WorkletNodeCtor(ctx, 'battlebit-voice-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: 'explicit',
        processorOptions: { frameSize },
      });
      node.port.onmessage = (event) => {
        const data = event.data;
        if (data instanceof Float32Array) {
          options.onFrame(data);
        }
      };
      source.connect(node);
      node.connect(ctx.destination);
      return {
        mode: 'audioworklet',
        stop: () => {
          try {
            node.port.onmessage = null;
            source.disconnect?.();
            node.disconnect?.();
          } catch {
            // Already disconnected.
          }
        },
      };
    } catch (err) {
      options.onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  if (!ctx.createScriptProcessor) {
    throw new Error('AudioWorklet 与 ScriptProcessor 均不可用，无法采集麦克风');
  }
  const processor = ctx.createScriptProcessor(4096, 1, 1);
  let pending = new Float32Array(frameSize);
  let filled = 0;
  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    for (let i = 0; i < input.length; i++) {
      pending[filled++] = input[i];
      if (filled >= frameSize) {
        const frame = pending;
        pending = new Float32Array(frameSize);
        filled = 0;
        options.onFrame(frame);
      }
    }
  };
  source.connect(processor);
  // ScriptProcessor requires a connected output to be pulled; it outputs silence.
  processor.connect(ctx.destination);
  return {
    mode: 'scriptprocessor',
    stop: () => {
      processor.onaudioprocess = null;
      try {
        source.disconnect?.();
        processor.disconnect?.();
      } catch {
        // Already disconnected.
      }
    },
  };
}
