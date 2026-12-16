#!/usr/bin/env python3
"""Clean-room self-supervised NeDO trainer using only procedural BioMorph (u, theta) meshes.

Generates parametric BioMorph human bodies (`torso`, `arm`, `leg`, `head`, `glutes`),
procedural motion sweeps, and symmetric multi-panel cloth/garment topologies with
`StitchEnergy` seams in pure PyTorch — zero external human scans, HOOD, ContourCraft,
VTO, SMPL, SMPL-X, or STAR assets/code.

CLI flags (`--help`, `--dry-run`) are parsed before importing PyTorch so static checks and
architecture validation succeed even in environments without PyTorch installed.
"""

from __future__ import annotations

import argparse
from collections import OrderedDict
from dataclasses import dataclass
import gzip
import math
from pathlib import Path
import random
import struct
import sys
from types import SimpleNamespace
from typing import Any

# Pure-Python architectural metadata matching `nedo/nn/network.py` and `src/cloth/nedoWeights.ts`.
NETWORK_WIDTH = 96
NETWORK_DEPTH = 1
INITIAL_SCALE = 1e-4
MIN_LOG_SCALE = -20.0
EXPECTED_PARAM_COUNT = 113_574

LEARNED_OPTIMIZER_SPECS: tuple[tuple[str, tuple[int, ...]], ...] = (
    ("input_encoder.0.weight", (96, 9)),
    ("input_encoder.0.bias", (96,)),
    ("input_encoder.2.weight", (96, 96)),
    ("input_encoder.2.bias", (96,)),
    ("blocks.0.norm1.weight", (96,)),
    ("blocks.0.norm1.bias", (96,)),
    ("blocks.0.projection.weight", (96, 96)),
    ("blocks.0.projection.bias", (96,)),
    ("blocks.0.norm2.weight", (96,)),
    ("blocks.0.norm2.bias", (96,)),
    ("blocks.0.mlp.0.weight", (384, 96)),
    ("blocks.0.mlp.0.bias", (384,)),
    ("blocks.0.mlp.2.weight", (96, 384)),
    ("blocks.0.mlp.2.bias", (96,)),
    ("output_norm.weight", (96,)),
    ("output_norm.bias", (96,)),
    ("direction_head.0.weight", (96, 96)),
    ("direction_head.0.bias", (96,)),
    ("direction_head.2.weight", (3, 96)),
    ("direction_head.2.bias", (3,)),
    ("scale_head.0.weight", (96, 96)),
    ("scale_head.0.bias", (96,)),
    ("scale_head.2.weight", (3, 96)),
    ("scale_head.2.bias", (3,)),
)

BIOMORPH_PARTS = ("torso", "arm", "leg", "head", "glutes")
GARMENT_EPISODE_TYPES = ("drape_sheet", "torso_panel_wrap", "limb_sleeve_band")


def _shape_numel(shape: tuple[int, ...]) -> int:
    n = 1
    for d in shape:
        n *= d
    return n


def verify_spec_param_count() -> int:
    total = sum(_shape_numel(shape) for _, shape in LEARNED_OPTIMIZER_SPECS)
    if total != EXPECTED_PARAM_COUNT:
        raise AssertionError(f"Expected {EXPECTED_PARAM_COUNT} params, got {total}")
    return total


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Clean-room self-supervised NeDO trainer on procedural BioMorph (u, theta) meshes."
    )
    parser.add_argument("--steps", type=int, default=200, help="AdamW training steps (default: 200)")
    parser.add_argument("--iters-per-step", type=int, default=8, help="Unrolled NeDO iterations per frame (default: 8)")
    parser.add_argument("--rollout-steps", type=int, default=4, help="Outer physics frames per episode (default: 4)")
    parser.add_argument("--batch-scenes", type=int, default=1, help="Procedural scenes accumulated per step (default: 1)")
    parser.add_argument("--lr", type=float, default=3e-4, help="AdamW learning rate (default: 3e-4)")
    parser.add_argument("--seed", type=int, default=42, help="Random seed (default: 42)")
    parser.add_argument("--device", type=str, default="auto", help="Compute device: auto, cpu, or cuda")
    parser.add_argument("--save-pt", type=Path, default=None, help="Output path for trained .pt checkpoint")
    parser.add_argument("--export-nedw", type=Path, default=None, help="Optional output path for packed NEDW v2 .nedw.gz")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate architecture parameter specs and clean-room procedural configuration without running training",
    )
    args = parser.parse_args(argv)
    if args.steps < 1:
        parser.error("--steps must be >= 1")
    if args.iters_per_step < 1:
        parser.error("--iters-per-step must be >= 1")
    if args.rollout_steps < 1:
        parser.error("--rollout-steps must be >= 1")
    if args.batch_scenes < 1:
        parser.error("--batch-scenes must be >= 1")
    if not math.isfinite(args.lr) or args.lr <= 0.0:
        parser.error("--lr must be finite and > 0")
    return args


def _run_dry_run(args: argparse.Namespace) -> int:
    total_params = verify_spec_param_count()
    try:
        import torch

        torch_status = f"torch {torch.__version__} (cuda={torch.cuda.is_available()})"
    except ImportError:
        torch_status = "torch not installed (architecture/config verified in pure Python)"

    print(
        f"Clean-room NeDO dry-run OK: tensors={len(LEARNED_OPTIMIZER_SPECS)}, "
        f"params={total_params}, width={NETWORK_WIDTH}, depth={NETWORK_DEPTH}, "
        f"initial_scale={INITIAL_SCALE}, parts={BIOMORPH_PARTS}, "
        f"garments={GARMENT_EPISODE_TYPES}, steps={args.steps}, "
        f"iters_per_step={args.iters_per_step}, rollout_steps={args.rollout_steps}, "
        f"runtime={torch_status}"
    )
    return 0


