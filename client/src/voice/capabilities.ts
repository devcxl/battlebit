export interface CodecProbeResult {
  supported: boolean;
  encoderSupported: boolean;
  decoderSupported: boolean;
  reason: string | null;
  config: {
    codec: string;
    sampleRate: number;
    numberOfChannels: number;
    bitrate: number;
  };
}

interface AudioEncoderLike {
  isConfigSupported?: (config: unknown) => Promise<{ supported?: boolean }>;
}

interface AudioDecoderLike {
  isConfigSupported?: (config: unknown) => Promise<{ supported?: boolean }>;
}

interface WebCodecsEnv {
  AudioEncoder?: unknown;
  AudioDecoder?: unknown;
}

/**
 * Runtime probe for WebCodecs Opus. Missing AudioEncoder/AudioDecoder or an
 * unsupported `opus` config disables voice entirely (no WebRTC fallback).
 */
export async function probeWebCodecsOpus(
  env: WebCodecsEnv = globalThis as unknown as WebCodecsEnv,
  bitrate = 28000,
): Promise<CodecProbeResult> {
  const config = {
    codec: 'opus',
    sampleRate: 48000,
    numberOfChannels: 1,
    bitrate,
  };
  const encoderCtor = env.AudioEncoder;
  const decoderCtor = env.AudioDecoder;
  if (typeof encoderCtor !== 'function' || typeof decoderCtor !== 'function') {
    return {
      supported: false,
      encoderSupported: false,
      decoderSupported: false,
      reason: '浏览器缺少 WebCodecs AudioEncoder/AudioDecoder，语音已禁用',
      config,
    };
  }
  const Encoder = encoderCtor as AudioEncoderLike;
  const Decoder = decoderCtor as AudioDecoderLike;
  let encoderSupported = false;
  let decoderSupported = false;
  try {
    if (typeof Encoder.isConfigSupported !== 'function' || typeof Decoder.isConfigSupported !== 'function') {
      return {
        supported: false,
        encoderSupported: false,
        decoderSupported: false,
        reason: '浏览器不支持检测 WebCodecs Opus 配置，语音已禁用',
        config,
      };
    }
    const [encoderResult, decoderResult] = await Promise.all([
      Encoder.isConfigSupported(config),
      Decoder.isConfigSupported({
        codec: 'opus',
        sampleRate: 48000,
        numberOfChannels: 1,
      }),
    ]);
    encoderSupported = encoderResult?.supported === true;
    decoderSupported = decoderResult?.supported === true;
  } catch (err) {
    return {
      supported: false,
      encoderSupported: false,
      decoderSupported: false,
      reason: `WebCodecs Opus 探测失败：${err instanceof Error ? err.message : String(err)}`,
      config,
    };
  }
  if (!encoderSupported || !decoderSupported) {
    return {
      supported: false,
      encoderSupported,
      decoderSupported,
      reason: '当前浏览器不支持 WebCodecs Opus 编码或解码，语音已禁用',
      config,
    };
  }
  return {
    supported: true,
    encoderSupported: true,
    decoderSupported: true,
    reason: null,
    config,
  };
}
