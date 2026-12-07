// FLAC audio for mediabunny. Safari's WebCodecs has no FLAC decoder and mediabunny ships
// none, so this decodes MKV FLAC frames with libFLAC (WebAssembly, @wasm-audio-decoders/flac).
import { AudioSample, CustomAudioDecoder, registerDecoder } from 'mediabunny';
import { FLACDecoder } from '@wasm-audio-decoders/flac';

class FlacDecoder extends CustomAudioDecoder {
  static supports(codec) {
    return codec === 'flac';
  }

  async init() {
    this.decoder = new FLACDecoder();
    await this.decoder.ready;
  }

  // Each Matroska FLAC block is one FLAC frame.
  async decode(packet) {
    const { channelData, samplesDecoded, sampleRate } = await this.decoder.decodeFrames([packet.data]);
    if (!samplesDecoded) return;
    const planar = new Float32Array(samplesDecoded * channelData.length);
    channelData.forEach((channel, index) => planar.set(channel.subarray(0, samplesDecoded), index * samplesDecoded));
    this.onSample(new AudioSample({
      data: planar,
      format: 'f32-planar',
      numberOfChannels: channelData.length,
      sampleRate,
      timestamp: packet.timestamp,
    }));
  }

  async flush() {}

  close() {
    this.decoder?.free();
  }
}

export function registerFlacDecoder() {
  registerDecoder(FlacDecoder);
}
