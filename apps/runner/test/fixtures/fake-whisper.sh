#!/bin/sh
# Stands in for whisper-cli: checks how it is called, then writes the captions the model file holds. A model that says "sleep" never finishes.
model=""; wav=""; out=""
while [ $# -gt 0 ]; do case "$1" in -m) model=$2; shift;; -f) wav=$2; shift;; -of) out=$2; shift;; esac; shift; done
[ "$(head -c 4 "$wav")" = "RIFF" ] || exit 3
pwd > "$model.folder"
if [ "$(head -c 5 "$model")" = "sleep" ]; then exec sleep 30; fi
[ "$(head -c 4 "$model")" = "fail" ] && exit 4
cat "$model" > "$out.srt"
