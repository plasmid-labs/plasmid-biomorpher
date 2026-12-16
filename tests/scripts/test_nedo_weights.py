"""Unit and integration tests for NeDO weight exporter (`export-nedo-weights.py`)
and clean-room procedural trainer (`train-cleanroom-nedo.py`).

Compatible with both `python3 -m unittest` and `pytest`.
"""

from __future__ import annotations

import ast
from collections import OrderedDict
import contextlib
import gzip
import hashlib
import importlib.util
import io
import math
from pathlib import Path
import pickle
import py_compile
import re
import struct
import subprocess
import sys
import tempfile
from types import ModuleType
import unittest
import zipfile

REPO_ROOT = Path(__file__).resolve().parents[2]


class _LocalContracts:
    PROVENANCE_DIGESTS = {
        "nedw_v2_f16_gzip": {
            "bytes": 210327,
            "sha256": "d7b3246e0ec4f3617a744157a2c0bc24ae71943cf7d00684c474d5965b26371f",
        },
        "nedw_v2_f16_raw": {
            "bytes": 227168,
            "sha256": "2c3546c431780a98f69d4356a7dca120ef665c8bd293b73174d268c1e4831b51",
        },
    }
    _INTERLEAVE_SPECS = (
        (960, 96, 96),
        (10464, 96, 96),
        (19968, 96, 384),
        (57216, 384, 96),
        (94368, 96, 96),
    )
    _FORBIDDEN_ASSET_RE = re.compile(
        r"(?:smplx|smpl_|_smpl|smpl\b|makehuman|contourcraft|(?<![a-z0-9])hood(?![a-z0-9])|vto[_-]?data|vto_dataset)",
        re.IGNORECASE,
    )
    _NEGATIVE_POLICY_RE = re.compile(
        r"(?:\b(?:zero|no|without|never|avoid|forbid|exclude|clean[- ]room|prohibit)\b|(?<![a-z0-9])non-)",
        re.IGNORECASE,
    )

    @classmethod
    def scan_cleanroom_policy(cls, script_text: str) -> list[str]:
        tree = ast.parse(script_text)
        findings: list[str] = []
        docstring_nodes: set[int] = set()
        for node in ast.walk(tree):
            if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
                if (
                    node.body
                    and isinstance(node.body[0], ast.Expr)
                    and isinstance(node.body[0].value, ast.Constant)
                    and isinstance(node.body[0].value.value, str)
                ):
                    docstring_nodes.add(id(node.body[0].value))

        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if cls._FORBIDDEN_ASSET_RE.search(alias.name):
                        findings.append(f"line {node.lineno}: forbidden import {alias.name!r}")
            elif isinstance(node, ast.ImportFrom):
                mod = node.module or ""
                names = [a.name for a in node.names]
                if cls._FORBIDDEN_ASSET_RE.search(mod) or any(cls._FORBIDDEN_ASSET_RE.search(n) for n in names):
                    findings.append(f"line {node.lineno}: forbidden import-from {mod!r} ({names})")
            elif isinstance(node, ast.Constant) and isinstance(node.value, str):
                val = node.value
                if not cls._FORBIDDEN_ASSET_RE.search(val):
                    continue
                is_url = "http://" in val or "https://" in val
                is_path = "/" in val or "\\" in val or bool(
                    re.search(r"\.(?:pkl|npz|pt|pth|obj|ply|fbx|glb|gltf|zip|tar|gz)\b", val, re.IGNORECASE)
                )
                if is_url or (is_path and not cls._NEGATIVE_POLICY_RE.search(val)):
                    findings.append(f"line {node.lineno}: forbidden dataset/asset reference {val!r}")
                elif not (id(node) in docstring_nodes and cls._NEGATIVE_POLICY_RE.search(val)):
                    if not cls._NEGATIVE_POLICY_RE.search(val):
                        findings.append(f"line {node.lineno}: forbidden reference in string literal {val!r}")
        return findings

    @staticmethod
    def f32_to_f16_bits(val: float) -> int:
        return struct.unpack("<H", struct.pack("<e", float(val)))[0]

    @classmethod
    def interleave_dense_weights(cls, weights: list[float]) -> list[float]:
        out = list(weights)
        for offset, in_cols, out_cols in cls._INTERLEAVE_SPECS:
            r = offset
            for o in range(0, out_cols, 32):
                for ic in range(in_cols):
                    for s in range(16):
                        c = offset + (o + s) * in_cols + ic
                        out[r] = weights[c]
                        out[r + 1] = weights[c + 16 * in_cols]
                        r += 2
        return out

    @classmethod
    def deinterleave_dense_weights(cls, weights: list[float]) -> list[float]:
        dst = list(weights)
        for offset, in_cols, out_cols in cls._INTERLEAVE_SPECS:
            r = offset
            for o in range(0, out_cols, 32):
                for ic in range(in_cols):
                    for s in range(16):
                        c = offset + (o + s) * in_cols + ic
                        dst[c] = weights[r]
                        dst[c + 16 * in_cols] = weights[r + 1]
                        r += 2
        return dst

    @classmethod
    def validate_nedw_asset(
        cls,
        path: Path,
        *,
        expected_version: int | None = None,
        verify_shipped_v2_provenance: bool = False,
    ) -> dict[str, object]:
        blob = path.read_bytes()
        gz_sha = hashlib.sha256(blob).hexdigest()
        was_gz = blob[:2] == b"\x1f\x8b"
        payload = gzip.decompress(blob) if was_gz else blob
        raw_sha = hashlib.sha256(payload).hexdigest()
        magic, version, param_count, contact_scale, initial_scale = struct.unpack_from("<4sIIff", payload, 0)
        if magic != b"NEDW" or version not in (1, 2) or param_count != 113574:
            raise ValueError(f"Invalid NEDW header: {magic!r} v{version} params={param_count}")
        if not (math.isfinite(contact_scale) and contact_scale > 0.0 and math.isfinite(initial_scale) and initial_scale > 0.0):
            raise ValueError("Invalid NEDW scales")
        expected_size = 20 + param_count * (2 if version == 2 else 4)
        if len(payload) != expected_size:
            raise ValueError(f"Size mismatch: {len(payload)} != {expected_size}")
        if expected_version is not None and version != expected_version:
            raise ValueError(f"Version mismatch: {version} != {expected_version}")
        fmt = f"<{param_count}e" if version == 2 else f"<{param_count}f"
        weights = list(struct.unpack_from(fmt, payload, 20))
        if not all(math.isfinite(v) for v in weights):
            raise ValueError("Non-finite weights")
        if verify_shipped_v2_provenance:
            if gz_sha != cls.PROVENANCE_DIGESTS["nedw_v2_f16_gzip"]["sha256"]:
                raise ValueError("Shipped gzip SHA-256 mismatch")
            if raw_sha != cls.PROVENANCE_DIGESTS["nedw_v2_f16_raw"]["sha256"]:
                raise ValueError("Shipped raw SHA-256 mismatch")
        row_major = cls.deinterleave_dense_weights(weights) if version == 2 else weights
        return {
            "version": version,
            "param_count": param_count,
            "raw_size": len(payload),
            "raw_sha256": raw_sha,
            "compressed_sha256": gz_sha,
            "row_major_weights": row_major,
        }


