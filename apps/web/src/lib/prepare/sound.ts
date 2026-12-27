// The sound of a clip by itself, as MP4. The Mac app listens with Apple's own frameworks, and those don't open WebM. Nothing is encoded again: the same blocks of sound are only packed anew.
/** Null when the clip has no sound. */
export async function soundOf(clip: Blob): Promise<Blob | null> {
  const { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output } = await import("mediabunny");
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(clip) });
  try {
    if (!(await input.getPrimaryAudioTrack())) return null;
    const target = new BufferTarget(), work = await Conversion.init({ input, output: new Output({ format: new Mp4OutputFormat(), target }), video: { discard: true }, tags: {}, showWarnings: false });
    if (work.utilizedTracks.length !== 1) return null;
    await work.execute();
    return new Blob([target.buffer!], { type: "audio/mp4" });
  } finally { input.dispose(); }
}
