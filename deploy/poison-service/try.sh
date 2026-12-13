#!/usr/bin/env bash
# Builds the poisoning service, poisons one picture twice on this machine's
# GPU (NVIDIA, or AMD through ROCm) and prints a short report to paste back. Run from the repo root:
#   bash deploy/poison-service/try.sh [picture.png]
# On a Radeon that ROCm doesn't list, set HSA_OVERRIDE_GFX_VERSION first
# (10.3.0 for RX 6000, 11.0.0 for RX 7000). The model (about 5 GB) is kept in the nl-poison-models Docker volume.
set -euo pipefail

PICTURE=${1:-docs/screenshots/demo-home.png}
IMAGE=nl-poison-service:try
NAME=nl-poison-try
PORT=18080
TOKEN=try-$RANDOM$RANDOM
OUT=${TRY_OUT:-$(mktemp -d)}; mkdir -p "$OUT"
trap 'docker logs "$NAME" > "$OUT/service.log" 2>&1 || true; docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT

report() { echo "$1" | tee -a "$OUT/report.txt"; }

# Check the machine first, so a missing piece is named instead of failing later.
if ! docker info >/dev/null 2>&1; then
  echo "Can't reach Docker as $(id -un). Add yourself to the docker group, then log out and back in:"
  echo "  sudo usermod -aG docker \$USER"
  exit 1
fi
if command -v nvidia-smi >/dev/null && nvidia-smi >/dev/null 2>&1; then
  if ! docker info 2>/dev/null | grep -qi nvidia; then
    echo "Docker has no NVIDIA runtime. Install the NVIDIA container toolkit:"
    echo "  https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html"
    exit 1
  fi
  report "GPU: $(nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader | head -1) (NVIDIA)"
  DOCKERFILE=Dockerfile
  GPU_ARGS=(--gpus all)
elif [ -e /dev/kfd ] && [ -d /dev/dri ]; then
  gpu=$(rocm-smi --showproductname 2>/dev/null | grep -m1 -i 'card series' | sed 's/.*: *//' || true)
  [ -n "$gpu" ] || gpu=$(lspci 2>/dev/null | grep -iE 'vga|3d|display' | grep -i amd | sed 's/^[^ ]* //' | head -1)
  report "GPU: ${gpu:-unknown} (AMD, ROCm)"
  DOCKERFILE=Dockerfile.rocm
  GPU_ARGS=(--device /dev/kfd --device /dev/dri --group-add video --security-opt seccomp=unconfined)
  render=$(getent group render | cut -d: -f3 || true)
  [ -n "$render" ] && GPU_ARGS+=(--group-add "$render")
  # Cards ROCm doesn't list officially (most Radeons) run when told which family they're like.
  [ -n "${HSA_OVERRIDE_GFX_VERSION:-}" ] && GPU_ARGS+=(-e HSA_OVERRIDE_GFX_VERSION="$HSA_OVERRIDE_GFX_VERSION")
  # With a built-in GPU as well, pick the card: HIP_VISIBLE_DEVICES=1 bash try.sh
  [ -n "${HIP_VISIBLE_DEVICES:-}" ] && GPU_ARGS+=(-e HIP_VISIBLE_DEVICES="$HIP_VISIBLE_DEVICES")
else
  echo "No usable GPU found: no working NVIDIA driver, and no AMD /dev/kfd."
  echo "GPUs seen: $(lspci 2>/dev/null | grep -iE 'vga|3d|display' | sed 's/^[^ ]* //' | paste -sd ';' || echo unknown)"
  exit 1
fi

echo "Building the service image (the first build downloads several GB)..."
start=$(date +%s)
if ! docker build -f "deploy/poison-service/$DOCKERFILE" -t "$IMAGE" deploy/poison-service > "$OUT/build.log" 2>&1; then
  report "Image build failed:"; tail -40 "$OUT/build.log"; exit 1
fi
report "Image build: $(( $(date +%s) - start )) s"

echo "Starting it (the first start downloads about 5 GB of model weights)..."
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" "${GPU_ARGS[@]}" -p "127.0.0.1:$PORT:8080" -e TOKEN="$TOKEN" \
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

report "GPUs PyTorch sees (Mist uses the first): $(docker exec "$NAME" python -c "
import os, torch
try:
    torch.cuda.init()
    print('; '.join(torch.cuda.get_device_name(i) for i in range(torch.cuda.device_count())))
except Exception as e:
    print(f'none (torch {torch.__version__}, HIP {torch.version.hip}: {e}; HSA_OVERRIDE_GFX_VERSION={os.environ.get(\"HSA_OVERRIDE_GFX_VERSION\", \"unset\")})')
" 2>&1 | tail -1)"

code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: image/png' \
  --data-binary @"$PICTURE" "http://127.0.0.1:$PORT/protect")
report "Without the token: answered $code (should be 401)"

for i in 1 2; do
  echo "Poisoning the picture ($i of 2)..."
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
