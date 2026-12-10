// Audio decoders for what Safari's WebCodecs can't decode: FLAC (none at all) and Opus with more than
// two channels (5.1 and 7.1 films such as "your name."). Both use @wasm-audio-decoders, which decodes
// in a Web Worker, so the page's main thread stays free for scrolling and typing.
import { AudioSample, CustomAudioDecoder, registerDecoder } from 'mediabunny';
import { FLACDecoderWebWorker } from '@wasm-audio-decoders/flac';
import { OpusDecoderWebWorker } from 'opus-decoder';

// Opus and FLAC order 5.1 and 7.1 channels differently from Web Audio, which downmixes by position
// (L, R, C, LFE, then surrounds). Index i of each list is the decoder channel for Web Audio channel i.
const OPUS_TO_WEB_AUDIO = { 6: [0, 2, 1, 5, 3, 4], 8: [0, 2, 1, 7, 5, 6, 3, 4] };

// The channel layout from the Opus identification header (MKV CodecPrivate, "OpusHead").
function opusLayout(description) {
  const bytes = description && new Uint8Array(description.buffer ?? description, description.byteOffset ?? 0, description.byteLength);
  const channels = bytes?.[9] ?? 2;
  if (!bytes || bytes[18] === 0) return { channels, streamCount: 1, coupledStreamCount: channels - 1, channelMappingTable: channels === 1 ? [0] : [0, 1] };
  return { channels, streamCount: bytes[19], coupledStreamCount: bytes[20], channelMappingTable: [...bytes.subarray(21, 21 + channels)] };
}

// @ts-expect-error Each codec's subclass has the init() that mediabunny requires.
class WasmAudioDecoder extends CustomAudioDecoder {
  // The decoder's channels in Web Audio's order, e.g. OPUS_TO_WEB_AUDIO[6]; null keeps the decoder's order.
  order = null;

  async decode(packet) {
    const decoder = this.decoder;
    if (!decoder) return;
    let decoded;
    try {
      decoded = await decoder.decodeFrames([packet.data]);
    } catch (error) {
      // A worker freed by close() rejects the decodes still queued on it; those belong to no one now.
      if (decoder !== this.decoder) return;
      throw error;
    }
    if (decoder !== this.decoder) return;
    const { channelData, samplesDecoded, sampleRate } = decoded;
    if (!samplesDecoded) return;
    const order = this.order ?? channelData.map((_, index) => index);
    const planar = new Float32Array(samplesDecoded * order.length);
    order.forEach((source, index) => planar.set(channelData[source].subarray(0, samplesDecoded), index * samplesDecoded));
    this.onSample(new AudioSample({ data: planar, format: 'f32-planar', numberOfChannels: order.length, sampleRate, timestamp: packet.timestamp }));
  }

  async flush() {}

  async startWorker(decoder) {
    this.decoder = decoder;
    try {
      await decoder.ready;
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  // close() hands mediabunny the worker's free() promise, so the worker is gone before close resolves.
  close() {
    if (this.decoder) {
      const decoder = this.decoder;
      this.decoder = null;
      // A failed free() is reported nowhere, because no playback owns this worker any more.
      this.closing = decoder.free().catch(() => decoder.terminate?.());
    }
    return this.closing;
  }
}

class FlacDecoder extends WasmAudioDecoder {
  static supports(codec) {
    return codec === 'flac';
  }

  async init() {
    await this.startWorker(new FLACDecoderWebWorker());
  }
}

// Stereo and mono Opus stay on WebCodecs.
class MultichannelOpusDecoder extends WasmAudioDecoder {
  static supports(codec, config) {
    return codec === 'opus' && config.numberOfChannels > 2;
  }

  async init() {
    const { channels, ...layout } = opusLayout(this.config.description);
    this.order = OPUS_TO_WEB_AUDIO[channels];
    await this.startWorker(new OpusDecoderWebWorker({ channels, ...layout, preSkip: 0 }));
  }
}

export function registerFlacDecoder() {
  registerDecoder(FlacDecoder);
}

export function registerOpusDecoder() {
  registerDecoder(MultichannelOpusDecoder);
}
