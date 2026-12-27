// Small clips for tests, put together without an encoder: real containers whose packets hold no picture and no sound. Only their times are ever read.
import { BufferTarget, EncodedAudioPacketSource, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output, WebMOutputFormat } from "mediabunny";

export async function clip(seconds: number, kind: "video/mp4" | "video/webm" | "audio/webm"): Promise<Uint8Array> {
  const target = new BufferTarget(), out = new Output({ format: kind === "video/mp4" ? new Mp4OutputFormat() : new WebMOutputFormat(), target }), film = kind.startsWith("video/");
  const video = film ? new EncodedVideoPacketSource("vp9") : null, sound = new EncodedAudioPacketSource("opus");
  if (video) out.addVideoTrack(video);
  out.addAudioTrack(sound);
  await out.start();
  const every = Math.min(1, seconds);
  for (let at = 0, n = 0; at < seconds - 1e-6; at += every, n++) {
    const long = Math.min(every, seconds - at);
    await video?.add(new EncodedPacket(new Uint8Array([0x82, 0x49, 0x83, 0x42, 0, 0, 0, 0]), "key", at, long), n ? undefined : { decoderConfig: { codec: "vp09.00.10.08", codedWidth: 480, codedHeight: 854 } });
    await sound.add(new EncodedPacket(new Uint8Array([0xfc, 0xff, 0xfe]), "key", at, long), n ? undefined : { decoderConfig: { codec: "opus", numberOfChannels: 1, sampleRate: 48_000 } });
  }
  await out.finalize();
  return new Uint8Array(target.buffer!);
}
