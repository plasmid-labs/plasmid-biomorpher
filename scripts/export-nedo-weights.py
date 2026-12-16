#!/usr/bin/env python3
"""Export and verify NeDO `NEDW` v1 (FP32) / v2 (FP16 pre-interleaved) weights.

Works both with PyTorch (`torch.load(..., weights_only=True)`) and in pure Python stdlib
mode (`zipfile` + `pickle` + `struct`) when PyTorch is not installed.
"""

from __future__ import annotations

import argparse
from collections import OrderedDict
from dataclasses import dataclass
import gzip
import hashlib
import io
import math
from pathlib import Path
import pickle
import struct
import sys
from typing import Any
import zipfile
import zlib

NEDW_MAGIC = b"NEDW"
NEDW_HEADER_BYTES = 20
NEDW_PARAM_COUNT = 113_574
NEDW_V1_BYTES = NEDW_HEADER_BYTES + NEDW_PARAM_COUNT * 4
NEDW_V2_BYTES = NEDW_HEADER_BYTES + NEDW_PARAM_COUNT * 2

# Exact 24-tensor schema matching `LearnedOptimizer(width=96, depth=1)` and `src/cloth/nedoWeights.ts`.
TENSOR_SPECS: tuple[tuple[str, tuple[int, ...], bool], ...] = (
    ("input_encoder.0.weight", (96, 9), False),
    ("input_encoder.0.bias", (96,), False),
    ("input_encoder.2.weight", (96, 96), True),
    ("input_encoder.2.bias", (96,), False),
    ("blocks.0.norm1.weight", (96,), False),
    ("blocks.0.norm1.bias", (96,), False),
    ("blocks.0.projection.weight", (96, 96), True),
    ("blocks.0.projection.bias", (96,), False),
    ("blocks.0.norm2.weight", (96,), False),
    ("blocks.0.norm2.bias", (96,), False),
    ("blocks.0.mlp.0.weight", (384, 96), True),
    ("blocks.0.mlp.0.bias", (384,), False),
    ("blocks.0.mlp.2.weight", (96, 384), True),
    ("blocks.0.mlp.2.bias", (96,), False),
    ("output_norm.weight", (96,), False),
    ("output_norm.bias", (96,), False),
    ("direction_head.0.weight", (96, 96), True),
    ("direction_head.0.bias", (96,), False),
    ("direction_head.2.weight", (3, 96), False),
    ("direction_head.2.bias", (3,), False),
    ("scale_head.0.weight", (96, 96), False),
    ("scale_head.0.bias", (96,), False),
    ("scale_head.2.weight", (3, 96), False),
    ("scale_head.2.bias", (3,), False),
)

# 5 dense matrices repacked into 16-channel vec2 interleaved layout: (offset, in_cols, out_rows).
INTERLEAVE_SPECS: tuple[tuple[int, int, int], ...] = (
    (960, 96, 96),
    (10_464, 96, 96),
    (19_968, 96, 384),
    (57_216, 384, 96),
    (94_368, 96, 96),
)


def _prod(shape: tuple[int, ...]) -> int:
    total = 1
    for dim in shape:
        total *= dim
    return total


assert sum(_prod(shape) for _, shape, _ in TENSOR_SPECS) == NEDW_PARAM_COUNT


@dataclass(frozen=True)
class _StorageType:
    name: str
    fmt: str
    itemsize: int
    is_bfloat16: bool = False


_STORAGE_TYPES: dict[str, _StorageType] = {
    "FloatStorage": _StorageType("FloatStorage", "f", 4),
    "HalfStorage": _StorageType("HalfStorage", "e", 2),
    "DoubleStorage": _StorageType("DoubleStorage", "d", 8),
    "BFloat16Storage": _StorageType("BFloat16Storage", "H", 2, is_bfloat16=True),
    "IntStorage": _StorageType("IntStorage", "i", 4),
    "LongStorage": _StorageType("LongStorage", "q", 8),
    "ByteStorage": _StorageType("ByteStorage", "B", 1),
}


@dataclass(frozen=True)
class _LoadedStorage:
    storage_type: _StorageType
    data: bytes
    endian: str


@dataclass(frozen=True)
class _StdlibTensor:
    shape: tuple[int, ...]
    values: list[float]


def _bf16_bits_to_f32(u16: int) -> float:
    return struct.unpack("<f", struct.pack("<I", (u16 & 0xFFFF) << 16))[0]


