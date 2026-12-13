"""A poisoning service for Northern Lights, wrapping Mist v2 (Apache-2.0,
https://github.com/psyker-team/mist-v2). It speaks the contract in
docs/ai-protection.md:

    POST /protect   body: a photo (JPEG, PNG, WebP or AVIF)
                    Authorization: Bearer <TOKEN>, when TOKEN is set
    200             body: the same photo, as PNG, with Mist's noise added
    GET /health     200 "ok"

Photos are done one at a time; Mist v2 takes 3 to 5 minutes each on a GPU
with 6 GB of memory. Only the standard library is used here, the rest is
Mist's own dependencies.
"""
import hmac
import io
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from PIL import Image

MIST_DIR = os.environ.get("MIST_DIR", "/opt/mist-v2")
MODEL = os.environ.get("MODEL_DIR", "/models/stable-diffusion-1-5")
CLASS_DIR = os.environ.get("CLASS_DIR", "/models/class-images")  # made once, then reused
TOKEN = os.environ.get("TOKEN", "")
USE_GPU = os.environ.get("USE_GPU", "true") == "true"
LOW_VRAM = os.environ.get("LOW_VRAM", "true") == "true"  # needs xformers, so NVIDIA only
MAX_BYTES = 80 * 1024 * 1024
# Mist works on a square picture this size and spreads the noise back over the full photo.
RESOLUTION = os.environ.get("RESOLUTION", "512")
STRENGTH = os.environ.get("STRENGTH", str(8.0 / 255.0))  # Mist's default noise budget

one_at_a_time = threading.Lock()


def mist(photo: bytes) -> bytes:
    work = tempfile.mkdtemp(prefix="mist-")
    try:
        src, out = os.path.join(work, "in"), os.path.join(work, "out")
        os.makedirs(src)
        Image.open(io.BytesIO(photo)).convert("RGB").save(os.path.join(src, "photo.png"))
        os.makedirs(CLASS_DIR, exist_ok=True)
        cmd = [
            "accelerate", "launch", "--num_processes", "1", "--num_machines", "1", "--dynamo_backend", "no", "attacks/mist.py",
            "--pretrained_model_name_or_path", MODEL,
            "--instance_data_dir", src, "--output_dir", out, "--class_data_dir", CLASS_DIR,
            "--instance_prompt", "a photo, high quality, masterpiece",
            "--class_prompt", "a photo, high quality, masterpiece",
            "--resolution", RESOLUTION, "--pgd_eps", STRENGTH,
            "--mixed_precision", "bf16", "--report_to", "tensorboard", "--logging_dir", os.path.join(work, "logs"),
            "--resize",  # keep the photo's own size
        ]
        if USE_GPU:
            cmd += ["--cuda"] + (["--low_vram_mode"] if LOW_VRAM else [])
        subprocess.run(cmd, cwd=MIST_DIR, check=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=3600)
        done = sorted(f for f in os.listdir(out) if f.endswith(".png"))
        if not done:
            raise RuntimeError("Mist made no picture")
        with open(os.path.join(out, done[-1]), "rb") as f:
            return f.read()
    finally:
        shutil.rmtree(work, ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    def _send(self, status: int, body: bytes, kind: str = "text/plain; charset=utf-8"):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self._send(200, b"ok") if self.path == "/health" else self._send(404, b"not found")

    def do_POST(self):
        if self.path != "/protect":
            return self._send(404, b"not found")
        if TOKEN and not hmac.compare_digest(self.headers.get("Authorization", ""), f"Bearer {TOKEN}"):
            return self._send(401, b"wrong or missing token")
        size = int(self.headers.get("Content-Length") or 0)
        if not 0 < size <= MAX_BYTES:
            return self._send(413, b"send one photo of at most 80 MB")
        photo = self.rfile.read(size)
        try:
            Image.open(io.BytesIO(photo)).verify()
        except Exception:
            return self._send(400, b"not a photo")
        with one_at_a_time:
            try:
                out = mist(photo)
            except subprocess.CalledProcessError as err:
                print("mist failed:\n" + (err.stdout or b"")[-6000:].decode(errors="replace"), file=sys.stderr, flush=True)
                return self._send(500, b"mist failed, see the service's log")
            except Exception as err:  # noqa: BLE001
                self.log_error("mist failed: %s", err)
                return self._send(500, b"mist failed, see the service's log")
        self._send(200, out, "image/png")


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8080"))
    print(f"Mist poisoning service on port {port}, {'GPU' if USE_GPU else 'CPU'}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