contracts = _LocalContracts

EXPORT_SCRIPT = REPO_ROOT / "scripts" / "export-nedo-weights.py"
TRAIN_SCRIPT = REPO_ROOT / "scripts" / "train-cleanroom-nedo.py"
SHIPPED_ASSET = REPO_ROOT / "public" / "assets" / "nedo_weights_9d_f16.nedw.gz"

_SCRATCH_DIR = (
    Path("/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox")
    / "c82d510e-feb0-4d24-b92f-94d5cf064cb5"
    / "scratch"
)
_CACHED_PT = _SCRATCH_DIR / "nedo_repo" / "checkpoints" / "2026-12-05.pt"
_CACHED_F32 = _SCRATCH_DIR / "nedo_webgpu" / "weights_9d_f32.nedo"
_CACHED_F16 = _SCRATCH_DIR / "nedo_webgpu" / "weights_9d_f16.nedo"

_HAS_TORCH = importlib.util.find_spec("torch") is not None


def _load_script_module(name: str, path: Path) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Failed to load module spec from {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


exporter = _load_script_module("biomorph_export_nedo_weights", EXPORT_SCRIPT)
trainer = _load_script_module("biomorph_train_cleanroom_nedo", TRAIN_SCRIPT)


class _GlobalRef:
    def __init__(self, module: str, name: str) -> None:
        self.module = module
        self.name = name


class _CallRef:
    def __init__(self, fn_ref: _GlobalRef, args: tuple[object, ...]) -> None:
        self.fn_ref = fn_ref
        self.args = args


class _StorageRef:
    def __init__(self, storage_name: str, key: str, numel: int) -> None:
        self.storage_name = storage_name
        self.key = key
        self.numel = numel


class _SyntheticPtPickler(pickle._Pickler):  # type: ignore[name-defined]
    """Pure-stdlib protocol-2 pickler that emits PyTorch ZIP persistent storage IDs."""

    dispatch = dict(pickle._Pickler.dispatch)  # type: ignore[attr-defined]

    def __init__(self, file_obj: io.BytesIO) -> None:
        super().__init__(file_obj, protocol=2)

    def _save_global_ref(self, obj: _GlobalRef) -> None:
        self.write(pickle.GLOBAL + f"{obj.module}\n{obj.name}\n".encode("ascii"))
        self.memoize(obj)

    def _save_call_ref(self, obj: _CallRef) -> None:
        self.save(obj.fn_ref)
        self.save(obj.args)
        self.write(pickle.REDUCE)
        self.memoize(obj)

    dispatch[_GlobalRef] = _save_global_ref
    dispatch[_CallRef] = _save_call_ref

    def persistent_id(self, obj: object) -> object:
        if isinstance(obj, _StorageRef):
            return ("storage", _GlobalRef("torch", obj.storage_name), obj.key, "cpu", obj.numel)
        return None


def _f32_to_bf16_u16(val: float) -> int:
    bits = struct.unpack("<I", struct.pack("<f", float(val)))[0]
    return (bits >> 16) & 0xFFFF


def _c_strides(shape: tuple[int, ...]) -> tuple[int, ...]:
    if not shape:
        return ()
    strides = [1] * len(shape)
    for i in range(len(shape) - 2, -1, -1):
        strides[i] = strides[i + 1] * shape[i + 1]
    return tuple(strides)


def _deterministic_row_major() -> list[float]:
    vals: list[float] = []
    for i in range(exporter.NEDW_PARAM_COUNT):
        vals.append(math.sin(i * 0.0137) * 0.8 + math.cos(i * 0.0029) * 0.35)
    return vals


def _build_synthetic_pt_zip(
    path: Path,
    row_major: list[float],
    *,
    initial_scale: float = 1e-4,
) -> list[float]:
    """Create a valid PyTorch ZIP `.pt` archive purely in stdlib Python.

    Exercises FloatStorage, HalfStorage, BFloat16Storage, non-contiguous strides,
    `OrderedDict`, `_rebuild_tensor_v2`, `_rebuild_parameter`, `torch.Size`, `module.`
    key prefixes, `state_dict` nesting, and non-tensor metadata entries.
    """
    expected_row_major: list[float] = []
    state_dict: OrderedDict[str, object] = OrderedDict()
    storage_blobs: dict[str, bytes] = {}
    cursor = 0

    for idx, (torch_key, shape, _) in enumerate(exporter.TENSOR_SPECS):
        count = 1
        for d in shape:
            count *= d
        raw_slice = row_major[cursor : cursor + count]
        cursor += count

        storage_key = str(idx)
        strides = _c_strides(shape)
        storage_type = "FloatStorage"

        if torch_key == "blocks.0.norm1.weight":
            storage_type = "HalfStorage"
            storage_blobs[storage_key] = struct.pack(f"<{count}e", *raw_slice)
            effective_vals = list(struct.unpack(f"<{count}e", storage_blobs[storage_key]))
        elif torch_key == "output_norm.weight":
            storage_type = "BFloat16Storage"
            bf_u16 = [_f32_to_bf16_u16(v) for v in raw_slice]
            storage_blobs[storage_key] = struct.pack(f"<{count}H", *bf_u16)
            effective_vals = [exporter._bf16_bits_to_f32(u) for u in bf_u16]
        elif torch_key == "direction_head.2.weight":
            # Store transposed (column-major) with stride (1, rows) to verify strided decoder
            rows, cols = shape
            strides = (1, rows)
            transposed = [raw_slice[r * cols + c] for c in range(cols) for r in range(rows)]
            storage_blobs[storage_key] = struct.pack(f"<{count}f", *transposed)
            effective_vals = list(struct.unpack(f"<{count}f", struct.pack(f"<{count}f", *raw_slice)))
        else:
            storage_blobs[storage_key] = struct.pack(f"<{count}f", *raw_slice)
            effective_vals = list(struct.unpack(f"<{count}f", storage_blobs[storage_key]))

        expected_row_major.extend(effective_vals)

        size_obj = _CallRef(_GlobalRef("torch", "Size"), (list(shape),))
        tensor_obj = _CallRef(
            _GlobalRef("torch._utils", "_rebuild_tensor_v2"),
            (_StorageRef(storage_type, storage_key, count), 0, size_obj, strides, False, OrderedDict()),
        )
        if idx % 2 == 0:
            tensor_obj = _CallRef(
                _GlobalRef("torch._utils", "_rebuild_parameter"),
                (tensor_obj, False, OrderedDict()),
            )
        dict_key = f"module.{torch_key}" if idx % 3 == 0 else torch_key
        state_dict[dict_key] = tensor_obj

    # Non-tensor metadata inside state_dict should be skipped cleanly
    state_dict["metadata_step"] = 7  # type: ignore[assignment]

    ckpt_obj = {
        "network": None,
        "state_dict": state_dict,
        "config": {"network": {"width": 96, "depth": 1, "initial_scale": initial_scale}},
    }

    pkl_buf = io.BytesIO()
    _SyntheticPtPickler(pkl_buf).dump(ckpt_obj)

    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_STORED) as zf:
        zf.writestr("archive/byteorder", "little")
        zf.writestr("archive/data.pkl", pkl_buf.getvalue())
        for storage_key, blob in storage_blobs.items():
            zf.writestr(f"archive/data/{storage_key}", blob)

    return expected_row_major