def _c_contiguous_strides(shape: tuple[int, ...]) -> tuple[int, ...]:
    if not shape:
        return ()
    strides = [1] * len(shape)
    for idx in range(len(shape) - 2, -1, -1):
        strides[idx] = strides[idx + 1] * shape[idx + 1]
    return tuple(strides)


def _decode_storage_tensor(
    storage: _LoadedStorage,
    storage_offset: int,
    size: tuple[int, ...],
    stride: tuple[int, ...],
) -> _StdlibTensor:
    shape = tuple(int(d) for d in size)
    strides = tuple(int(s) for s in stride)
    numel = _prod(shape)
    st = storage.storage_type
    endian = storage.endian

    if storage_offset < 0:
        raise ValueError(f"Invalid negative storage offset: {storage_offset}")

    if numel == 0:
        return _StdlibTensor(shape=shape, values=[])

    is_contiguous = len(shape) <= 1 or strides == _c_contiguous_strides(shape)
    if is_contiguous and (len(shape) != 1 or not strides or strides[0] == 1):
        byte_offset = storage_offset * st.itemsize
        needed = byte_offset + numel * st.itemsize
        if needed > len(storage.data):
            raise ValueError(f"Storage truncated: need {needed} bytes, got {len(storage.data)}")
        try:
            raw_vals = struct.unpack_from(f"{endian}{numel}{st.fmt}", storage.data, byte_offset)
        except struct.error as exc:
            raise ValueError(f"Failed to unpack contiguous storage: {exc}") from exc
        if st.is_bfloat16:
            values = [_bf16_bits_to_f32(v) for v in raw_vals]
        else:
            values = [float(v) for v in raw_vals]
        return _StdlibTensor(shape=shape, values=values)

    values: list[float] = []
    coords = [0] * len(shape)
    for _ in range(numel):
        elem_idx = storage_offset + sum(c * s for c, s in zip(coords, strides))
        byte_pos = elem_idx * st.itemsize
        if elem_idx < 0 or byte_pos + st.itemsize > len(storage.data):
            raise ValueError(
                f"Strided storage out of bounds: elem_idx={elem_idx}, byte_pos={byte_pos}, len={len(storage.data)}"
            )
        try:
            raw_val = struct.unpack_from(
                f"{endian}{st.fmt}", storage.data, byte_pos
            )[0]
        except struct.error as exc:
            raise ValueError(f"Failed to unpack strided storage at index {elem_idx}: {exc}") from exc
        values.append(_bf16_bits_to_f32(raw_val) if st.is_bfloat16 else float(raw_val))
        for axis in range(len(shape) - 1, -1, -1):
            coords[axis] += 1
            if coords[axis] < shape[axis]:
                break
            coords[axis] = 0
    return _StdlibTensor(shape=shape, values=values)


def _rebuild_tensor_v2(
    storage: _LoadedStorage,
    storage_offset: int,
    size: tuple[int, ...],
    stride: tuple[int, ...],
    _requires_grad: bool = False,
    _backward_hooks: Any = None,
    _metadata: Any = None,
) -> _StdlibTensor:
    return _decode_storage_tensor(storage, storage_offset, size, stride)


def _rebuild_tensor(
    storage: _LoadedStorage,
    storage_offset: int,
    size: tuple[int, ...],
    stride: tuple[int, ...],
) -> _StdlibTensor:
    return _decode_storage_tensor(storage, storage_offset, size, stride)


def _rebuild_parameter(
    data: _StdlibTensor, _requires_grad: bool = False, _backward_hooks: Any = None
) -> _StdlibTensor:
    return data


def _torch_size(dims: tuple[int, ...]) -> tuple[int, ...]:
    return tuple(int(d) for d in dims)


