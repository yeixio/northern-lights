# A poisoning service for Northern Lights, see docs/ai-protection.md.
# Needs an NVIDIA GPU (Ampere or newer, 6 GB or more) and the NVIDIA
# container toolkit: docker run --gpus all ...
FROM pytorch/pytorch:2.7.1-cuda12.6-cudnn9-runtime
RUN apt-get update && apt-get install -y --no-install-recommends git libgl1 libglib2.0-0 && rm -rf /var/lib/apt/lists/*
COPY constraints.txt /tmp/constraints.txt
ARG MIST_COMMIT=ef8001ae064642011c18743bc26245bd587e83e4
RUN git clone https://github.com/psyker-team/mist-v2 /opt/mist-v2 \
 && git -C /opt/mist-v2 checkout "$MIST_COMMIT" \
 && sed -i 's/vae.encoder.gradient_checkpointing = True/vae.enable_gradient_checkpointing()/' /opt/mist-v2/attacks/mist.py \
 && grep -q 'vae.enable_gradient_checkpointing()' /opt/mist-v2/attacks/mist.py \
 && grep -vE '^(torch|torchvision|gradio|wandb|mediapipe|xformers)([=<> ]|$)' /opt/mist-v2/requirements.txt > /tmp/req.txt \
 && pip install --no-cache-dir -r /tmp/req.txt huggingface_hub -c /tmp/constraints.txt \
 && pip install --no-cache-dir --no-deps xformers==0.0.31
COPY server.py fetch_model.py /app/
ENV MIST_DIR=/opt/mist-v2 MODEL_DIR=/models/stable-diffusion-1-5 CLASS_DIR=/models/class-images PORT=8080
VOLUME ["/models"]
EXPOSE 8080
# The Stable Diffusion 1.5 weights (about 5 GB) are fetched into /models on the first start.
CMD ["sh", "-c", "python /app/fetch_model.py && python /app/server.py"]