def build_cleanroom_runtime(device_arg: str | Any = "cpu") -> SimpleNamespace:
    """Lazily build PyTorch NeDO network, BioMorph surface evaluator, garments, and energies."""
    import torch
    import torch.nn as nn
    import torch.nn.functional as F

    if isinstance(device_arg, str) and device_arg == "auto":
        device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    else:
        device = torch.device(device_arg)

    # ------------------------------------------------------------------
    # Exact LearnedOptimizer Graph Neural Network (113,574 parameters)
    # ------------------------------------------------------------------
    @dataclass
    class History:
        last_gradient: torch.Tensor
        last_update: torch.Tensor
        log_scale: torch.Tensor

        @classmethod
        def zeros(cls, like: torch.Tensor, initial_scale: float = INITIAL_SCALE) -> "History":
            return cls(
                torch.zeros_like(like),
                torch.zeros_like(like),
                like.new_full((*like.shape[:-2], 1, 3), math.log(initial_scale)),
            )

        def detach(self) -> "History":
            return History(self.last_gradient.detach(), self.last_update.detach(), self.log_scale.detach())

    def soft_clip(value: torch.Tensor) -> torch.Tensor:
        return 10.0 * torch.tanh(value / 10.0)

    def free_rms(value: torch.Tensor, pinned: torch.Tensor) -> torch.Tensor:
        peak = value.abs().amax(dim=(1, 2), keepdim=True)
        scaled = value / torch.where(peak > 0, peak, torch.ones_like(peak))
        count = ((~pinned).sum() * value.shape[-1]).clamp_min(1)
        mean_square = scaled.square().sum(dim=(1, 2), keepdim=True) / count
        tiny = torch.finfo(value.dtype).tiny
        return (peak * mean_square.clamp_min(tiny).sqrt()).clamp_min(tiny)

    @dataclass(frozen=True)
    class MeshGraph:
        neighbors: torch.Tensor
        row_ptr: torch.Tensor

        @classmethod
        def build(cls, edges: torch.Tensor, vertices: int) -> "MeshGraph":
            sources, destinations = edges
            neighbors = sources[destinations.argsort(stable=True)]
            counts = torch.bincount(destinations, minlength=vertices)
            row_ptr = torch.cat((counts.new_zeros(1), counts.cumsum(0)))
            return cls(neighbors, row_ptr)

        def neighbor_mean(self, values: torch.Tensor) -> torch.Tensor:
            mean = F.embedding_bag(
                self.neighbors,
                values.flatten(1).float(),
                self.row_ptr,
                mode="mean",
                include_last_offset=True,
            )
            return mean.to(values.dtype).reshape_as(values)

    class MeanGraphBlock(nn.Module):
        def __init__(self, width: int):
            super().__init__()
            self.norm1 = nn.LayerNorm(width)
            self.projection = nn.Linear(width, width)
            self.norm2 = nn.LayerNorm(width)
            self.mlp = nn.Sequential(
                nn.Linear(width, 4 * width),
                nn.GELU(),
                nn.Linear(4 * width, width),
            )

        def forward(self, x: torch.Tensor, graph: MeshGraph) -> torch.Tensor:
            mean = graph.neighbor_mean(self.norm1(x))
            x = x + self.projection(mean)
            return x + self.mlp(self.norm2(x))

    class LearnedOptimizer(nn.Module):
        def __init__(self, width: int = NETWORK_WIDTH, depth: int = NETWORK_DEPTH, initial_scale: float = INITIAL_SCALE):
            super().__init__()
            self.width = width
            self.depth = depth
            self.initial_scale = initial_scale
            self.input_encoder = nn.Sequential(nn.Linear(9, width), nn.SiLU(), nn.Linear(width, width))
            self.blocks = nn.ModuleList(MeanGraphBlock(width) for _ in range(depth))
            self.output_norm = nn.LayerNorm(width)
            self.direction_head = nn.Sequential(nn.Linear(width, width), nn.SiLU(), nn.Linear(width, 3))
            self.scale_head = nn.Sequential(nn.Linear(width, width), nn.SiLU(), nn.Linear(width, 3))
            nn.init.zeros_(self.direction_head[-1].weight)
            nn.init.zeros_(self.direction_head[-1].bias)
            nn.init.zeros_(self.scale_head[-1].weight)
            nn.init.constant_(self.scale_head[-1].bias, math.log(3.0))

        def forward(
            self,
            *,
            gradient: torch.Tensor,
            history: History,
            pinned: torch.Tensor,
            graph: MeshGraph,
        ) -> tuple[torch.Tensor, History]:
            batch, vertices, _ = gradient.shape
            mask = pinned[None, :, None]
            raw_gradient = gradient.detach().masked_fill(mask, 0.0)
            grad_rms = free_rms(raw_gradient, pinned)
            tiny = torch.finfo(history.last_update.dtype).tiny
            update_scale = history.log_scale.exp().clamp_min(tiny)
            features = torch.cat(
                (
                    soft_clip(raw_gradient / grad_rms),
                    soft_clip(history.last_gradient.masked_fill(mask, 0.0) / grad_rms),
                    soft_clip(history.last_update.masked_fill(mask, 0.0) / update_scale),
                ),
                dim=-1,
            )

            hidden = self.input_encoder(features.flatten(0, 1))
            for block in self.blocks:
                hidden = block(hidden, graph)
            normalized = self.output_norm(hidden)
            direction = torch.tanh(self.direction_head(normalized)).reshape(batch, vertices, 3)
            hidden_3d = normalized.reshape(batch, vertices, *normalized.shape[1:])
            controller = 2.0 * torch.tanh(self.scale_head(hidden_3d.mean(dim=1, keepdim=True)) / 2.0) - 1.0
            log_scale = (history.log_scale + controller.to(history.log_scale.dtype)).clamp_min(MIN_LOG_SCALE)
            update = log_scale.exp() * direction
            return update, History(raw_gradient, update, log_scale)

        def initial_history(self, positions: torch.Tensor) -> History:
            return History.zeros(positions, self.initial_scale)

    # ------------------------------------------------------------------
    # Clean-Room BioMorph Parametric Anatomy & Motion Generator
    # ------------------------------------------------------------------
    def _smoothstep(edge0: float, edge1: float, x: torch.Tensor) -> torch.Tensor:
        denom = edge1 - edge0
        if abs(denom) < 1e-8:
            return (x >= edge1).to(x.dtype)
        t = ((x - edge0) / denom).clamp(0.0, 1.0)
        return t * t * (3.0 - 2.0 * t)

    def _gaussian(x: torch.Tensor, sigma: float | torch.Tensor) -> torch.Tensor:
        if isinstance(sigma, float):
            s = max(1e-4, sigma)
        else:
            s = sigma.clamp_min(1e-4)
        return torch.exp(-(x * x) / (2.0 * s * s))

    @dataclass(frozen=True)
    class AnatomyParams:
        part: str
        gender: float
        chest_volume: float
        breast_spacing: float
        breast_ptosis: float
        muscle: float
        fat: float
        girth: float
        age: float

    def build_biomorph_indices(seg_u: int, seg_v: int, dev: torch.device) -> torch.Tensor:
        tris: list[list[int]] = []
        half_v = seg_v // 2
        stride = seg_v + 1
        for j in range(seg_u):
            for i in range(seg_v):
                a = j * stride + i
                b = a + 1
                c = (j + 1) * stride + i
                d = c + 1
                if i < half_v:
                    tris.append([a, b, c])
                    tris.append([b, d, c])
                else:
                    tris.append([a, b, d])
                    tris.append([a, d, c])
        return torch.tensor(tris, dtype=torch.long, device=dev)

    def evaluate_biomorph_surface(
        u_grid: torch.Tensor,
        theta_grid: torch.Tensor,
        params: AnatomyParams,
    ) -> torch.Tensor:
        g = params.gender
        fem = 1.0 - g
        mus = params.muscle
        fat = params.fat
        girth = params.girth
        age_norm = max(0.0, min(1.0, (params.age - 18.0) / 57.0))
        age_w = max(0.0, min(1.0, (params.age - 26.0) / 49.0))

        trig_eps = 1e-12 if theta_grid.dtype == torch.float64 else 1e-6
        raw_sin = torch.sin(theta_grid)
        sin_t = torch.where(raw_sin.abs() < trig_eps, torch.zeros_like(raw_sin), raw_sin)
        raw_cos = torch.cos(theta_grid)
        cos_t = torch.where(raw_cos.abs() < trig_eps, torch.zeros_like(raw_cos), raw_cos)
        abs_sin = sin_t.abs()
        front_mask = _smoothstep(-0.18, 0.45, cos_t)
        back_mask = _smoothstep(-0.18, 0.45, -cos_t)
        cap_factor = (_smoothstep(0.0, 0.055, u_grid) * _smoothstep(1.0, 0.945, u_grid)).clamp_min(0.0) ** 0.42

        if params.part == "torso":
            height = 1.48
            y = (u_grid - 0.5) * height
            spine_z = (
                -0.028 * _gaussian(u_grid - 0.72, 0.17)
                + 0.036 * _gaussian(u_grid - 0.41, 0.14)
                - 0.030 * _gaussian(u_grid - 0.16, 0.13)
                + 0.020 * _smoothstep(0.86, 0.99, u_grid)
            )
            neck_taper = 1.0 + ((0.36 + 0.06 * g) - 1.0) * _smoothstep(0.84, 0.97, u_grid)
            shoulder = (0.045 + 0.095 * g + 0.040 * mus) * _gaussian(u_grid - 0.81, 0.11)
            ribcage = (0.032 + 0.022 * g) * _gaussian(u_grid - 0.66, 0.16)
            waist = -(0.098 * fem + 0.044 * g) * (1.0 - 0.52 * fat) * _gaussian(u_grid - 0.46, 0.125)
            hip = (0.118 * fem + 0.022 * g + 0.052 * fat) * _gaussian(u_grid - 0.19, 0.145)
            squircle = 1.0 + 0.024 * torch.cos(4.0 * theta_grid) * _smoothstep(0.08, 0.85, u_grid)
            rx = (0.312 + 0.028 * g + shoulder + ribcage + waist + hip + 0.055 * fat) * neck_taper * girth * squircle
            rz = (
                0.208
                + 0.026 * g
                + 0.026 * _gaussian(u_grid - 0.68, 0.18)
                - 0.034 * (1.0 - 0.5 * fat) * _gaussian(u_grid - 0.46, 0.13)
                + (0.038 * fem + 0.028 * fat) * _gaussian(u_grid - 0.19, 0.15)
                + 0.048 * fat
            ) * neck_taper * girth * squircle
            x = rx * sin_t * cap_factor
            z = (rz * cos_t + spine_z) * cap_factor
            x_base, y_base = x.clone(), y.clone()

            if fem > 0.01:
                anterior_wrap = _smoothstep(-0.08, 0.38, cos_t)
                band_mask = ((cos_t > -0.15) & (u_grid > 0.42) & (u_grid < 0.90) & (front_mask > 0.01)).to(x.dtype)
                vol_r = params.chest_volume ** 0.56
                h_rad = (0.148 + 0.022 * fat) * vol_r * girth
                v_rad = (0.152 + 0.020 * fat) * vol_r * girth
                drop_y = -(0.046 * params.breast_ptosis + 0.028 * age_norm + 0.018 * max(0.0, params.chest_volume - 1.0))
                center_y = (0.692 - 0.5) * height + drop_y
                base_cx = (0.136 + (params.breast_spacing - 0.45) * 0.056) * girth
                yaw_rad = max(0.08, min(0.62, 0.24 + (params.breast_spacing - 0.45) * 0.24))
                proj_depth = (0.168 * (params.chest_volume ** 0.80) + 0.026 * fat) * fem * girth
                w_r = _smoothstep(-0.028 * girth, 0.028 * girth, x_base)
                w_l = 1.0 - w_r
                dy = y_base - center_y
                v_norm = dy / v_rad
                t_lower = 0.5 - 0.5 * torch.tanh(v_norm * 1.65)
                sup_scale = 1.36 + (1.06 - 1.36) * max(0.0, min(1.0, 0.45 - 0.35 * params.breast_ptosis))
                inf_scale = 0.84 + (1.06 - 0.84) * params.breast_ptosis
                eff_v_rad = v_rad * (sup_scale + (inf_scale - sup_scale) * t_lower)
                upper_bias = 0.82 + (1.08 - 0.82) * t_lower

                bx_l = x_base + base_cx
                bx_r = x_base - base_cx
                for side_sign, dx_s, w_s in ((-1.0, bx_l, w_l), (1.0, bx_r, w_r)):
                    nx = dx_s / h_rad
                    ny = dy / eff_v_rad
                    r2 = nx * nx + ny * ny
                    active = (r2 < 2.65).to(x.dtype) * band_mask
                    core = (1.0 - r2 * 0.72).clamp_min(0.0) ** 0.52
                    skirt = _smoothstep(2.45, 0.12, r2)
                    dome = (core * 0.78 + skirt * 0.22) * skirt * upper_bias * active
                    out_z = proj_depth * dome * math.cos(yaw_rad) * anterior_wrap
                    out_x = side_sign * proj_depth * dome * math.sin(yaw_rad) * 0.58 * anterior_wrap
                    hang_y = -proj_depth * dome * (0.20 + 0.30 * params.breast_ptosis + 0.14 * age_norm) * t_lower * anterior_wrap
                    x = x + w_s * out_x
                    y = y + w_s * hang_y
                    z = z + w_s * out_z

            if g > 0.01:
                py_center = (0.71 - 0.5) * height
                pec_scale = (0.55 + 0.65 * mus + 0.38 * (params.chest_volume - 0.25)) * g
                pw_r = _smoothstep(-0.024 * girth, 0.024 * girth, x_base)
                pw_l = 1.0 - pw_r
                p_mask = ((cos_t > 0.0) & (u_grid > 0.50) & (u_grid < 0.88)).to(x.dtype) * front_mask
                for side_sign, w_s in ((-1.0, pw_l), (1.0, pw_r)):
                    pdx = ((x_base - side_sign * 0.135 * girth) / (0.165 * girth)).abs()
                    pdy = ((y_base - py_center) / (0.115 * girth)).abs()
                    plate = torch.exp(-0.5 * (pdx.pow(2.4) + pdy.pow(2.6)))
                    z = z + w_s * 0.056 * plate * pec_scale * p_mask

            glute_vol = (0.088 * fem + 0.052 * g + 0.046 * fat + 0.028 * mus) * girth
            glute_dome = glute_vol * _gaussian(x_base.abs() - 0.118 * girth, 0.098 * girth) * _gaussian(u_grid - 0.165, 0.105) * back_mask
            z = z - glute_dome

        elif params.part == "arm":
            height = 1.44
            y = (u_grid - 0.5) * height
            deltoid = (0.052 + 0.042 * mus + 0.024 * g) * _gaussian(u_grid - 0.82, 0.11)
            bicep = (0.030 + 0.044 * mus + 0.020 * fat) * _gaussian(u_grid - 0.62, 0.13) * front_mask
            tricep = (0.024 + 0.038 * mus + 0.024 * fat) * _gaussian(u_grid - 0.64, 0.14) * back_mask
            elbow = -0.018 * _gaussian(u_grid - 0.45, 0.055)
            forearm = (0.022 + 0.026 * mus + 0.014 * fat) * _gaussian(u_grid - 0.33, 0.11)
            wrist_taper = 0.54 + 0.46 * _smoothstep(0.04, 0.36, u_grid)
            r_base = (0.142 + 0.018 * g + 0.032 * fat + deltoid + elbow + forearm) * wrist_taper * girth
            rx = r_base * (1.0 + 0.06 * abs_sin)
            rz = (r_base + bicep + tricep) * 0.96
            x = rx * sin_t * cap_factor
            z = rz * cos_t * cap_factor

        elif params.part == "leg":
            height = 1.56
            y = (u_grid - 0.5) * height
            thigh = (0.092 + 0.036 * fem + 0.056 * fat + 0.048 * mus) * _gaussian(u_grid - 0.76, 0.20)
            quad = (0.022 + 0.038 * mus) * _gaussian(u_grid - 0.68, 0.16) * front_mask
            ham = (0.018 + 0.030 * mus + 0.024 * fat) * _gaussian(u_grid - 0.70, 0.16) * back_mask
            calf = (0.032 + 0.042 * mus + 0.018 * fat) * _gaussian(u_grid - 0.29, 0.105) * back_mask
            ankle = 0.46 + 0.54 * _smoothstep(0.03, 0.26, u_grid)
            rx = (0.155 + thigh * 0.92 + 0.022 * calf) * ankle * girth
            rz = (0.155 + thigh + quad + ham + calf) * ankle * girth
            x = rx * sin_t * cap_factor
            z = rz * cos_t * cap_factor

        elif params.part == "head":
            height = 1.18
            y = (u_grid - 0.5) * height
            neck_col = _smoothstep(0.36, 0.10, u_grid)
            cranium = _gaussian(u_grid - 0.66, 0.24)
            jaw = (0.022 * g - 0.014 * fem) * _gaussian(u_grid - 0.37, 0.085)
            cheek = (0.018 + 0.014 * fat) * _gaussian(u_grid - 0.54, 0.075) * _smoothstep(0.15, 0.72, abs_sin) * front_mask
            nose = 0.046 * _gaussian(u_grid - 0.53, 0.068) * _smoothstep(0.75, 0.98, cos_t)
            rx = (0.145 + (0.275 - 0.145) * cranium + jaw + cheek - 0.08 * neck_col) * girth
            rz = (0.150 + (0.320 - 0.150) * cranium - 0.07 * neck_col) * girth
            x = rx * sin_t * cap_factor
            z = (rz * cos_t + nose) * cap_factor

        else:  # glutes
            height = 1.24
            y = (u_grid - 0.5) * height
            waist_n = -0.095 * (1.0 - 0.45 * fat) * _gaussian(u_grid - 0.84, 0.14)
            hip_r = (0.145 * fem + 0.055 * g + 0.068 * fat) * _gaussian(u_grid - 0.48, 0.24)
            thigh_b = -0.045 * _smoothstep(0.32, 0.04, u_grid)
            rx = (0.315 + waist_n + hip_r + thigh_b) * girth
            rz = (0.225 + 0.036 * fat + 0.042 * _gaussian(u_grid - 0.48, 0.24)) * girth
            x = rx * sin_t * cap_factor
            z = rz * cos_t * cap_factor
            glute_vol = (0.165 * fem + 0.095 * g + 0.075 * fat + 0.045 * mus) * girth * (1.0 - 0.06 * age_w)
            dome = glute_vol * _gaussian(x.abs() - 0.145 * girth, 0.125 * girth) * _gaussian(u_grid - 0.47, 0.19) * back_mask
            z = z - dome

        return torch.stack((x, y, z), dim=-1)

    def build_body_trajectory(
        params: AnatomyParams,
        rollout_steps: int,
        dt: float,
        seg_u: int = 24,
        seg_v: int = 24,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        """Generate smooth procedural `(rollout_steps + 1, V_body, 3)` motion sweep."""
        u_1d = torch.linspace(0.0, 1.0, seg_u + 1, dtype=torch.float64, device=device)
        v_1d = torch.linspace(0.0, 1.0, seg_v + 1, dtype=torch.float64, device=device)
        theta_1d = math.pi + v_1d * (2.0 * math.pi)
        u_grid, theta_grid = torch.meshgrid(u_1d, theta_1d, indexing="ij")
        base_verts = evaluate_biomorph_surface(u_grid, theta_grid, params).reshape(-1, 3).float()
        body_faces = build_biomorph_indices(seg_u, seg_v, device)

        # Procedural breathing + gentle torso sway/yaw sweep
        sway_amp = random.uniform(0.004, 0.018)
        bounce_amp = random.uniform(0.002, 0.010)
        yaw_amp = random.uniform(-0.08, 0.08)
        breath_amp = random.uniform(0.002, 0.008)
        freq = random.uniform(1.5, 4.0)

        u_flat = u_grid.reshape(-1)
        raw_cos_flat = torch.cos(theta_grid).reshape(-1)
        cos_flat = torch.where(raw_cos_flat.abs() < 1e-6, torch.zeros_like(raw_cos_flat), raw_cos_flat)
        chest_mask = ((u_flat > 0.48) & (u_flat < 0.85) & (cos_flat > 0.0)).to(base_verts.dtype)

        frames: list[torch.Tensor] = []
        for step_idx in range(rollout_steps + 1):
            t = step_idx * dt * 8.0
            dx = sway_amp * math.sin(freq * t)
            dy = bounce_amp * math.sin(2.0 * freq * t)
            yaw = yaw_amp * math.sin(0.8 * freq * t)
            cy, sy = math.cos(yaw), math.sin(yaw)

            verts = base_verts.clone()
            verts[:, 2] = verts[:, 2] + breath_amp * math.sin(freq * t) * chest_mask
            rx = cy * verts[:, 0] + sy * verts[:, 2] + dx
            rz = -sy * verts[:, 0] + cy * verts[:, 2]
            ry = verts[:, 1] + dy
            frames.append(torch.stack((rx, ry, rz), dim=-1))

        return torch.stack(frames, dim=0), body_faces

    # ------------------------------------------------------------------
    # Clean-Room Procedural Garments + StitchEnergy Topology
    # ------------------------------------------------------------------
    @dataclass
    class GarmentModel:
        rest: torch.Tensor
        faces: torch.Tensor
        edges: torch.Tensor
        hinges: torch.Tensor
        hinge_weight: torch.Tensor
        dm_inverse: torch.Tensor
        face_area: torch.Tensor
        vertex_mass: torch.Tensor
        pinned: torch.Tensor
        pin_targets: torch.Tensor
        stitch_indices: torch.Tensor
        stitch_ratios: torch.Tensor
        stitch_stiffness: float
        graph: MeshGraph
        mu: float
        bulk: float
        slope: float
        friction: float

    def _compute_mesh_topology(faces: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        edge_map: dict[tuple[int, int], list[int]] = {}
        for fid, (a, b, c) in enumerate(faces.tolist()):
            for e0, e1 in ((a, b), (b, c), (c, a)):
                key = (e0, e1) if e0 < e1 else (e1, e0)
                edge_map.setdefault(key, []).append(fid)
        edges_list = sorted(edge_map.keys())
        edges = torch.tensor(edges_list, dtype=torch.long, device=faces.device)

        hinge_rows: list[list[int]] = []
        faces_list = faces.tolist()
        for (e0, e1), pair in edge_map.items():
            if len(pair) == 2:
                f0, f1 = faces_list[pair[0]], faces_list[pair[1]]
                opp0 = [v for v in f0 if v != e0 and v != e1][0]
                opp1 = [v for v in f1 if v != e0 and v != e1][0]
                hinge_rows.append([opp0, opp1, e0, e1])
        if hinge_rows:
            hinges = torch.tensor(hinge_rows, dtype=torch.long, device=faces.device)
        else:
            hinges = torch.empty((0, 4), dtype=torch.long, device=faces.device)
        return edges, hinges

    def _build_garment_model(
        rest: torch.Tensor,
        faces: torch.Tensor,
        pinned: torch.Tensor,
        stitch_indices: torch.Tensor,
        stitch_ratios: torch.Tensor,
    ) -> GarmentModel:
        tri = rest[faces]
        first = tri[:, 1] - tri[:, 0]
        second = tri[:, 2] - tri[:, 0]
        cross = torch.cross(first, second, dim=-1)
        area = 0.5 * cross.norm(dim=-1)
        if (area <= 1e-10).any():
            raise ValueError("Procedural garment generated degenerate rest triangle")

        basis0 = F.normalize(first, dim=-1)
        basis1 = F.normalize(torch.cross(F.normalize(cross, dim=-1), basis0, dim=-1), dim=-1)
        dm = torch.stack((basis0, basis1), dim=-2) @ torch.stack((first, second), dim=-1)
        dm_inverse = torch.linalg.inv(dm.double()).to(rest.dtype)

        density = random.uniform(0.14, 0.30)
        vertex_area = rest.new_zeros(len(rest))
        for corner in range(3):
            vertex_area.index_add_(0, faces[:, corner], area / 3.0)
        vertex_mass = (vertex_area * density).clamp_min(1e-5)

        edges, hinges = _compute_mesh_topology(faces)
        edge_ke = random.uniform(1e-4, 3e-3)
        if len(hinges) > 0:
            hinge_len = (rest[hinges[:, 3]] - rest[hinges[:, 2]]).norm(dim=-1)
            hinge_weight = edge_ke * hinge_len
        else:
            hinge_weight = rest.new_empty(0)

        tri_ke = random.uniform(8.0, 32.0)
        tri_ka = random.uniform(14.0, 48.0)
        bulk = tri_ka + tri_ke
        slope = (bulk * (1e-10 - 1.0) - tri_ke) / 2e-10

        # Symmetrized 1-ring graph with self-loops (matches nedo/solver/solver.py L73-76)
        loops = torch.arange(len(rest), device=rest.device).expand(2, -1)
        g_edges = torch.cat((edges.T, edges.T.flip(0), loops), dim=1)
        graph = MeshGraph.build(g_edges, len(rest))

        return GarmentModel(
            rest=rest,
            faces=faces,
            edges=edges,
            hinges=hinges,
            hinge_weight=hinge_weight,
            dm_inverse=dm_inverse,
            face_area=area,
            vertex_mass=vertex_mass,
            pinned=pinned,
            pin_targets=rest[pinned].clone(),
            stitch_indices=stitch_indices,
            stitch_ratios=stitch_ratios,
            stitch_stiffness=random.uniform(200.0, 800.0),
            graph=graph,
            mu=tri_ke,
            bulk=bulk,
            slope=slope,
            friction=random.uniform(0.25, 0.75),
        )

    def build_procedural_garment(
        body_pos: torch.Tensor,
        params: AnatomyParams,
        garment_kind: str,
    ) -> GarmentModel:
        if garment_kind == "drape_sheet":
            nx, nz = 12, 12
            width = random.uniform(0.54, 0.78)
            depth = random.uniform(0.54, 0.78)
            xs = torch.linspace(-0.5 * width, 0.5 * width, nx, dtype=torch.float64, device=device)
            zs = torch.linspace(-0.5 * depth, 0.5 * depth, nz, dtype=torch.float64, device=device)
            gx, gz = torch.meshgrid(xs, zs, indexing="ij")
            y_top = float(body_pos[:, 1].max().item()) + random.uniform(0.015, 0.045)
            gy = torch.full_like(gx, y_top)
            rest = torch.stack((gx, gy, gz), dim=-1).reshape(-1, 3).float()

            tris: list[list[int]] = []
            half_x = nx // 2
            for ix in range(nx - 1):
                for iz in range(nz - 1):
                    a = ix * nz + iz
                    b = a + 1
                    c = (ix + 1) * nz + iz
                    d = c + 1
                    if ix < half_x:
                        tris.append([a, b, c])
                        tris.append([b, d, c])
                    else:
                        tris.append([a, b, d])
                        tris.append([a, d, c])
            faces = torch.tensor(tris, dtype=torch.long, device=device)
            pinned = torch.zeros(len(rest), dtype=torch.bool, device=device)
            if random.random() < 0.6:
                pinned[0] = True
                pinned[(nx - 1) * nz] = True
            stitch_indices = torch.empty((0, 3), dtype=torch.long, device=device)
            stitch_ratios = torch.empty(0, dtype=rest.dtype, device=device)
            return _build_garment_model(rest, faces, pinned, stitch_indices, stitch_ratios)

        if garment_kind == "torso_panel_wrap":
            nu, nv = 10, 8
            u_vals = torch.linspace(0.46, 0.80, nu, dtype=torch.float64, device=device)
            # Front panel (-pi/2..pi/2 in body anterior coords -> theta in [1.53*pi, 2.47*pi])
            t_front = torch.linspace(1.53 * math.pi, 2.47 * math.pi, nv, dtype=torch.float64, device=device)
            # Back panel (posterior arc -> theta in [0.53*pi, 1.47*pi])
            t_back = torch.linspace(0.53 * math.pi, 1.47 * math.pi, nv, dtype=torch.float64, device=device)

            ug_f, tg_f = torch.meshgrid(u_vals, t_front, indexing="ij")
            ug_b, tg_b = torch.meshgrid(u_vals, t_back, indexing="ij")
            p_front = evaluate_biomorph_surface(ug_f, tg_f, params).float()
            p_back = evaluate_biomorph_surface(ug_b, tg_b, params).float()

            clearance = random.uniform(0.012, 0.022)
            for panel in (p_front, p_back):
                radial = torch.stack((panel[..., 0], torch.zeros_like(panel[..., 1]), panel[..., 2]), dim=-1)
                radial = F.normalize(radial, dim=-1)
                panel.add_(clearance * radial)

            rest = torch.cat((p_front.reshape(-1, 3), p_back.reshape(-1, 3)), dim=0)
            panel_verts = nu * nv

            tris = []
            for base_off in (0, panel_verts):
                half_v = nv // 2
                for j in range(nu - 1):
                    for i in range(nv - 1):
                        a = base_off + j * nv + i
                        b = a + 1
                        c = base_off + (j + 1) * nv + i
                        d = c + 1
                        if i < half_v:
                            tris.append([a, b, c])
                            tris.append([b, d, c])
                        else:
                            tris.append([a, b, d])
                            tris.append([a, d, c])
            faces = torch.tensor(tris, dtype=torch.long, device=device)

            # Symmetric lateral seams joining front & back left/right borders via StitchEnergy (i, j, k, r)
            stitches: list[list[int]] = []
            ratios_list: list[float] = []
            for j in range(nu):
                f_left = j * nv
                b_left = panel_verts + j * nv + (nv - 1)
                f_right = j * nv + (nv - 1)
                b_right = panel_verts + j * nv
                b_left_adj = max(panel_verts + j * nv, b_left - 1)
                b_right_adj = min(panel_verts + (j + 1) * nv - 1, b_right + 1)
                stitches.append([f_left, b_left, b_left_adj])
                ratios_list.append(0.0)
                stitches.append([f_right, b_right, b_right_adj])
                ratios_list.append(0.0)
            stitch_indices = torch.tensor(stitches, dtype=torch.long, device=device)
            stitch_ratios = torch.tensor(ratios_list, dtype=rest.dtype, device=device)

            pinned = torch.zeros(len(rest), dtype=torch.bool, device=device)
            # Pin top shoulder strap corners
            top_row = (nu - 1) * nv
            pinned[top_row + 1] = True
            pinned[top_row + nv - 2] = True
            pinned[panel_verts + top_row + 1] = True
            pinned[panel_verts + top_row + nv - 2] = True
            return _build_garment_model(rest, faces, pinned, stitch_indices, stitch_ratios)

        # limb_sleeve_band: cylindrical wrap with symmetric posterior seam closure around active part
        nu, nv = 10, 15
        u_vals = torch.linspace(0.32, 0.66, nu, dtype=torch.float64, device=device)
        t_vals = torch.linspace(math.pi, 3.0 * math.pi, nv, dtype=torch.float64, device=device)
        ug, tg = torch.meshgrid(u_vals, t_vals, indexing="ij")
        surf = evaluate_biomorph_surface(ug, tg, params).float()
        radial = F.normalize(torch.stack((surf[..., 0], torch.zeros_like(surf[..., 1]), surf[..., 2]), dim=-1), dim=-1)
        rest = (surf + random.uniform(0.010, 0.018) * radial).reshape(-1, 3)

        tris = []
        half_v = nv // 2
        for j in range(nu - 1):
            for i in range(nv - 1):
                a = j * nv + i
                b = a + 1
                c = (j + 1) * nv + i
                d = c + 1
                if i < half_v:
                    tris.append([a, b, c])
                    tris.append([b, d, c])
                else:
                    tris.append([a, b, d])
                    tris.append([a, d, c])
        faces = torch.tensor(tris, dtype=torch.long, device=device)

        stitches = []
        ratios_list = []
        for j in range(nu):
            v0 = j * nv
            v_last = j * nv + (nv - 1)
            v_prev = j * nv + (nv - 2)
            stitches.append([v0, v_last, v_prev])
            ratios_list.append(0.0)
        stitch_indices = torch.tensor(stitches, dtype=torch.long, device=device)
        stitch_ratios = torch.tensor(ratios_list, dtype=rest.dtype, device=device)
        pinned = torch.zeros(len(rest), dtype=torch.bool, device=device)
        top_row = (nu - 1) * nv
        pinned[top_row] = True
        pinned[top_row + half_v] = True
        pinned[top_row + nv - 1] = True
        return _build_garment_model(rest, faces, pinned, stitch_indices, stitch_ratios)

    # ------------------------------------------------------------------
    # Closest Body Contact Query & Differentiable Incremental Potential
    # ------------------------------------------------------------------
    @torch.no_grad()
    def query_body_contact(
        cloth_pos: torch.Tensor,
        body_curr: torch.Tensor,
        body_next: torch.Tensor,
        body_faces: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        """Vectorized `triangle_closest_point` against BioMorph body triangles (`nedo/collision/body.py`)."""
        tris_next = body_next[body_faces]  # (F_b, 3, 3)
        tris_curr = body_curr[body_faces]
        a = tris_next[:, 0]
        b = tris_next[:, 1]
        c = tris_next[:, 2]
        ab = b - a
        ac = c - a
        face_n = torch.cross(ab, ac, dim=-1)
        area_sq = (face_n * face_n).sum(dim=-1)
        valid_face = area_sq > 1e-16
        safe_face_n = torch.where(valid_face[:, None], face_n, face_n.new_tensor([0.0, 1.0, 0.0]))
        face_unit_n = F.normalize(safe_face_n, dim=-1)

        # Find top-k nearest non-degenerate body triangles by centroid distance for speed & accuracy
        centroids = (a + b + c) / 3.0
        d2_c = ((cloth_pos[:, None, :] - centroids[None, :, :]) ** 2).sum(dim=-1)
        if valid_face.any():
            d2_c = torch.where(valid_face[None, :], d2_c, float("inf"))
        k_cand = min(16, len(body_faces))
        cand_idx = torch.topk(d2_c, k=k_cand, dim=-1, largest=False).indices  # (V, K)

        p = cloth_pos[:, None, :]  # (V, 1, 3)
        ca = a[cand_idx]
        cb = b[cand_idx]
        cc = c[cand_idx]
        cab = ab[cand_idx]
        cac = ac[cand_idx]
        cn = face_n[cand_idx]
        carea_sq = area_sq[cand_idx].clamp_min(1e-24)

        v_bary = (torch.cross(p - ca, cac, dim=-1) * cn).sum(dim=-1) / carea_sq
        w_bary = (torch.cross(cab, p - ca, dim=-1) * cn).sum(dim=-1) / carea_sq
        u_bary = 1.0 - v_bary - w_bary
        in_tri = valid_face[cand_idx] & (u_bary >= 0.0) & (v_bary >= 0.0) & (w_bary >= 0.0)

        tri_closest = ca + v_bary[..., None] * cab + w_bary[..., None] * cac
        tri_bary = torch.stack((u_bary, v_bary, w_bary), dim=-1)

        # Edge fallback (3 edges)
        best_pt = ca
        best_bary = torch.zeros_like(tri_bary)
        best_bary[..., 0] = 1.0
        best_d2 = ((p - ca) ** 2).sum(dim=-1)
        verts = (ca, cb, cc)
        for ei in range(3):
            ej = (ei + 1) % 3
            edge = verts[ej] - verts[ei]
            elen2 = (edge * edge).sum(dim=-1).clamp_min(1e-24)
            t = (((p - verts[ei]) * edge).sum(dim=-1) / elen2).clamp(0.0, 1.0)
            ept = verts[ei] + t[..., None] * edge
            ed2 = ((p - ept) ** 2).sum(dim=-1)
            better = ed2 < best_d2
            best_d2 = torch.where(better, ed2, best_d2)
            best_pt = torch.where(better[..., None], ept, best_pt)
            ebary = torch.zeros_like(tri_bary)
            ebary[..., ei] = 1.0 - t
            ebary[..., ej] = t
            best_bary = torch.where(better[..., None], ebary, best_bary)

        cand_closest = torch.where(in_tri[..., None], tri_closest, best_pt)
        cand_bary = torch.where(in_tri[..., None], tri_bary, best_bary)
        cand_d2 = ((p - cand_closest) ** 2).sum(dim=-1)
        if valid_face.any():
            cand_d2 = torch.where(valid_face[cand_idx], cand_d2, float("inf"))
        best_k = cand_d2.argmin(dim=-1)
        rows = torch.arange(len(cloth_pos), device=cloth_pos.device)

        best_face = cand_idx[rows, best_k]
        closest_pt = cand_closest[rows, best_k]
        bary = cand_bary[rows, best_k]
        out_normal = face_unit_n[best_face]

        body_disp = (
            bary[:, 0:1] * (tris_next[best_face, 0] - tris_curr[best_face, 0])
            + bary[:, 1:2] * (tris_next[best_face, 1] - tris_curr[best_face, 1])
            + bary[:, 2:3] * (tris_next[best_face, 2] - tris_curr[best_face, 2])
        )
        return closest_pt, out_normal, body_disp

    def incremental_potential(
        x: torch.Tensor,
        x_inertial: torch.Tensor,
        x_prev: torch.Tensor,
        model: GarmentModel,
        contact_pt: torch.Tensor,
        contact_n: torch.Tensor,
        body_disp: torch.Tensor,
        dt: float,
        gravity: float = 9.81,
        body_radius: float = 0.002,
        body_stiffness: float = 1000.0,
        friction_eps: float = 0.01,
    ) -> torch.Tensor:
        # 1. Inertia + Gravity
        e_inert = 0.5 * (model.vertex_mass * ((x - x_inertial) ** 2).sum(dim=-1)).sum() / (dt * dt)
        e_grav = (model.vertex_mass * gravity * x[:, 1]).sum()

        # 2. Membrane elasticity (C^1 continuous below det = 1e-20)
        tri = x[model.faces]
        a_edge = tri[:, 1] - tri[:, 0]
        b_edge = tri[:, 2] - tri[:, 0]
        dm = model.dm_inverse
        f0 = a_edge * dm[:, 0, 0:1] + b_edge * dm[:, 1, 0:1]
        f1 = a_edge * dm[:, 0, 1:2] + b_edge * dm[:, 1, 1:2]
        cross = torch.cross(f0, f1, dim=-1)
        det = (cross * cross).sum(dim=-1)
        ratio = torch.sqrt(det.clamp_min(1e-20))
        invariant = (f0 * f0).sum(dim=-1) + (f1 * f1).sum(dim=-1)
        density = 0.5 * model.mu * (invariant - 2.0 * ratio) + 0.5 * model.bulk * ((ratio - 1.0) ** 2)
        density = density + torch.where(det < 1e-20, model.slope * (det - 1e-20), torch.zeros_like(det))
        e_stretch = (model.face_area * density).sum()

        # 3. Dihedral hinge bending (NaN-safe autograd)
        e_bend = x.new_zeros(())
        if len(model.hinges) > 0:
            h = model.hinges
            x0, x1, x2, x3 = x[h[:, 0]], x[h[:, 1]], x[h[:, 2]], x[h[:, 3]]
            first = torch.cross(x2 - x0, x3 - x0, dim=-1)
            second = torch.cross(x3 - x1, x2 - x1, dim=-1)
            edge = x3 - x2
            al = torch.sqrt((first * first).sum(dim=-1) + 1e-16)
            bl = torch.sqrt((second * second).sum(dim=-1) + 1e-16)
            el = torch.sqrt((edge * edge).sum(dim=-1) + 1e-16)
            valid = (al >= 1e-6) & (bl >= 1e-6) & (el >= 1e-6)
            n1 = first / al[:, None]
            n2 = second / bl[:, None]
            t_hat = edge / el[:, None]
            cosine = (n1 * n2).sum(dim=-1)
            sine = (t_hat * torch.cross(n1, n2, dim=-1)).sum(dim=-1)
            safe_cos = torch.where(cosine.abs() + sine.abs() < 1e-12, cosine + 1e-12, cosine)
            angle = torch.atan2(sine, safe_cos)
            bend_vals = torch.where(valid, 0.5 * model.hinge_weight * (angle * angle), torch.zeros_like(angle))
            e_bend = bend_vals.sum()

        # 4. StitchEnergy
        e_stitch = x.new_zeros(())
        if len(model.stitch_indices) > 0:
            si = model.stitch_indices
            r = model.stitch_ratios[:, None]
            gap = (x[si[:, 0]] - x[si[:, 1]]) - r * (x[si[:, 2]] - x[si[:, 1]])
            e_stitch = 0.5 * model.stitch_stiffness * (gap * gap).sum()

        # 5. Cubic contact + smoothed Coulomb friction
        gap_n = ((x - contact_pt) * contact_n).sum(dim=-1)
        penetration = (body_radius - gap_n).clamp_min(0.0)
        load = body_stiffness * (penetration / body_radius) * penetration
        e_contact = (load * penetration / 3.0).sum()

        rel = x - x_prev - body_disp
        tangent = rel - (rel * contact_n).sum(dim=-1, keepdim=True) * contact_n
        slip_dist = torch.sqrt((tangent * tangent).sum(dim=-1) + 1e-16)
        eps = friction_eps * dt
        rho = (slip_dist / eps).clamp_max(1.0)
        fric_work = torch.where(
            slip_dist < eps,
            (model.friction * load.detach()) * slip_dist * rho * (1.0 - rho / 3.0),
            (model.friction * load.detach()) * (slip_dist - eps / 3.0),
        )
        e_friction = fric_work.sum()

        return e_inert + e_grav + e_stretch + e_bend + e_stitch + e_contact + e_friction

    return SimpleNamespace(
        torch=torch,
        device=device,
        History=History,
        MeshGraph=MeshGraph,
        LearnedOptimizer=LearnedOptimizer,
        AnatomyParams=AnatomyParams,
        build_biomorph_indices=build_biomorph_indices,
        evaluate_biomorph_surface=evaluate_biomorph_surface,
        build_body_trajectory=build_body_trajectory,
        GarmentModel=GarmentModel,
        build_procedural_garment=build_procedural_garment,
        query_body_contact=query_body_contact,
        incremental_potential=incremental_potential,
    )


def _train(args: argparse.Namespace) -> int:
    try:
        rt = build_cleanroom_runtime(args.device)
    except ImportError:
        print(
            "Error: PyTorch (`torch`) is required to run clean-room training (use --dry-run to inspect specs without torch).",
            file=sys.stderr,
        )
        return 1

    verify_spec_param_count()

    torch = rt.torch
    nn = torch.nn
    device = rt.device
    History = rt.History
    LearnedOptimizer = rt.LearnedOptimizer
    AnatomyParams = rt.AnatomyParams
    build_body_trajectory = rt.build_body_trajectory
    build_procedural_garment = rt.build_procedural_garment
    query_body_contact = rt.query_body_contact
    incremental_potential = rt.incremental_potential

    random.seed(args.seed)
    torch.manual_seed(args.seed)

    optimizer = LearnedOptimizer().to(device)
    actual_param_count = sum(p.numel() for p in optimizer.parameters())
    assert actual_param_count == EXPECTED_PARAM_COUNT, actual_param_count

    adam = torch.optim.AdamW(optimizer.parameters(), lr=args.lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(adam, T_max=max(1, args.steps), eta_min=args.lr * 0.05)

    last_loss_val = float("nan")
    for step in range(1, args.steps + 1):
        adam.zero_grad(set_to_none=True)
        step_loss_accum = 0.0

        for _ in range(args.batch_scenes):
            part = random.choice(BIOMORPH_PARTS)
            garment_kind = random.choice(GARMENT_EPISODE_TYPES)
            anatomy = AnatomyParams(
                part=part,
                gender=random.random(),
                chest_volume=random.uniform(0.45, 1.75),
                breast_spacing=random.uniform(0.10, 0.90),
                breast_ptosis=random.uniform(0.05, 0.85),
                muscle=random.uniform(0.10, 0.90),
                fat=random.uniform(0.05, 0.85),
                girth=random.uniform(0.85, 1.25),
                age=random.uniform(18.0, 68.0),
            )
            dt = random.choice((1.0 / 300.0, 1.0 / 240.0, 1.0 / 180.0))
            body_frames, body_faces = build_body_trajectory(anatomy, args.rollout_steps, dt)
            garment = build_procedural_garment(body_frames[0], anatomy, garment_kind)

            x_curr_frame = garment.rest.clone()
            v_curr_frame = torch.zeros_like(x_curr_frame)
            history = optimizer.initial_history(x_curr_frame[None])

            scene_loss = x_curr_frame.new_zeros(())
            for r_step in range(args.rollout_steps):
                body_curr = body_frames[r_step]
                body_next = body_frames[r_step + 1]
                x_inertial = x_curr_frame + dt * v_curr_frame
                if garment.pinned.any():
                    x_inertial = torch.where(
                        garment.pinned[:, None],
                        garment.rest,
                        x_inertial,
                    )

                c_pt, c_n, b_disp = query_body_contact(x_curr_frame, body_curr, body_next, body_faces)
                x_iter = x_inertial.detach().clone()
                # Safe trust-region initialization outside deep body overlap
                gap_init = ((x_iter - c_pt) * c_n).sum(dim=-1, keepdim=True)
                push = (0.002 - gap_init).clamp_min(0.0)
                x_iter = torch.where(garment.pinned[:, None], garment.rest, x_iter + push * c_n)

                gravity_scale = float(
                    max(
                        1e-4,
                        len(x_curr_frame) * float(garment.vertex_mass.mean().item()) * 9.81 * 0.05,
                    )
                )
                energy_scale = gravity_scale

                for _k in range(args.iters_per_step):
                    x_leaf = x_iter.detach().requires_grad_(True)
                    e_cur = incremental_potential(
                        x_leaf,
                        x_inertial,
                        x_curr_frame,
                        garment,
                        c_pt,
                        c_n,
                        b_disp,
                        dt,
                    )
                    if _k == 0:
                        energy_scale = max(gravity_scale, 0.05 * abs(float(e_cur.detach().item())))
                    grad_k = torch.autograd.grad(e_cur, x_leaf, create_graph=False)[0].detach()
                    update, next_hist = optimizer(
                        gradient=grad_k[None],
                        history=history,
                        pinned=garment.pinned,
                        graph=garment.graph,
                    )
                    # Constrain pins & conservative body-plane normal DAT + trust-region cap
                    raw_step = update[0]
                    step_norm = torch.sqrt((raw_step * raw_step).sum(dim=-1, keepdim=True) + 1e-24)
                    max_trust = 0.0085
                    trust_scale = (max_trust / step_norm).clamp_max(1.0)
                    cand = x_iter + raw_step * trust_scale

                    # DAT-style conservative plane projection on body contact normals (gamma = 0.85)
                    s0 = ((x_iter - c_pt) * c_n).sum(dim=-1, keepdim=True) - 0.0005
                    s1 = ((cand - c_pt) * c_n).sum(dim=-1, keepdim=True) - 0.0005
                    denom = (s0 - s1).clamp_min(1e-8)
                    needs_clip = (s0 > 0.0) & (s1 < 0.0)
                    t_frac = torch.where(needs_clip, (0.85 * s0 / denom).clamp(0.0, 1.0), torch.ones_like(s0))
                    cand = x_iter + (cand - x_iter) * t_frac

                    if garment.pinned.any():
                        cand = torch.where(garment.pinned[:, None], garment.rest, cand)

                    actual_update = (cand - x_iter).detach()
                    history = History(next_hist.last_gradient, actual_update[None], next_hist.log_scale)

                    e_next = incremental_potential(
                        cand,
                        x_inertial,
                        x_curr_frame,
                        garment,
                        c_pt,
                        c_n,
                        b_disp,
                        dt,
                    )
                    scene_loss = scene_loss + (e_next - e_cur.detach()) / (energy_scale * args.iters_per_step * args.rollout_steps)
                    x_iter = cand

                v_curr_frame = ((x_iter.detach() - x_curr_frame) / dt).clamp(-8.0, 8.0)
                x_curr_frame = x_iter.detach()
                history = history.detach()

            (scene_loss / args.batch_scenes).backward()
            step_loss_accum += float(scene_loss.item()) / args.batch_scenes

        nn.utils.clip_grad_norm_(optimizer.parameters(), 1.0)
        adam.step()
        scheduler.step()
        last_loss_val = step_loss_accum
        if not math.isfinite(last_loss_val):
            raise RuntimeError(f"Non-finite training loss at step {step}: {last_loss_val}")

        if step == 1 or step == args.steps or step % max(1, args.steps // 5) == 0:
            print(f"[step {step}/{args.steps}] norm_delta_E={last_loss_val:.6f} lr={scheduler.get_last_lr()[0]:.3e}")

    ckpt_obj = {
        "network": OrderedDict((k, v.detach().cpu()) for k, v in optimizer.state_dict().items()),
        "config": {
            "network": {
                "width": NETWORK_WIDTH,
                "depth": NETWORK_DEPTH,
                "initial_scale": INITIAL_SCALE,
            }
        },
    }

    if args.save_pt is not None:
        args.save_pt.parent.mkdir(parents=True, exist_ok=True)
        torch.save(ckpt_obj, args.save_pt)
        print(f"Saved clean-room PyTorch checkpoint to {args.save_pt}")

    if args.export_nedw is not None:
        # Pack directly into NEDW v2 FP16 .nedw.gz using identical 24-tensor ordering & interleaving
        interleave_specs = (
            (960, 96, 96),
            (10_464, 96, 96),
            (19_968, 96, 384),
            (57_216, 384, 96),
            (94_368, 96, 96),
        )
        flat: list[float] = []
        state = ckpt_obj["network"]
        for key, shape in LEARNED_OPTIMIZER_SPECS:
            t = state[key].float().contiguous()
            if tuple(t.shape) != shape:
                raise ValueError(f"Unexpected tensor shape for {key}: {tuple(t.shape)} != {shape}")
            vals = [float(v) for v in t.reshape(-1).tolist()]
            for idx, v in enumerate(vals):
                if not math.isfinite(v):
                    raise ValueError(f"Non-finite weight in '{key}' at offset {idx}: {v}")
            flat.extend(vals)
        interleaved = list(flat)
        for base, in_cols, out_rows in interleave_specs:
            dst = base
            for o in range(0, out_rows, 32):
                for col in range(in_cols):
                    for s in range(16):
                        src = base + (o + s) * in_cols + col
                        interleaved[dst] = flat[src]
                        interleaved[dst + 1] = flat[src + 16 * in_cols]
                        dst += 2
        header = struct.pack("<4sIIff", b"NEDW", 2, EXPECTED_PARAM_COUNT, 1.0, INITIAL_SCALE)
        try:
            payload = struct.pack(f"<{EXPECTED_PARAM_COUNT}e", *interleaved)
        except OverflowError as exc:
            raise ValueError("Weight magnitude overflowed IEEE-754 binary16") from exc
        gz = gzip.compress(header + payload, compresslevel=9, mtime=0)
        args.export_nedw.parent.mkdir(parents=True, exist_ok=True)
        args.export_nedw.write_bytes(gz)
        print(f"Exported clean-room NEDW v2 asset to {args.export_nedw} ({len(gz)} B)")

    return 0


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.dry_run:
        return _run_dry_run(args)
    return _train(args)


if __name__ == "__main__":
    sys.exit(main())
