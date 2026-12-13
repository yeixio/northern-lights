"""A stand-in for NVIDIA's pynvml on ROCm: Mist only asks it how much GPU memory is free or used."""
from types import SimpleNamespace

import torch


def nvmlInit():
    if not torch.cuda.is_available():
        raise RuntimeError("no GPU visible to PyTorch")


def nvmlDeviceGetHandleByIndex(index):
    return index


def nvmlDeviceGetMemoryInfo(handle):
    free, total = torch.cuda.mem_get_info(handle)
    return SimpleNamespace(free=free, total=total, used=total - free)