def _count_strict_tri_intersections(pos: "object", faces: "object") -> int:
    """Detect interior triangle-triangle crossings between non-seam triangles."""
    verts = pos.detach().cpu().tolist()
    tris = faces.detach().cpu().tolist()

    def sub(a: list[float], b: list[float]) -> list[float]:
        return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]

    def dot(a: list[float], b: list[float]) -> float:
        return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

    def cross(a: list[float], b: list[float]) -> list[float]:
        return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

    def dist_sq(a: list[float], b: list[float]) -> float:
        dx, dy, dz = a[0] - b[0], a[1] - b[1], a[2] - b[2]
        return dx * dx + dy * dy + dz * dz

    def seg_hits_tri(p0: list[float], p1: list[float], t0: list[float], t1: list[float], t2: list[float]) -> bool:
        e1 = sub(t1, t0)
        e2 = sub(t2, t0)
        d = sub(p1, p0)
        h = cross(d, e2)
        det = dot(e1, h)
        if abs(det) < 1e-10:
            return False
        inv_det = 1.0 / det
        s = sub(p0, t0)
        u = inv_det * dot(s, h)
        if u <= 1e-5 or u >= 1.0 - 1e-5:
            return False
        q = cross(s, e1)
        v = inv_det * dot(d, q)
        if v <= 1e-5 or u + v >= 1.0 - 1e-5:
            return False
        t = inv_det * dot(e2, q)
        return 1e-5 < t < 1.0 - 1e-5

    count = 0
    for i in range(len(tris)):
        ti = tris[i]
        pi = [verts[idx] for idx in ti]
        for j in range(i + 1, len(tris)):
            tj = tris[j]
            if set(ti) & set(tj):
                continue
            # Ignore seam-touching triangles whose vertices coincide geometrically
            if any(dist_sq(a, b) < 1e-10 for a in pi for b in (verts[idx] for idx in tj)):
                continue
            pj = [verts[idx] for idx in tj]
            if (
                seg_hits_tri(pi[0], pi[1], pj[0], pj[1], pj[2])
                or seg_hits_tri(pi[1], pi[2], pj[0], pj[1], pj[2])
                or seg_hits_tri(pi[2], pi[0], pj[0], pj[1], pj[2])
                or seg_hits_tri(pj[0], pj[1], pi[0], pi[1], pi[2])
                or seg_hits_tri(pj[1], pj[2], pi[0], pi[1], pi[2])
                or seg_hits_tri(pj[2], pj[0], pi[0], pi[1], pi[2])
            ):
                count += 1
    return count


