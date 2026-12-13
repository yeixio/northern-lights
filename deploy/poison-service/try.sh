#!/usr/bin/env bash
# Builds the poisoning service, poisons one picture twice on this machine's
# NVIDIA GPU and prints a short report to paste back. Run from the repo root:
#   bash deploy/poison-service/try.sh [picture.png]
# The model (about 4 GB) is kept in the nl-poison-models Docker volume.
set -euo pipefail

PICTURE=${1:-docs/screenshots/demo-home.png}
IMAGE=nl-poison-service:try
NAME=nl-poison-try
PORT=18080
TOKEN=try-$RANDOM$RANDOM
OUT=$(mktemp -d)
trap 'docker logs "$NAME" > "$OUT/service.log" 2>&1 || true; docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT

report() { echo "$1" | tee -a "$OUT/report.txt"; }

report "GPU: $(nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader | head -1)"

start=$(date +%s)
docker build -q -t "$IMAGE" deploy/poison-service >/dev/null
report "Image build: $(( $(date +%s) - start )) s"

docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --gpus all -p "127.0.0.1:$PORT:8080" -e TOKEN="$TOKEN" \
  -v nl-poison-models:/models "$IMAGE" >/dev/null
start=$(date +%s)
until curl -fs "http://127.0.0.1:$PORT/health" >/dev/null; do
  if [ "$(docker inspect -f '{{.State.Running}}' "$NAME")" != true ]; then
    report "The service stopped while starting:"; docker logs "$NAME" 2>&1 | tail -60; exit 1
  fi
  if [ $(( $(date +%s) - start )) -gt 2400 ]; then
    report "The service did not start within 40 minutes:"; docker logs "$NAME" 2>&1 | tail -60; exit 1
  fi
  sleep 10
done
report "Start, including the first model download: $(( $(date +%s) - start )) s"

code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: image/png' \
  --data-binary @"$PICTURE" "http://127.0.0.1:$PORT/protect")
report "Without the token: answered $code (should be 401)"

for i in 1 2; do
  start=$(date +%s)
  code=$(curl -s -o "$OUT/poisoned-$i.png" -w '%{http_code}' --max-time 3600 -X POST \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: image/png' \
    --data-binary @"$PICTURE" "http://127.0.0.1:$PORT/protect")
  if [ "$code" != 200 ]; then
    report "Photo $i: answered $code"; head -c 2000 "$OUT/poisoned-$i.png"; echo
    docker logs "$NAME" 2>&1 | tail -80; exit 1
  fi
  report "Photo $i: $(( $(date +%s) - start )) s"
done

docker cp "$PICTURE" "$NAME:/tmp/original.png"
docker cp "$OUT/poisoned-2.png" "$NAME:/tmp/poisoned.png"
docker exec "$NAME" python -c "
import numpy as np
from PIL import Image
a = Image.open('/tmp/original.png').convert('RGB'); b = Image.open('/tmp/poisoned.png').convert('RGB')
print(f'Size: {a.size[0]}x{a.size[1]} in, {b.size[0]}x{b.size[1]} out')
if a.size == b.size:
    x = np.asarray(a, dtype=np.float64); y = np.asarray(b, dtype=np.float64)
    mse = ((x - y) ** 2).mean()
    print(f'PSNR against the original: {10 * np.log10(255 ** 2 / mse):.1f} dB' if mse else 'PSNR: inf (unchanged!)')
    print(f'Largest pixel change: {int(np.abs(x - y).max())} / 255')
" | tee -a "$OUT/report.txt"

echo
echo "Done. Poisoned pictures and the report are in $OUT"
