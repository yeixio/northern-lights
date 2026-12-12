"""Fetches the Stable Diffusion 1.5 weights Mist works against, once."""
import os

from huggingface_hub import snapshot_download

target = os.environ.get("MODEL_DIR", "/models/stable-diffusion-1-5")
if not os.path.exists(os.path.join(target, "model_index.json")):
    print(f"Fetching Stable Diffusion 1.5 into {target} (about 5 GB, once)", flush=True)
    snapshot_download(
        os.environ.get("MODEL_REPO", "stable-diffusion-v1-5/stable-diffusion-v1-5"),
        local_dir=target,
        # The diffusers folders only: not the single-file checkpoints, fp16 copies or other formats.
        ignore_patterns=["v1-5-*", "*.ckpt", "*non_ema*", "*.fp16.*", "*.bin", "*.msgpack", "*.onnx", "*.onnx_data", "*.h5"],
    )