class TestCleanroomAndCli(unittest.TestCase):
    def test_py_compile_scripts(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            for idx, path in enumerate((EXPORT_SCRIPT, TRAIN_SCRIPT)):
                cfile = Path(tmp) / f"mod_{idx}.pyc"
                py_compile.compile(str(path), cfile=str(cfile), doraise=True)
                self.assertTrue(cfile.is_file())

    def test_cleanroom_ast_policy_and_zero_external_urls(self) -> None:
        for script_path in (EXPORT_SCRIPT, TRAIN_SCRIPT):
            text = script_path.read_text(encoding="utf-8")
            findings = contracts.scan_cleanroom_policy(text)
            self.assertEqual(findings, [], msg=f"{script_path.name}: {findings}")
            self.assertNotIn("http://", text)
            self.assertNotIn("https://", text)
            for ext in (".npz", ".obj", ".ply", ".fbx", ".gltf", ".glb"):
                self.assertNotIn(ext, text.lower())

    def test_export_cli_help_without_torch(self) -> None:
        code = (
            "import sys, runpy; sys.modules['torch'] = None; "
            f"sys.argv = [{str(EXPORT_SCRIPT)!r}, '--help']; "
            f"runpy.run_path({str(EXPORT_SCRIPT)!r}, run_name='__main__')"
        )
        proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=False)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("--verify", proc.stdout)

    def test_train_cli_help_dry_run_and_blocked_torch(self) -> None:
        help_code = (
            "import sys, runpy; sys.modules['torch'] = None; "
            f"sys.argv = [{str(TRAIN_SCRIPT)!r}, '--help']; "
            f"runpy.run_path({str(TRAIN_SCRIPT)!r}, run_name='__main__')"
        )
        p_help = subprocess.run([sys.executable, "-c", help_code], capture_output=True, text=True, check=False)
        self.assertEqual(p_help.returncode, 0, p_help.stderr)
        self.assertIn("--dry-run", p_help.stdout)

        dry_code = (
            "import sys, runpy; sys.modules['torch'] = None; "
            f"sys.argv = [{str(TRAIN_SCRIPT)!r}, '--dry-run']; "
            f"runpy.run_path({str(TRAIN_SCRIPT)!r}, run_name='__main__')"
        )
        p_dry = subprocess.run([sys.executable, "-c", dry_code], capture_output=True, text=True, check=False)
        self.assertEqual(p_dry.returncode, 0, p_dry.stderr)
        self.assertIn("tensors=24", p_dry.stdout)
        self.assertIn("params=113574", p_dry.stdout)

        train_code = (
            "import sys, runpy; sys.modules['torch'] = None; "
            f"sys.argv = [{str(TRAIN_SCRIPT)!r}, '--steps', '1']; "
            f"sys.exit(runpy.run_path({str(TRAIN_SCRIPT)!r}, run_name='__main__'))"
        )
        p_blocked = subprocess.run([sys.executable, "-c", train_code], capture_output=True, text=True, check=False)
        self.assertEqual(p_blocked.returncode, 1)
        self.assertIn("PyTorch", p_blocked.stderr)

    def test_train_cli_rejects_nonpositive_bounds(self) -> None:
        bad_invocations = (
            ["--steps", "0"],
            ["--iters-per-step", "0"],
            ["--rollout-steps", "0"],
            ["--batch-scenes", "0"],
            ["--lr", "0"],
            ["--lr", "-1e-3"],
            ["--lr", "nan"],
        )
        for argv in bad_invocations:
            with contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as cm:
                    trainer.parse_args(argv)
            self.assertEqual(cm.exception.code, 2)

        proc = subprocess.run(
            [sys.executable, str(TRAIN_SCRIPT), "--rollout-steps", "0"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertNotEqual(proc.returncode, 0)
        self.assertNotIn("Traceback", proc.stderr)
        self.assertIn("--rollout-steps must be >= 1", proc.stderr)


class TestExporterStdlibAndContracts(unittest.TestCase):
    def test_interleave_deinterleave_invertibility_and_contract_parity(self) -> None:
        src = _deterministic_row_major()
        interleaved = exporter.interleave_weights(src)
        self.assertEqual(interleaved, contracts.interleave_dense_weights(src))
        recovered = exporter.deinterleave_weights(interleaved)
        self.assertEqual(recovered, src)
        self.assertEqual(recovered, contracts.deinterleave_dense_weights(interleaved))

    def test_stdlib_pt_roundtrip_v2_v1_and_no_double_interleave(self) -> None:
        row_major = _deterministic_row_major()
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            pt_path = tmp / "synthetic.pt"
            expected_row_major = _build_synthetic_pt_zip(pt_path, row_major, initial_scale=1e-4)

            v2_a = tmp / "out_a.nedw.gz"
            v2_b = tmp / "out_b.nedw.gz"
            rc_a = exporter.main(
                ["--no-torch", "--input", str(pt_path), "--output", str(v2_a), "--version", "2", "--verify"]
            )
            rc_b = exporter.main(
                ["--no-torch", "--input", str(pt_path), "--output", str(v2_b), "--version", "2"]
            )
            self.assertEqual(rc_a, 0)
            self.assertEqual(rc_b, 0)

            bytes_a = v2_a.read_bytes()
            bytes_b = v2_b.read_bytes()
            self.assertEqual(bytes_a, bytes_b)  # Deterministic gzip mtime=0

            parsed_v2 = contracts.validate_nedw_asset(v2_a, expected_version=2)
            self.assertEqual(parsed_v2["raw_size"], exporter.NEDW_V2_BYTES)

            # Bit-exact verification of IEEE-754 RNE binary16 + 16-channel vec2 interleaving
            raw_v2 = gzip.decompress(bytes_a)
            actual_u16 = struct.unpack_from(f"<{exporter.NEDW_PARAM_COUNT}H", raw_v2, 20)
            expected_interleaved = contracts.interleave_dense_weights(expected_row_major)
            expected_u16 = tuple(contracts.f32_to_f16_bits(v) for v in expected_interleaved)
            self.assertEqual(actual_u16, expected_u16)

            # Verify SHA-256 assertions pass and fail accurately
            sha_gz = hashlib.sha256(bytes_a).hexdigest()
            sha_raw = hashlib.sha256(raw_v2).hexdigest()
            self.assertEqual(
                exporter.main(
                    [
                        "--input",
                        str(v2_a),
                        "--verify",
                        "--expected-sha256",
                        sha_gz,
                        "--expected-raw-sha256",
                        sha_raw,
                    ]
                ),
                0,
            )
            with self.assertRaises(ValueError):
                exporter.main(["--input", str(v2_a), "--verify", "--expected-sha256", "0" * 64])

            # v2 -> v2 re-export MUST NOT double-interleave
            re_v2 = tmp / "re_v2.nedw.gz"
            self.assertEqual(exporter.main(["--input", str(v2_a), "--output", str(re_v2), "--verify"]), 0)
            self.assertEqual(re_v2.read_bytes(), bytes_a)

            # v1 FP32 uncompressed export
            v1_path = tmp / "out_v1.nedw"
            self.assertEqual(
                exporter.main(
                    ["--no-torch", "--input", str(pt_path), "--output", str(v1_path), "--version", "1", "--no-gzip"]
                ),
                0,
            )
            parsed_v1 = contracts.validate_nedw_asset(v1_path, expected_version=1)
            self.assertEqual(parsed_v1["raw_size"], exporter.NEDW_V1_BYTES)
            self.assertEqual(parsed_v1["row_major_weights"], expected_row_major)

    def test_hardening_and_security_guards(self) -> None:
        row_major = _deterministic_row_major()

        # NaN / Inf / FP16 overflow in pack_nedw_raw
        for bad_val in (float("nan"), float("inf"), float("-inf")):
            bad_vec = list(row_major)
            bad_vec[500] = bad_val
            for version in (1, 2):
                with self.assertRaises(ValueError):
                    exporter.pack_nedw_raw(bad_vec, version=version)

        overflow_vec = list(row_major)
        overflow_vec[500] = 70000.0
        with self.assertRaises(ValueError):
            exporter.pack_nedw_raw(overflow_vec, version=2)
        self.assertEqual(len(exporter.pack_nedw_raw(overflow_vec, version=1)), exporter.NEDW_V1_BYTES)

        # Corrupted gzip / bad header / truncated payloads raise ValueError cleanly
        with self.assertRaises(ValueError):
            exporter.read_nedw_bytes(b"\x1f\x8b\x08\x00not_valid_gzip_stream")
        with self.assertRaises(ValueError):
            exporter.read_nedw_bytes(b"SHORT")
        valid_raw = exporter.pack_nedw_raw(row_major, version=2)
        with self.assertRaises(ValueError):
            exporter.read_nedw_bytes(b"NOPE" + valid_raw[4:])
        with self.assertRaises(ValueError):
            exporter.read_nedw_bytes(valid_raw[:-4])

        # Strided storage OOB / negative offset raises ValueError (not raw struct.error)
        storage = exporter._LoadedStorage(
            storage_type=exporter._STORAGE_TYPES["FloatStorage"],
            data=struct.pack("<4f", 1.0, 2.0, 3.0, 4.0),
            endian="<",
        )
        with self.assertRaises(ValueError):
            exporter._decode_storage_tensor(storage, 0, (2, 2), (1, 10))
        with self.assertRaises(ValueError):
            exporter._decode_storage_tensor(storage, -1, (2, 2), (2, 1))

        # Symmetric is_torch=True metadata skip & explicit key lookup (no truthy `or` fallthrough)
        class _FakeTensor:
            def __init__(self, val: float) -> None:
                self.shape = (1,)
                self._val = val

            def detach(self) -> "_FakeTensor":
                return self

            def cpu(self) -> "_FakeTensor":
                return self

            def float(self) -> "_FakeTensor":
                return self

            def contiguous(self) -> "_FakeTensor":
                return self

            def reshape(self, *_args: int) -> "_FakeTensor":
                return self

            def tolist(self) -> list[float]:
                return [self._val]

        norm_map, _ = exporter._extract_from_ckpt_obj(
            {"network": {"module.a": _FakeTensor(1.5), "meta_epoch": 12}},
            is_torch=True,
        )
        self.assertEqual(list(norm_map.keys()), ["a"])
        empty_net_map, _ = exporter._extract_from_ckpt_obj(
            {"network": {}, "a": _FakeTensor(2.0)},
            is_torch=True,
        )
        self.assertEqual(empty_net_map, {})

        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)

            # Malicious pickle global rejected
            evil_pkl = io.BytesIO()
            _SyntheticPtPickler(evil_pkl).dump(
                _CallRef(_GlobalRef("os", "system"), ("echo unsafe",))
            )
            evil_pt = tmp / "evil.pt"
            with zipfile.ZipFile(evil_pt, "w") as zf:
                zf.writestr("archive/data.pkl", evil_pkl.getvalue())
            with self.assertRaises(pickle.UnpicklingError):
                exporter.load_pt_stdlib(evil_pt)

            # `--input <.pt> --verify` without `--output` raises actionable error cleanly
            good_pt = tmp / "good.pt"
            _build_synthetic_pt_zip(good_pt, row_major)
            with self.assertRaises((SystemExit, ValueError)) as cm:
                exporter.main(["--input", str(good_pt), "--verify"])
            self.assertIn("--output", str(cm.exception))
            self.assertNotIn("PK", str(cm.exception))

    def test_shipped_nedw_asset_provenance_and_cli(self) -> None:
        self.assertTrue(SHIPPED_ASSET.is_file(), f"Missing {SHIPPED_ASSET}")
        parsed = contracts.validate_nedw_asset(SHIPPED_ASSET, verify_shipped_v2_provenance=True)
        self.assertEqual(parsed["version"], 2)
        self.assertEqual(parsed["param_count"], 113574)

        expected_gz_sha = contracts.PROVENANCE_DIGESTS["nedw_v2_f16_gzip"]["sha256"]
        expected_raw_sha = contracts.PROVENANCE_DIGESTS["nedw_v2_f16_raw"]["sha256"]
        proc = subprocess.run(
            [
                sys.executable,
                str(EXPORT_SCRIPT),
                "--input",
                str(SHIPPED_ASSET),
                "--verify",
                "--expected-sha256",
                expected_gz_sha,
                "--expected-raw-sha256",
                expected_raw_sha,
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("NEDW v2 verified", proc.stdout)
        self.assertIn(expected_gz_sha, proc.stdout)
        self.assertIn(expected_raw_sha, proc.stdout)

    @unittest.skipUnless(
        _CACHED_PT.is_file() and _CACHED_F32.is_file() and _CACHED_F16.is_file(),
        "cached upstream scratch artifacts not present",
    )
    def test_optional_cached_upstream_artifacts_reexport(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            pt_out = tmp / "from_pt.nedw.gz"
            rc = exporter.main(
                [
                    "--no-torch",
                    "--input",
                    str(_CACHED_PT),
                    "--output",
                    str(pt_out),
                    "--version",
                    "2",
                    "--verify",
                    "--expected-sha256",
                    "94d25b9032ddf05c7b325190b6bd99ae681b8b3f747f2378f823e7ba160c19b2",
                    "--expected-raw-sha256",
                    "edbb78aa6be93b410d028f13adeade8d353923379e07c5ca124eb5f485ff5942",
                ]
            )
            self.assertEqual(rc, 0)

            f32_raw_out = tmp / "from_f32.nedw"
            self.assertEqual(
                exporter.main(
                    [
                        "--input",
                        str(_CACHED_F32),
                        "--output",
                        str(f32_raw_out),
                        "--version",
                        "2",
                        "--no-gzip",
                        "--verify",
                        "--expected-raw-sha256",
                        contracts.PROVENANCE_DIGESTS["nedw_v2_f16_raw"]["sha256"],
                    ]
                ),
                0,
            )
            self.assertEqual(f32_raw_out.read_bytes(), gzip.decompress(SHIPPED_ASSET.read_bytes()))


@unittest.skipUnless(_HAS_TORCH, "torch not installed")
class TestCleanroomTrainerTorch(unittest.TestCase):
    def test_cpu_training_smoke_and_exporter_parity(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            pt_out = tmp / "trained.pt"
            nedw_out = tmp / "trained.nedw.gz"
            reexported = tmp / "reexported.nedw.gz"

            proc = subprocess.run(
                [
                    sys.executable,
                    str(TRAIN_SCRIPT),
                    "--steps",
                    "2",
                    "--iters-per-step",
                    "4",
                    "--rollout-steps",
                    "2",
                    "--batch-scenes",
                    "2",
                    "--seed",
                    "7",
                    "--device",
                    "cpu",
                    "--save-pt",
                    str(pt_out),
                    "--export-nedw",
                    str(nedw_out),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertIn("norm_delta_E=", proc.stdout)
            self.assertTrue(pt_out.is_file())
            self.assertTrue(nedw_out.is_file())

            contracts.validate_nedw_asset(nedw_out, expected_version=2)

            rc = exporter.main(
                ["--no-torch", "--input", str(pt_out), "--output", str(reexported), "--version", "2", "--verify"]
            )
            self.assertEqual(rc, 0)
            self.assertEqual(nedw_out.read_bytes(), reexported.read_bytes())

    def test_bug1_biomorph_surface_and_chest_mask_mirror_symmetry(self) -> None:
        rt = trainer.build_cleanroom_runtime("cpu")
        torch = rt.torch
        seg_u, seg_v = 24, 24
        stride = seg_v + 1
        half_v = seg_v // 2

        for part in trainer.BIOMORPH_PARTS:
            for gender in (0.05, 0.95):
                params = rt.AnatomyParams(
                    part=part,
                    gender=gender,
                    chest_volume=1.35,
                    breast_spacing=0.45,
                    breast_ptosis=0.35,
                    muscle=0.6,
                    fat=0.4,
                    girth=1.05,
                    age=32.0,
                )
                frames, _faces = rt.build_body_trajectory(params, rollout_steps=2, dt=1.0 / 240.0, seg_u=seg_u, seg_v=seg_v)
                frame0 = frames[0]
                max_x_err = 0.0
                max_yz_err = 0.0
                for j in range(seg_u + 1):
                    for i in range(half_v + 1):
                        l_idx = j * stride + i
                        r_idx = j * stride + (seg_v - i)
                        max_x_err = max(max_x_err, float((frame0[l_idx, 0] + frame0[r_idx, 0]).abs().item()))
                        max_yz_err = max(
                            max_yz_err,
                            float((frame0[l_idx, 1] - frame0[r_idx, 1]).abs().item()),
                            float((frame0[l_idx, 2] - frame0[r_idx, 2]).abs().item()),
                        )
                self.assertLess(max_x_err, 1e-5, f"{part} gender={gender} x mirror err={max_x_err}")
                self.assertLess(max_yz_err, 1e-5, f"{part} gender={gender} y/z mirror err={max_yz_err}")

                # Direct float32 call to evaluate_biomorph_surface must also be symmetric
                u32 = torch.linspace(0.0, 1.0, seg_u + 1, dtype=torch.float32)
                theta32 = math.pi + torch.linspace(0.0, 1.0, seg_v + 1, dtype=torch.float32) * (2.0 * math.pi)
                ug32, tg32 = torch.meshgrid(u32, theta32, indexing="ij")
                surf32 = rt.evaluate_biomorph_surface(ug32, tg32, params)
                mir_x = (surf32[:, : half_v + 1, 0] + surf32[:, range(seg_v, half_v - 1, -1), 0]).abs().max().item()
                mir_z = (surf32[:, : half_v + 1, 2] - surf32[:, range(seg_v, half_v - 1, -1), 2]).abs().max().item()
                self.assertLess(mir_x, 1e-5)
                self.assertLess(mir_z, 1e-5)

        # Verify torso breathing chest_mask symmetry (no yaw/sway)
        import random

        orig_uniform = random.uniform
        try:
            def fixed_uniform(a: float, b: float) -> float:
                # Zero sway/bounce/yaw, non-zero breath amplitude
                if abs(a + 0.08) < 1e-9 or b < 0.02:
                    return 0.0
                if abs(a - 0.002) < 1e-9 and abs(b - 0.008) < 1e-9:
                    return 0.01
                return 2.0

            random.uniform = fixed_uniform  # type: ignore[assignment]
            torso_p = rt.AnatomyParams("torso", 0.9, 1.0, 0.45, 0.2, 0.5, 0.3, 1.0, 28.0)
            frames, _ = rt.build_body_trajectory(torso_p, rollout_steps=2, dt=1.0 / 60.0, seg_u=seg_u, seg_v=seg_v)
            f_breath = frames[1]
            for j in range(seg_u + 1):
                for i in range(half_v + 1):
                    l_idx = j * stride + i
                    r_idx = j * stride + (seg_v - i)
                    self.assertLess(float((f_breath[l_idx, 2] - f_breath[r_idx, 2]).abs().item()), 1e-5)
        finally:
            random.uniform = orig_uniform  # type: ignore[assignment]

    def test_bug2_query_body_contact_pole_unit_normals(self) -> None:
        rt = trainer.build_cleanroom_runtime("cpu")
        torch = rt.torch
        for part in trainer.BIOMORPH_PARTS:
            params = rt.AnatomyParams(part, 0.3, 1.1, 0.45, 0.3, 0.5, 0.35, 1.0, 30.0)
            frames, body_faces = rt.build_body_trajectory(params, rollout_steps=1, dt=1.0 / 240.0)
            b0, b1 = frames[0], frames[1]
            y_min = float(b1[:, 1].min().item())
            y_max = float(b1[:, 1].max().item())
            probes = torch.tensor(
                [
                    [0.0, y_max + 0.005, 0.0],
                    [0.0, y_max - 0.002, 0.001],
                    [0.0, y_min - 0.005, 0.0],
                    [0.0, y_min + 0.002, -0.001],
                    [0.003, y_max, -0.003],
                    [-0.003, y_min, 0.003],
                ],
                dtype=torch.float32,
            )
            c_pt, c_n, b_disp = rt.query_body_contact(probes, b0, b1, body_faces)
            self.assertTrue(torch.isfinite(c_pt).all())
            self.assertTrue(torch.isfinite(c_n).all())
            self.assertTrue(torch.isfinite(b_disp).all())
            norms = c_n.norm(dim=-1)
            self.assertTrue((norms > 0.99).all(), f"{part} pole normal norms={norms.tolist()}")

    def test_defect3_garment_symmetry_and_zero_self_intersections(self) -> None:
        rt = trainer.build_cleanroom_runtime("cpu")
        part_map = {
            "drape_sheet": "torso",
            "torso_panel_wrap": "torso",
            "limb_sleeve_band": "arm",
        }
        for garment_kind, part in part_map.items():
            params = rt.AnatomyParams(part, 0.25, 1.2, 0.45, 0.3, 0.5, 0.35, 1.0, 29.0)
            frames, _ = rt.build_body_trajectory(params, rollout_steps=1, dt=1.0 / 240.0)
            garment = rt.build_procedural_garment(frames[0], params, garment_kind)

            tri = garment.rest[garment.faces]
            areas = 0.5 * rt.torch.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0], dim=-1).norm(dim=-1)
            self.assertTrue((areas > 1e-10).all(), f"{garment_kind} degenerate area")
            self.assertEqual(
                _count_strict_tri_intersections(garment.rest, garment.faces),
                0,
                f"{garment_kind} had rest self-intersection",
            )

            rest = garment.rest
            pinned = garment.pinned
            if garment_kind == "drape_sheet":
                nx, nz = 12, 12
                for ix in range(nx // 2):
                    for iz in range(nz):
                        l_idx = ix * nz + iz
                        r_idx = (nx - 1 - ix) * nz + iz
                        self.assertLess(float((rest[l_idx, 0] + rest[r_idx, 0]).abs().item()), 1e-5)
                        self.assertLess(float((rest[l_idx, 1:] - rest[r_idx, 1:]).abs().max().item()), 1e-5)
                        self.assertEqual(bool(pinned[l_idx]), bool(pinned[r_idx]))
            elif garment_kind == "torso_panel_wrap":
                nu, nv = 10, 8
                panel_v = nu * nv
                for base in (0, panel_v):
                    for j in range(nu):
                        for i in range(nv // 2):
                            l_idx = base + j * nv + i
                            r_idx = base + j * nv + (nv - 1 - i)
                            self.assertLess(float((rest[l_idx, 0] + rest[r_idx, 0]).abs().item()), 1e-5)
                            self.assertLess(float((rest[l_idx, 1:] - rest[r_idx, 1:]).abs().max().item()), 1e-5)
                            self.assertEqual(bool(pinned[l_idx]), bool(pinned[r_idx]))
            else:
                # limb_sleeve_band closed symmetric seam with nv=15
                nu, nv = 10, 15
                half_v = nv // 2
                self.assertEqual(len(rest), nu * nv)
                for j in range(nu):
                    seam_a = j * nv
                    seam_b = j * nv + (nv - 1)
                    front = j * nv + half_v
                    self.assertLess(float((rest[seam_a] - rest[seam_b]).norm().item()), 1e-6)
                    self.assertLess(float(rest[front, 0].abs().item()), 1e-6)
                    for i in range(half_v + 1):
                        l_idx = j * nv + i
                        r_idx = j * nv + (nv - 1 - i)
                        self.assertLess(float((rest[l_idx, 0] + rest[r_idx, 0]).abs().item()), 1e-5)
                        self.assertLess(float((rest[l_idx, 1:] - rest[r_idx, 1:]).abs().max().item()), 1e-5)
                        self.assertEqual(bool(pinned[l_idx]), bool(pinned[r_idx]))
                top_row = (nu - 1) * nv
                self.assertTrue(bool(pinned[top_row]))
                self.assertTrue(bool(pinned[top_row + half_v]))
                self.assertTrue(bool(pinned[top_row + nv - 1]))


if __name__ == "__main__":
    unittest.main()
