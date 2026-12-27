// The sound of a clip, packed as MP4 for the Mac app. The blocks of sound are made up: nothing here is decoded or played.
import { ALL_FORMATS, BlobSource, BufferTarget, EncodedAudioPacketSource, EncodedPacket, EncodedPacketSink, Input, Output, WebMOutputFormat } from "mediabunny";
import { expect, test } from "vitest";
import { soundOf } from "./sound";

/** Opus in WebM, 20 ms a block, as a browser packs a recording. */
async function webm(blocks: number): Promise<Blob> {
  const target = new BufferTarget(), output = new Output({ format: new WebMOutputFormat(), target }), source = new EncodedAudioPacketSource("opus");
  output.addAudioTrack(source);
  await output.start();
  for (let n = 0; n < blocks; n++) await source.add(new EncodedPacket(new Uint8Array(40).fill(n % 200), "key", n * 0.02, 0.02), n ? undefined : { decoderConfig: { codec: "opus", numberOfChannels: 1, sampleRate: 48_000 } });
  await output.finalize();
  return new Blob([target.buffer!], { type: "audio/webm" });
}
test("the same blocks come out as MP4, whole and in order", async () => {
  const sound = await soundOf(await webm(500));
  expect(sound!.type).toBe("audio/mp4"); expect(new TextDecoder().decode(new Uint8Array(await sound!.arrayBuffer()).subarray(4, 8))).toBe("ftyp");
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(sound!) }), track = (await input.getPrimaryAudioTrack())!, seen: number[] = [];
  for await (const p of new EncodedPacketSink(track).packets()) seen.push(p.data[0]!);
  expect(await track.getCodec()).toBe("opus"); expect(seen).toEqual(Array.from({ length: 500 }, (_, n) => n % 200));
});
test("something that is no clip is an error, which the caller takes as nothing heard", async () => { await expect(soundOf(new Blob(["not a clip"]))).rejects.toThrow(); });