class _PtZipUnpickler(pickle.Unpickler):
    def __init__(self, file_obj: io.BytesIO, zf: zipfile.ZipFile, prefix: str, endian: str):
        super().__init__(file_obj)
        self._zf = zf
        self._prefix = prefix
        self._endian = endian
        self._storage_cache: dict[str, bytes] = {}

    def find_class(self, module: str, name: str) -> Any:
        if module == "collections" and name == "OrderedDict":
            return OrderedDict
        if module == "torch._utils":
            if name == "_rebuild_tensor_v2":
                return _rebuild_tensor_v2
            if name == "_rebuild_tensor":
                return _rebuild_tensor
            if name == "_rebuild_parameter":
                return _rebuild_parameter
        if module == "torch" and name == "Size":
            return _torch_size
        if module == "torch" and name in _STORAGE_TYPES:
            return _STORAGE_TYPES[name]
        raise pickle.UnpicklingError(f"Forbidden pickle global: {module}.{name}")

    def persistent_load(self, saved_id: Any) -> _LoadedStorage:
        if not isinstance(saved_id, tuple) or len(saved_id) < 5 or saved_id[0] != "storage":
            raise pickle.UnpicklingError(f"Unsupported persistent_id: {saved_id!r}")
        _, storage_type, key, _location, _numel = saved_id[:5]
        if not isinstance(storage_type, _StorageType):
            raise pickle.UnpicklingError(f"Unsupported storage type: {storage_type!r}")
        key_str = str(key)
        if key_str not in self._storage_cache:
            entry = f"{self._prefix}data/{key_str}"
            self._storage_cache[key_str] = self._zf.read(entry)
        return _LoadedStorage(storage_type=storage_type, data=self._storage_cache[key_str], endian=self._endian)


def load_pt_stdlib(path: Path) -> tuple[dict[str, tuple[tuple[int, ...], list[float]]], float]:
    """Read a PyTorch `.pt` checkpoint ZIP archive using only Python stdlib."""
    if not zipfile.is_zipfile(path):
        raise ValueError(f"{path} is not a PyTorch ZIP archive (.pt)")
    with zipfile.ZipFile(path, "r") as zf:
        names = zf.namelist()
        pkl_entries = [n for n in names if n.endswith("/data.pkl") or n == "data.pkl"]
        if not pkl_entries:
            raise ValueError(f"No data.pkl found inside {path}")
        pkl_name = pkl_entries[0]
        prefix = pkl_name[: -len("data.pkl")]
        endian = "<"
        bo_entry = f"{prefix}byteorder"
        if bo_entry in names:
            bo_val = zf.read(bo_entry).decode("ascii", errors="ignore").strip().lower()
            if bo_val == "big":
                endian = ">"
        pkl_bytes = zf.read(pkl_name)
        ckpt = _PtZipUnpickler(io.BytesIO(pkl_bytes), zf, prefix, endian).load()

    return _extract_from_ckpt_obj(ckpt, is_torch=False)


def load_pt_torch(path: Path) -> tuple[dict[str, tuple[tuple[int, ...], list[float]]], float]:
    """Read a PyTorch `.pt` checkpoint via `torch.load(..., weights_only=True)`."""
    import torch

    ckpt = torch.load(path, map_location="cpu", weights_only=True)
    return _extract_from_ckpt_obj(ckpt, is_torch=True)


def _extract_from_ckpt_obj(
    ckpt: Any, *, is_torch: bool
) -> tuple[dict[str, tuple[tuple[int, ...], list[float]]], float]:
    if not isinstance(ckpt, dict):
        raise ValueError("Checkpoint root must be a dict/OrderedDict")
    state_dict: Any = None
    for candidate_key in ("network", "model", "state_dict"):
        if ckpt.get(candidate_key) is not None:
            state_dict = ckpt[candidate_key]
            break
    if state_dict is None:
        state_dict = ckpt
    if not isinstance(state_dict, dict):
        raise ValueError("Checkpoint does not contain a valid state_dict")

    initial_scale = 1e-4
    cfg = ckpt.get("config")
    if isinstance(cfg, dict) and isinstance(cfg.get("network"), dict):
        net_cfg = cfg["network"]
        if "initial_scale" in net_cfg:
            initial_scale = float(net_cfg["initial_scale"])

    normalized: dict[str, tuple[tuple[int, ...], list[float]]] = {}
    for raw_key, tensor in state_dict.items():
        if not isinstance(raw_key, str):
            continue
        key = raw_key[7:] if raw_key.startswith("module.") else raw_key
        if is_torch:
            if not (hasattr(tensor, "shape") and hasattr(tensor, "detach")):
                continue
            shape = tuple(int(d) for d in tensor.shape)
            vals = [float(v) for v in tensor.detach().cpu().float().contiguous().reshape(-1).tolist()]
        else:
            if not isinstance(tensor, _StdlibTensor):
                continue
            shape = tensor.shape
            vals = tensor.values
        normalized[key] = (shape, vals)

    return normalized, initial_scale


