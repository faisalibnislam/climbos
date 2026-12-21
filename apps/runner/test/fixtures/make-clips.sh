#!/bin/sh
# Makes the video clips the tests use: clip.mp4, clip.mov and src/tiny-clip.ts. Run it on a Mac that has ffmpeg, then commit what it made.
# ffmpeg is only a tool for this script. climbOS itself never runs it.
set -eu
cd "$(dirname "$0")"

# One flat colour a second: sizes, then the colours.
colours() {
  size=$1; shift
  n=0; inputs=""
  for c in "$@"; do inputs="${inputs}color=$c:s=$size:r=10:d=1[c$n];"; n=$((n + 1)); done
  i=0; while [ $i -lt $n ]; do inputs="$inputs[c$i]"; i=$((i + 1)); done
  echo "${inputs}concat=n=$n:v=1[v]"
}
video="-c:v libx264 -preset veryslow -crf 28 -pix_fmt yuv420p -fflags +bitexact -flags:v +bitexact -map_metadata -1"

seven=$(colours 320x180 0xff0000 0x00ff00 0x0000ff 0xffff00 0x00ffff 0xff00ff 0xffffff)
for kind in mp4 mov; do
  # shellcheck disable=SC2086
  ffmpeg -v error -y -filter_complex "$seven;sine=frequency=440:duration=7[a]" -map "[v]" -map "[a]" $video -c:a aac -b:a 32k -flags:a +bitexact "clip.$kind"
done

tiny=$(mktemp -d)
# shellcheck disable=SC2086
ffmpeg -v error -y -filter_complex "$(colours 64x36 0xff0000 0x00ff00);sine=frequency=440:duration=1.9[a]" -map "[v]" -map "[a]" $video -c:a aac -b:a 16k -ac 1 -flags:a +bitexact -movflags +faststart "$tiny/tiny.mp4"
{
  echo "// Two seconds of video, 64 by 36 pixels: red, then green, with a tone. Made by test/fixtures/make-clips.sh."
  echo "// The helper's check and check-video.ts draw its frames, to prove that the browser here can read H.264 with AAC sound, as phones and editors save it."
  echo "export const TINY_CLIP = \"$(base64 < "$tiny/tiny.mp4" | tr -d '\n')\";"
} > ../../src/tiny-clip.ts
rm -r "$tiny"
ls -l clip.mp4 clip.mov ../../src/tiny-clip.ts
