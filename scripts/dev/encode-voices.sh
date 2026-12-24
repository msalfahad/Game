#!/usr/bin/env bash
# Voice barks: studio WAVs (assets-staging/voices/<hero>-<line>.wav, 24 kHz
# 16-bit, both channels identical) -> the files the game ships
# (public/audio/voices/<hero>-<line>.mp3).
#
#   scripts/dev/encode-voices.sh            # needs ffmpeg with libmp3lame
#
# MP3 is the one compressed format every phone browser decodes (iOS Safari,
# Android Chrome, Firefox, Samsung Internet). Per clip:
#   - mono (left and right are the same signal, 40 dB apart at most),
#   - leading and trailing silence under -50 dB removed,
#   - clips of 5 s or more: pauses longer than 0.45 s shortened to 0.3 s
#     (no speech is cut; the three long lines without pauses stay as they are),
#   - 5 ms fade-in / 30 ms fade-out so the cut never clicks,
#   - 24 kHz VBR (LAME -q 5, about 40-50 kbit/s for speech).
set -euo pipefail
cd "$(dirname "$0")/../.."
src=assets-staging/voices
out=public/audio/voices
mkdir -p "$out"
total_in=0; total_out=0
for wav in "$src"/*.wav; do
  name=$(basename "$wav" .wav)
  dur=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$wav")
  trim="silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.01,areverse,silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.04,areverse"
  if awk "BEGIN{exit !($dur >= 5)}"; then
    trim="$trim,silenceremove=stop_periods=-1:stop_duration=0.45:stop_threshold=-45dB:stop_silence=0.3"
  fi
  tmp=$(mktemp --suffix=.wav)
  ffmpeg -v error -y -i "$wav" -ac 1 -af "$trim" "$tmp"
  d2=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$tmp")
  fo=$(awk "BEGIN{print ($d2 > 0.05) ? $d2 - 0.03 : 0}")
  ffmpeg -v error -y -i "$tmp" -af "afade=t=in:d=0.005,afade=t=out:st=$fo:d=0.03" -ar 24000 -ac 1 -c:a libmp3lame -q:a 5 -map_metadata -1 -id3v2_version 0 -write_xing 1 "$out/$name.mp3"
  rm -f "$tmp"
  a=$(stat -c %s "$wav"); b=$(stat -c %s "$out/$name.mp3")
  total_in=$((total_in + a)); total_out=$((total_out + b))
  printf '%-18s %6.2f s -> %5.2f s   %7d -> %6d bytes\n' "$name" "$dur" "$d2" "$a" "$b"
done
echo "total: $((total_in / 1024)) kB of WAV -> $((total_out / 1024)) kB of MP3 ($(ls "$out"/*.mp3 | wc -l) clips)"