def load_pt_row_major(
    path: Path, *, use_torch: bool = True
) -> tuple[list[float], float]:
    """Load and validate all 24 `LearnedOptimizer` tensors into row-major float32 list."""
    if use_torch:
        try:
            import torch  # noqa: F401

            tensors, initial_scale = load_pt_torch(path)
        except ImportError:
            tensors, initial_scale = load_pt_stdlib(path)
    else:
        tensors, initial_scale = load_pt_stdlib(path)

    row_major: list[float] = []
    for key, expected_shape, _ in TENSOR_SPECS:
        if key not in tensors:
            raise KeyError(f"Missing tensor '{key}' in checkpoint {path}")
        shape, vals = tensors[key]
        if shape != expected_shape:
            raise ValueError(f"Tensor '{key}' shape mismatch: got {shape}, expected {expected_shape}")
        expected_len = _prod(expected_shape)
        if len(vals) != expected_len:
            raise ValueError(f"Tensor '{key}' element count mismatch: got {len(vals)}, expected {expected_len}")
        for idx, v in enumerate(vals):
            if not math.isfinite(v):
                raise ValueError(f"Non-finite weight in '{key}' at offset {idx}: {v}")
        row_major.extend(vals)

    if len(row_major) != NEDW_PARAM_COUNT:
        raise ValueError(f"Expected {NEDW_PARAM_COUNT} total params, got {len(row_major)}")
    return row_major, initial_scale


def interleave_weights(flat: list[float]) -> list[float]:
    """Pack the 5 dense matrices into 16-channel vec2 interleaved WebGPU layout."""
    if len(flat) != NEDW_PARAM_COUNT:
        raise ValueError(f"interleave_weights: expected {NEDW_PARAM_COUNT} params, got {len(flat)}")
    out = list(flat)
    for base, in_cols, out_rows in INTERLEAVE_SPECS:
        dst = base
        for o in range(0, out_rows, 32):
            for col in range(in_cols):
                for s in range(16):
                    src = base + (o + s) * in_cols + col
                    out[dst] = flat[src]
                    out[dst + 1] = flat[src + 16 * in_cols]
                    dst += 2
    return out


def deinterleave_weights(packed: list[float]) -> list[float]:
    """Recover row-major `[out_rows, in_cols]` weights from 16-channel vec2 interleaved layout."""
    if len(packed) != NEDW_PARAM_COUNT:
        raise ValueError(f"deinterleave_weights: expected {NEDW_PARAM_COUNT} params, got {len(packed)}")
    out = list(packed)
    for base, in_cols, out_rows in INTERLEAVE_SPECS:
        src = base
        for o in range(0, out_rows, 32):
            for col in range(in_cols):
                for s in range(16):
                    dst = base + (o + s) * in_cols + col
                    out[dst] = packed[src]
                    out[dst + 16 * in_cols] = packed[src + 1]
                    src += 2
    return out


def read_nedw_bytes(blob: bytes) -> tuple[int, float, float, list[float], bytes]:
    """Parse `.nedw`/`.nedo`/`.nedw.gz` bytes and return `(version, contact_scale, initial_scale, row_major_f32, raw_bytes)`."""
    if len(blob) >= 2 and blob[:2] == b"\x1f\x8b":
        try:
            raw = gzip.decompress(blob)
        except (gzip.BadGzipFile, EOFError, OSError, zlib.error) as exc:
            raise ValueError(f"Invalid gzip payload in NEDW asset: {exc}") from exc
    else:
        raw = blob
    if len(raw) < NEDW_HEADER_BYTES:
        raise ValueError(f"NEDW payload too short: {len(raw)} bytes")
    magic, version, param_count, contact_scale, initial_scale = struct.unpack_from("<4sIIff", raw, 0)
    if magic != NEDW_MAGIC:
        raise ValueError(f"Invalid NEDW magic: {magic!r}")
    if version not in (1, 2):
        raise ValueError(f"Unsupported NEDW version: {version}")
    if param_count != NEDW_PARAM_COUNT:
        raise ValueError(f"Unexpected NEDW param_count: {param_count}")
    if not math.isfinite(contact_scale) or contact_scale <= 0:
        raise ValueError(f"Invalid NEDW contact_scale: {contact_scale}")
    if not math.isfinite(initial_scale) or initial_scale <= 0:
        raise ValueError(f"Invalid NEDW initial_scale: {initial_scale}")

    expected_bytes = NEDW_V2_BYTES if version == 2 else NEDW_V1_BYTES
    if len(raw) != expected_bytes:
        raise ValueError(f"NEDW v{version} byte length mismatch: {len(raw)} != {expected_bytes}")

    if version == 2:
        packed_f16 = list(struct.unpack_from(f"<{NEDW_PARAM_COUNT}e", raw, NEDW_HEADER_BYTES))
        row_major = deinterleave_weights(packed_f16)
    else:
        row_major = list(struct.unpack_from(f"<{NEDW_PARAM_COUNT}f", raw, NEDW_HEADER_BYTES))

    for idx, v in enumerate(row_major):
        if not math.isfinite(v):
            raise ValueError(f"Non-finite decoded NEDW weight at index {idx}: {v}")
    return version, contact_scale, initial_scale, row_major, raw


