#!/usr/bin/env bash
# Wall-clock benchmark of image generation through `agy -p` (Antigravity CLI, Google login).
# One image per call, lean prompt (image-generator subagent, no copy step).
# Usage: ./bench-agy.sh   -> results-agy.tsv, out/agy-*.{jpg,png}, logs/agy-*.jsonl
set -uo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="$DIR/out"
LOGS="$DIR/logs"
RES="$DIR/results-agy.tsv"
BRAIN="$HOME/.gemini/antigravity-cli/brain"
mkdir -p "$OUT" "$LOGS"

LEAN='Invoke the image-generator subagent exactly once to generate one image. Do not run shell commands, do not copy or convert the result. When the image exists, reply with only the absolute path of the generated file. Image: '
SPRITE_TAIL='Transparent background with a real alpha channel, no ground shadow, no text, portrait 2:3 composition.'

# Prefix every stdin line with a wall-clock timestamp.
stamp() {
  python3 -u -c 'import sys, time
for line in sys.stdin:
    sys.stdout.write(f"{time.time():.3f}\t{line}")'
}

# Print "width height format/mode transparent_fraction bytes" for an image file.
image_stats() {
  python3 - "$1" <<'PY'
import os, sys
from PIL import Image
path = sys.argv[1]
im = Image.open(path)
frac = "-"
if im.mode == "RGBA":
    hist = im.getchannel("A").histogram()
    frac = f"{sum(hist[:10]) / (im.width * im.height):.2f}"
print(im.width, im.height, f"{im.format}/{im.mode}", frac, os.path.getsize(path))
PY
}

# gen <name> <spec>
gen() {
  local name="$1" spec="$2"
  local log="$LOGS/agy-$name.jsonl" start end wall rc conv src stats usage ext
  start=$(date +%s.%N)
  # The login lives in the desktop keyring; agy skips the keyring when it sees an SSH session.
  env -u SSH_CONNECTION timeout 420 agy -p "$LEAN$spec" --output-format stream-json \
    --print-timeout 400s --mode accept-edits < /dev/null 2> "$LOGS/agy-$name.err" | stamp > "$log"
  rc=${PIPESTATUS[0]}
  end=$(date +%s.%N)
  wall=$(echo "$end - $start" | bc)
  conv=$(cut -f2- "$log" | jq -r 'select(.event=="init") | .conversation_id' 2>/dev/null | head -1)
  src=$(find "$BRAIN/$conv" -maxdepth 1 -type f \( -name '*.jpg' -o -name '*.jpeg' -o -name '*.png' -o -name '*.webp' \) \
    -newermt "@${start%.*}" -printf '%T@ %p\n' 2>/dev/null | sort -rn | head -1 | cut -d' ' -f2-)
  stats="- - - - -"
  if [ -n "$src" ] && [ -f "$src" ]; then
    ext="${src##*.}"
    cp "$src" "$OUT/agy-$name.$ext"
    stats=$(image_stats "$OUT/agy-$name.$ext")
  fi
  usage=$(cut -f2- "$log" | jq -r 'select(.event=="result") | "\(.result.usage.input_tokens // .usage.input_tokens) \(.result.usage.cache_read_tokens // .usage.cache_read_tokens) \(.result.usage.output_tokens // .usage.output_tokens)"' 2>/dev/null | head -1)
  printf '%s\t%s\t%.1f\t%s\t%s\n' "$name" "$rc" "$wall" "${stats// /$'\t'}" "${usage:-- - -}" >> "$RES"
  echo "[$(date +%H:%M:%S)] agy $name rc=$rc wall=${wall}s"
}

# Path of the first sprite, whatever extension the generator produced.
ref_path() { find "$OUT" -maxdepth 1 -name 'agy-sprite-1.*' | head -1; }

printf 'name\trc\twall_s\twidth\theight\tformat\ttransparent\tbytes\ttokens_in_cached_out\n' > "$RES"

gen bg-1 'anime-style visual novel background, a small provincial railway station platform on a snowy winter morning, soft blue light, no people, wide 16:9 landscape composition.'
gen bg-2 'anime-style visual novel background, a cozy cluttered kitchen in an old apartment at night, a single warm lamp over the table, no people, wide 16:9 landscape composition.'
gen sprite-1 "anime-style visual novel character sprite, full body, standing, facing the viewer: a woman in her late twenties with short chestnut hair, a dark blue tram driver uniform jacket with brass buttons, a calm neutral expression, arms relaxed. $SPRITE_TAIL"
gen sprite-2 'anime-style visual novel character sprite, full body, standing, facing the viewer: an elderly man with a grey moustache, a worn brown coat and a flat cap, a kind tired smile. Solid flat pure green #00FF00 background for chroma keying, no ground shadow, no text, portrait 2:3 composition.'

REF="$(ref_path)"
REF_HEAD="Use the image file $REF as the character reference. Draw the same woman: identical face, hair, uniform and art style. "
gen variant-1 "${REF_HEAD}Change only the pose and expression: she is startled, eyes wide, one hand raised to her mouth. Full body. $SPRITE_TAIL"
gen variant-2 "${REF_HEAD}Change only the pose and expression: she is laughing warmly, eyes closed, hands on her hips. Full body. $SPRITE_TAIL"
gen sheet-1 "${REF_HEAD}Draw an expression sheet: a clean 3 by 2 grid of six waist-up portraits, one expression per cell: neutral, happy, angry, sad, surprised, embarrassed. Equal cell sizes, plain white background, thin gaps between cells, no text or labels, landscape 3:2 composition."

# Three generations at once: does parallel pre-production scale?
par_start=$(date +%s.%N)
gen par-bg 'anime-style visual novel background, an abandoned amusement park at sunset, a rusty ferris wheel, long shadows, no people, wide 16:9 landscape composition.' &
gen par-sprite "anime-style visual novel character sprite, full body, standing, facing the viewer: a teenage boy courier with a bicycle helmet and a yellow rain jacket, a cheeky grin. $SPRITE_TAIL" &
gen par-variant "${REF_HEAD}Change only the pose and expression: she is angry, frowning, arms crossed. Full body. $SPRITE_TAIL" &
wait
par_end=$(date +%s.%N)
printf 'parallel-3-total\t-\t%.1f\t-\t-\t-\t-\t-\t-\n' "$(echo "$par_end - $par_start" | bc)" >> "$RES"
echo "[$(date +%H:%M:%S)] agy done"
