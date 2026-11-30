#!/usr/bin/env bash
# Wall-clock benchmark of image generation through `codex exec` with a ChatGPT login.
# One image per call, lean prompt (no skill read, no copy step).
# Usage: ./bench-codex.sh   -> results-codex.tsv, out/*.png, logs/*.jsonl
set -uo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="$DIR/out"
LOGS="$DIR/logs"
RES="$DIR/results-codex.tsv"
GEN_HOME="${CODEX_HOME:-$HOME/.codex}/generated_images"
mkdir -p "$OUT" "$LOGS"

LEAN='Generate exactly one image with your built-in image generation tool. Do not read skill files, do not run shell commands, do not copy or post-process the result. When the image exists, reply with only the word DONE. Image: '
SPRITE_TAIL='Transparent background with a real alpha channel, no ground shadow, no text, portrait 2:3 composition.'
REF_HEAD='Image 1 is the character reference. Draw the same woman: identical face, hair, uniform and art style. '

# Prefix every stdin line with a wall-clock timestamp.
stamp() {
  python3 -u -c 'import sys, time
for line in sys.stdin:
    sys.stdout.write(f"{time.time():.3f}\t{line}")'
}

# Print "width height mode transparent_fraction bytes" for a PNG.
image_stats() {
  python3 - "$1" <<'PY'
import os, sys
from PIL import Image
path = sys.argv[1]
im = Image.open(path)
frac = "-"
if im.mode == "RGBA":
    alpha = im.getchannel("A")
    hist = alpha.histogram()
    frac = f"{sum(hist[:10]) / (im.width * im.height):.2f}"
print(im.width, im.height, im.mode, frac, os.path.getsize(path))
PY
}

# gen <name> <spec> [reference.png]
gen() {
  local name="$1" spec="$2" ref="${3:-}"
  local log="$LOGS/$name.jsonl" start end wall rc thread src stats usage
  local -a args=(exec --skip-git-repo-check --sandbox read-only --json -C "$DIR" "$LEAN$spec")
  if [ -n "$ref" ]; then args+=(-i "$ref"); fi
  start=$(date +%s.%N)
  timeout 420 codex "${args[@]}" < /dev/null 2> "$LOGS/$name.err" | stamp > "$log"
  rc=${PIPESTATUS[0]}
  end=$(date +%s.%N)
  wall=$(echo "$end - $start" | bc)
  thread=$(cut -f2- "$log" | jq -r 'select(.type=="thread.started") | .thread_id' 2>/dev/null | head -1)
  src=$(find "$GEN_HOME/$thread" -name '*.png' -newermt "@${start%.*}" 2>/dev/null | head -1)
  stats="- - - - -"
  if [ -n "$src" ] && [ -f "$src" ]; then
    cp "$src" "$OUT/$name.png"
    stats=$(image_stats "$OUT/$name.png")
  fi
  usage=$(cut -f2- "$log" | jq -r 'select(.type=="turn.completed") | "\(.usage.input_tokens) \(.usage.cached_input_tokens) \(.usage.output_tokens)"' 2>/dev/null | head -1)
  printf '%s\t%s\t%.1f\t%s\t%s\n' "$name" "$rc" "$wall" "${stats// /$'\t'}" "${usage:-- - -}" >> "$RES"
  echo "[$(date +%H:%M:%S)] $name rc=$rc wall=${wall}s"
}

printf 'name\trc\twall_s\twidth\theight\tmode\ttransparent\tbytes\ttokens_in_cached_out\n' > "$RES"

gen bg-1 'anime-style visual novel background, a small provincial railway station platform on a snowy winter morning, soft blue light, no people, wide 16:9 landscape composition.'
gen bg-2 'anime-style visual novel background, a cozy cluttered kitchen in an old apartment at night, a single warm lamp over the table, no people, wide 16:9 landscape composition.'
gen sprite-1 "anime-style visual novel character sprite, full body, standing, facing the viewer: a woman in her late twenties with short chestnut hair, a dark blue tram driver uniform jacket with brass buttons, a calm neutral expression, arms relaxed. $SPRITE_TAIL"
gen sprite-2 'anime-style visual novel character sprite, full body, standing, facing the viewer: an elderly man with a grey moustache, a worn brown coat and a flat cap, a kind tired smile. Solid flat pure green #00FF00 background for chroma keying, no ground shadow, no text, portrait 2:3 composition.'
gen variant-1 "${REF_HEAD}Change only the pose and expression: she is startled, eyes wide, one hand raised to her mouth. Full body. $SPRITE_TAIL" "$OUT/sprite-1.png"
gen variant-2 "${REF_HEAD}Change only the pose and expression: she is laughing warmly, eyes closed, hands on her hips. Full body. $SPRITE_TAIL" "$OUT/sprite-1.png"
gen sheet-1 "${REF_HEAD}Draw an expression sheet: a clean 3 by 2 grid of six waist-up portraits, one expression per cell: neutral, happy, angry, sad, surprised, embarrassed. Equal cell sizes, plain white background, thin gaps between cells, no text or labels, landscape 3:2 composition." "$OUT/sprite-1.png"

# Three generations at once: does parallel pre-production scale?
par_start=$(date +%s.%N)
gen par-bg 'anime-style visual novel background, an abandoned amusement park at sunset, a rusty ferris wheel, long shadows, no people, wide 16:9 landscape composition.' &
gen par-sprite "anime-style visual novel character sprite, full body, standing, facing the viewer: a teenage boy courier with a bicycle helmet and a yellow rain jacket, a cheeky grin. $SPRITE_TAIL" &
gen par-variant "${REF_HEAD}Change only the pose and expression: she is angry, frowning, arms crossed. Full body. $SPRITE_TAIL" "$OUT/sprite-1.png" &
wait
par_end=$(date +%s.%N)
printf 'parallel-3-total\t-\t%.1f\t-\t-\t-\t-\t-\t-\n' "$(echo "$par_end - $par_start" | bc)" >> "$RES"
echo "[$(date +%H:%M:%S)] done"