def pack_nedw_raw(
    row_major: list[float],
    *,
    version: int = 2,
    contact_scale: float = 1.0,
    initial_scale: float = 1e-4,
) -> bytes:
    """Pack row-major `113,574` floats into uncompressed `NEDW` v1 or v2 binary bytes."""
    if len(row_major) != NEDW_PARAM_COUNT:
        raise ValueError(f"Expected {NEDW_PARAM_COUNT} parameters, got {len(row_major)}")
    if version not in (1, 2):
        raise ValueError(f"Unsupported version: {version}")
    if not math.isfinite(contact_scale) or contact_scale <= 0:
        raise ValueError(f"Invalid contact_scale: {contact_scale}")
    if not math.isfinite(initial_scale) or initial_scale <= 0:
        raise ValueError(f"Invalid initial_scale: {initial_scale}")
    for idx, v in enumerate(row_major):
        if not math.isfinite(v):
            raise ValueError(f"Non-finite weight at index {idx}: {v}")

    header = struct.pack("<4sIIff", NEDW_MAGIC, version, NEDW_PARAM_COUNT, contact_scale, initial_scale)
    if version == 2:
        interleaved = interleave_weights(row_major)
        try:
            payload = struct.pack(f"<{NEDW_PARAM_COUNT}e", *interleaved)
        except OverflowError as exc:
            raise ValueError("Weight magnitude overflowed IEEE-754 binary16") from exc
    else:
        try:
            payload = struct.pack(f"<{NEDW_PARAM_COUNT}f", *row_major)
        except OverflowError as exc:
            raise ValueError("Weight magnitude overflowed IEEE-754 binary32") from exc
    return header + payload


def _verify_against_source(
    file_bytes: bytes,
    source_row_major: list[float] | None,
    *,
    expected_sha256: str | None = None,
    expected_raw_sha256: str | None = None,
    max_tol: float = 1e-3,
) -> dict[str, Any]:
    file_sha = hashlib.sha256(file_bytes).hexdigest()
    version, contact_scale, initial_scale, decoded_row_major, raw_bytes = read_nedw_bytes(file_bytes)
    raw_sha = hashlib.sha256(raw_bytes).hexdigest()

    if expected_sha256 and file_sha != expected_sha256.lower():
        raise ValueError(f"Compressed/file SHA-256 mismatch: {file_sha} != {expected_sha256.lower()}")
    if expected_raw_sha256 and raw_sha != expected_raw_sha256.lower():
        raise ValueError(f"Raw decompressed SHA-256 mismatch: {raw_sha} != {expected_raw_sha256.lower()}")

    max_abs_err = 0.0
    rms_err = 0.0
    if source_row_major is not None:
        sq_sum = 0.0
        for a, b in zip(source_row_major, decoded_row_major):
            diff = abs(a - b)
            if diff > max_abs_err:
                max_abs_err = diff
            sq_sum += diff * diff
        rms_err = math.sqrt(sq_sum / len(decoded_row_major))
        tol = max_tol if version == 2 else 1e-6
        if max_abs_err >= tol:
            raise ValueError(f"Round-trip quantization error {max_abs_err:.6g} >= {tol:.6g}")

    return {
        "version": version,
        "param_count": NEDW_PARAM_COUNT,
        "contact_scale": contact_scale,
        "initial_scale": initial_scale,
        "file_bytes": len(file_bytes),
        "file_sha256": file_sha,
        "raw_bytes": len(raw_bytes),
        "raw_sha256": raw_sha,
        "max_abs_err": max_abs_err,
        "rms_err": rms_err,
    }


