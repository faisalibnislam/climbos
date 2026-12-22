// How long a chosen video is, read in the browser from its header alone: the video is never copied into memory and never shown.

/** The length in seconds, or null when this browser can't tell within 5 seconds. */
export function videoLength(file: File, wait = 5000): Promise<number | null> {
  if (typeof document === "undefined") return Promise.resolve(null);
  return new Promise((done) => {
    const video = document.createElement("video"), at = URL.createObjectURL(file);
    const end = (seconds: number | null) => {
      clearTimeout(late);
      video.onloadedmetadata = video.onerror = null;
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(at);
      done(seconds);
    };
    const late = setTimeout(() => end(null), wait);
    video.preload = "metadata";
    video.muted = true;
    video.onloadedmetadata = () => end(Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null);
    video.onerror = () => end(null);
    video.src = at;
  });
}