def load_input_weights(
    input_path: Path, *, use_torch: bool = True
) -> tuple[list[float], float, float]:
    """Load row-major weights from either a `.pt` checkpoint or an existing `.nedw`/`.nedo`/`.nedw.gz`."""
    raw_head = input_path.read_bytes()[:4]
    is_nedw_or_gz = raw_head[:2] == b"\x1f\x8b" or raw_head == NEDW_MAGIC
    if is_nedw_or_gz:
        _, c_scale, i_scale, row_major, _ = read_nedw_bytes(input_path.read_bytes())
        return row_major, c_scale, i_scale
    row_major, i_scale = load_pt_row_major(input_path, use_torch=use_torch)
    return row_major, 1.0, i_scale


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Export and verify NeDO NEDW v1/v2 weights.")
    parser.add_argument("--input", "-i", type=Path, required=True, help="Input .pt checkpoint or .nedw/.nedo/.nedw.gz")
    parser.add_argument("--output", "-o", type=Path, help="Output .nedw.gz or .nedw path (omit with --verify to verify input)")
    parser.add_argument("--version", type=int, choices=(1, 2), default=2, help="NEDW version: 1=FP32 row-major, 2=FP16 interleaved")
    parser.add_argument("--contact-scale", type=float, default=None, help="Override header contactScale (default: 1.0 or input header)")
    parser.add_argument("--initial-scale", type=float, default=None, help="Override header initialScale (default: checkpoint config or 1e-4)")
    parser.add_argument("--no-gzip", action="store_true", help="Write raw uncompressed .nedw instead of gzip")
    parser.add_argument("--no-torch", action="store_true", help="Force pure stdlib ZIP/pickle .pt reader")
    parser.add_argument("--verify", action="store_true", help="Verify round-trip accuracy and print SHA-256 digests")
    parser.add_argument("--expected-sha256", type=str, default=None, help="Assert output file SHA-256 matches hex digest")
    parser.add_argument("--expected-raw-sha256", type=str, default=None, help="Assert decompressed NEDW payload SHA-256 matches hex digest")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.output is None:
        if not args.verify:
            raise SystemExit("Either --output or --verify must be specified.")
        input_bytes = args.input.read_bytes()
        is_nedw_or_gz = (
            (len(input_bytes) >= 2 and input_bytes[:2] == b"\x1f\x8b")
            or input_bytes[:4] == NEDW_MAGIC
        )
        if not is_nedw_or_gz and (
            zipfile.is_zipfile(args.input)
            or input_bytes[:2] == b"PK"
            or args.input.suffix.lower() in (".pt", ".pth", ".ckpt")
        ):
            raise SystemExit(
                f"--output is required when verifying a .pt checkpoint or non-NEDW ZIP archive ({args.input}); "
                "pass --output <.nedw.gz> to export and verify."
            )
        report = _verify_against_source(
            input_bytes,
            None,
            expected_sha256=args.expected_sha256,
            expected_raw_sha256=args.expected_raw_sha256,
        )
    else:
        row_major, default_contact_scale, default_initial_scale = load_input_weights(
            args.input, use_torch=not args.no_torch
        )
        contact_scale = args.contact_scale if args.contact_scale is not None else default_contact_scale
        initial_scale = args.initial_scale if args.initial_scale is not None else default_initial_scale
        raw_out = pack_nedw_raw(
            row_major,
            version=args.version,
            contact_scale=contact_scale,
            initial_scale=initial_scale,
        )
        out_bytes = raw_out if args.no_gzip else gzip.compress(raw_out, compresslevel=9, mtime=0)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_bytes(out_bytes)
        report = _verify_against_source(
            out_bytes,
            row_major,
            expected_sha256=args.expected_sha256,
            expected_raw_sha256=args.expected_raw_sha256,
        )

    if args.verify:
        print(
            f"NEDW v{report['version']} verified: params={report['param_count']}, "
            f"contact_scale={report['contact_scale']:.6g}, initial_scale={report['initial_scale']:.8g}, "
            f"file={report['file_bytes']} B (sha256={report['file_sha256']}), "
            f"raw={report['raw_bytes']} B (sha256={report['raw_sha256']}), "
            f"max_abs_err={report['max_abs_err']:.6e}, rms_err={report['rms_err']:.6e}"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
