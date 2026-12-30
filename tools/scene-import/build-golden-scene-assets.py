#!/usr/bin/env python3
"""Offline source-to-runtime converter for Golden Frontline CC0 scene assets.

Reads the verified Poly Haven CC0 downloads (see docs/dev/research/golden-assets.md)
and writes compact, self-hosted runtime assets:

  client/src/assets/scene/textures/<set>/{diffuse,normal,arm}.webp   (512px PBR sets)
  client/src/assets/scene/env/wasteland_clouds_puresky_512.hdr     (downsampled 512x256 HDR)
  client/src/assets/scene/models/*.glb   (vertex-clustered LOD props, 256-512px WebP embedded)

Usage:
  python3 tools/scene-import/build-golden-scene-assets.py \
      --source /tmp/opencode/asset-scout \
      --out client/src/assets/scene \
      --report /tmp/opencode/golden-scene-assets-report.json

Requires Pillow + numpy for the conversion (offline tool only, not a runtime dependency).
The generated files are committed; the raw sources are never committed.
"""

import argparse
import hashlib
import io
import json
import os
import shutil
import struct
from pathlib import Path

import numpy as np
from PIL import Image

TEXTURE_SETS = {
    "asphalt_02": {
        "diffuse": "asphalt_02_Diffuse_2k.jpg",
        "normal": "asphalt_02_nor_gl_2k.jpg",
        "arm": "asphalt_02_arm_2k.jpg",
    },
    "grass_ground": {
        "diffuse": "grass_ground_Diffuse_2k.jpg",
        "normal": "grass_ground_nor_gl_2k.jpg",
        "arm": "grass_ground_arm_2k.jpg",
    },
    "brown_mud_03": {
        "diffuse": "brown_mud_03_Diffuse_2k.jpg",
        "normal": "brown_mud_03_nor_gl_2k.jpg",
        "arm": "brown_mud_03_arm_2k.jpg",
    },
    "concrete_wall_004": {
        "diffuse": "concrete_wall_004_Diffuse_2k.jpg",
        "normal": "concrete_wall_004_nor_gl_2k.jpg",
        "arm": "concrete_wall_004_arm_2k.jpg",
    },
}

def _read_hdr_rgbe(path: Path) -> tuple[int, int, np.ndarray]:
    """Decode a Radiance RGBE HDR (RLE or flat) into a (h, w, 4) uint8 RGBE array."""
    data = path.read_bytes()
    header_end = data.find(b"\n\n")
    if header_end < 0:
        raise ValueError(f"invalid HDR header: {path}")
    pos = header_end + 2
    line_end = data.find(b"\n", pos)
    res_line = data[pos:line_end].decode("ascii").strip()
    pos = line_end + 1
    parts = res_line.split()
    if len(parts) != 4 or parts[0] != "-Y" or parts[2] != "+X":
        raise ValueError(f"unsupported HDR resolution line: {res_line}")
    h = int(parts[1])
    w = int(parts[3])
    out = np.zeros((h, w, 4), dtype=np.uint8)
    for y in range(h):
        if w >= 8 and w <= 0x7FFF and data[pos] == 2 and data[pos + 1] == 2 and not (data[pos + 2] & 0x80):
            if ((data[pos + 2] << 8) | data[pos + 3]) != w:
                raise ValueError("wrong HDR scanline width")
            pos += 4
            scan = np.zeros((4, w), dtype=np.uint8)
            for c in range(4):
                x = 0
                while x < w:
                    code = data[pos]
                    pos += 1
                    if code > 128:
                        count = code - 128
                        scan[c, x : x + count] = data[pos]
                        pos += 1
                        x += count
                    else:
                        count = code
                        scan[c, x : x + count] = np.frombuffer(data, dtype=np.uint8, count=count, offset=pos)
                        pos += count
                        x += count
            out[y, :, 0] = scan[0]
            out[y, :, 1] = scan[1]
            out[y, :, 2] = scan[2]
            out[y, :, 3] = scan[3]
        else:
            px = np.frombuffer(data, dtype=np.uint8, count=w * 4, offset=pos).reshape(w, 4)
            out[y] = px
            pos += w * 4
    return h, w, out


def _encode_rle_channel(values: np.ndarray) -> bytearray:
    out = bytearray()
    n = len(values)
    i = 0
    while i < n:
        run = 1
        while i + run < n and values[i + run] == values[i] and run < 127:
            run += 1
        if run >= 4:
            out.append(128 + run)
            out.append(int(values[i]))
            i += run
            continue
        start = i
        i += 1
        while i < n and i - start < 128:
            run2 = 1
            while i + run2 < n and values[i + run2] == values[i] and run2 < 127:
                run2 += 1
            if run2 >= 4:
                break
            i += 1
        count = i - start
        out.append(count)
        out.extend(values[start:i].tobytes())
    return out


def _write_hdr_rgbe(path: Path, rgbe: np.ndarray) -> None:
    """Encode an (h, w, 4) uint8 RGBE array as a Radiance HDR (RLE scanlines)."""
    h, w = rgbe.shape[:2]
    out = bytearray(b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n")
    out.extend(f"-Y {h} +X {w}\n".encode("ascii"))
    for y in range(h):
        line = rgbe[y]
        out.extend(bytes([2, 2, (w >> 8) & 0xFF, w & 0xFF]))
        for c in range(4):
            out.extend(_encode_rle_channel(line[:, c]))
    path.write_bytes(out)


def downsample_hdr(src_path: Path, dst_path: Path, target_w: int, target_h: int) -> None:
    """Box-filter linear RGBE HDR to target dimensions and write RLE HDR."""
    h, w, rgbe = _read_hdr_rgbe(src_path)
    if w % target_w or h % target_h:
        raise ValueError(f"unsupported downsample {w}x{h} -> {target_w}x{target_h}")
    exp = rgbe[..., 3].astype(np.int32)
    scale = np.where(exp > 0, np.ldexp(1.0, exp - 128 - 8), 0.0).astype(np.float32)
    rgb = rgbe[..., :3].astype(np.float32) * scale[..., None]
    fy = h // target_h
    fx = w // target_w
    rgb = rgb.reshape(target_h, fy, target_w, fx, 3).mean(axis=(1, 3))
    maxc = rgb.max(axis=2)
    out = np.zeros((target_h, target_w, 4), dtype=np.uint8)
    nz = maxc > 1e-32
    if nz.any():
        mant, e = np.frexp(maxc[nz])
        factor = (mant * 256.0) / maxc[nz]
        out[nz, :3] = np.clip(rgb[nz] * factor[:, None], 0, 255).astype(np.uint8)
        out[nz, 3] = np.clip(e + 128, 0, 255).astype(np.uint8)
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    _write_hdr_rgbe(dst_path, out)


PROP_SPECS = {
    "barrier": {
        "gltf": "models/concrete_road_barrier/concrete_road_barrier_1k.gltf",
        "nodes": None,
        "target_tris": 620,
        "tex_size": 512,
        "double_sided": False,
        "alpha_mask": False,
    },
    "crate": {
        "gltf": "models/old_military_crate/old_military_crate_1k.gltf",
        "nodes": [
            "old_military_crate_lid_a",
            "old_military_crate_loop_a",
            "old_military_crate_latch_a",
            "old_military_crate_cloth_a",
            "old_military_crate_a",
        ],
        "target_tris": 340,
        "tex_size": 512,
        "double_sided": False,
        "alpha_mask": False,
    },
    "rock": {
        "gltf": "models/rock_07/rock_07_1k.gltf",
        "nodes": None,
        "target_tris": 380,
        "tex_size": 256,
        "double_sided": True,
        "alpha_mask": False,
    },
    "shrub": {
        "gltf": "models/shrub_03/shrub_03_1k.gltf",
        "nodes": ["shrub_03_a", "shrub_03_b", "shrub_03_c", "shrub_03_d"],
        "target_tris": 820,
        "tex_size": 256,
        "double_sided": True,
        "alpha_mask": True,
    },
    "ammo_box": {
        "gltf": "models/ammo_box/ammo_box_1k.gltf",
        "nodes": None,
        "target_tris": 240,
        "tex_size": 256,
        "double_sided": False,
        "alpha_mask": False,
    },
    "fort_wall": {
        "gltf": "models/modular_fort_01/modular_fort_01_1k.gltf",
        "nodes": ["modular_fort_01_wall_thin_straight_02"],
        "target_tris": 900,
        "tex_size": 256,
        "double_sided": True,
        "alpha_mask": False,
    },
}


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    return sha256_bytes(path.read_bytes())


COMPONENT = {
    5120: ("b", 1),
    5121: ("B", 1),
    5122: ("h", 2),
    5123: ("H", 2),
    5125: ("I", 4),
    5126: ("f", 4),
}
NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def read_accessor(j, buf, idx):
    acc = j["accessors"][idx]
    bv = j["bufferViews"][acc["bufferView"]]
    fmt, size = COMPONENT[acc["componentType"]]
    n = NCOMP[acc["type"]]
    offset = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = bv.get("byteStride", size * n)
    count = acc["count"]
    arr = np.zeros((count, n), dtype=np.float64 if fmt == "f" else np.int64)
    raw = buf
    for i in range(count):
        base = offset + i * stride
        arr[i] = struct.unpack_from("<" + fmt * n, raw, base)
    return arr


def node_matrix(node):
    if "matrix" in node:
        return np.array(node["matrix"], dtype=np.float64).reshape((4, 4), order="F")
    t = np.array(node.get("translation", [0, 0, 0]), dtype=np.float64)
    r = np.array(node.get("rotation", [0, 0, 0, 1]), dtype=np.float64)
    s = np.array(node.get("scale", [1, 1, 1]), dtype=np.float64)
    x, y, z, w = r
    rot = np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ],
        dtype=np.float64,
    )
    m = np.eye(4)
    m[:3, :3] = rot * s[None, :]
    m[:3, 3] = t
    return m


def collect_primitives(gltf_path: Path, node_names):
    j = json.loads(gltf_path.read_text())
    buf = (gltf_path.parent / j["buffers"][0]["uri"]).read_bytes()
    nodes = j.get("nodes", [])
    selected = []
    for node in nodes:
        if "mesh" not in node:
            continue
        if node_names is not None and node.get("name") not in node_names:
            continue
        m = node_matrix(node)
        selected.append((node, m))
    if not selected:
        raise RuntimeError(f"no nodes selected in {gltf_path}")
    prims = []
    for node, matrix in selected:
        mesh = j["meshes"][node["mesh"]]
        for prim in mesh["primitives"]:
            pos = read_accessor(j, buf, prim["attributes"]["POSITION"])
            nor = read_accessor(j, buf, prim["attributes"]["NORMAL"])
            uv = read_accessor(j, buf, prim["attributes"]["TEXCOORD_0"])
            if "indices" in prim:
                idx = (
                    read_accessor(j, buf, prim["indices"]).reshape(-1).astype(np.int64)
                )
            else:
                idx = np.arange(len(pos), dtype=np.int64)
            pos4 = np.concatenate([pos, np.ones((len(pos), 1))], axis=1)
            pos = (pos4 @ matrix.T)[:, :3]
            nrot = matrix[:3, :3]
            nor = nor @ np.linalg.inv(nrot).T
            lens = np.linalg.norm(nor, axis=1, keepdims=True)
            nor = nor / np.maximum(lens, 1e-9)
            mat_idx = prim.get("material", 0)
            prims.append({"pos": pos, "nor": nor, "uv": uv, "idx": idx, "mat": mat_idx})
    return j, prims


def decimate_prim(prim, target_tris):
    pos, nor, uv, idx = prim["pos"], prim["nor"], prim["uv"], prim["idx"]
    tris = idx.reshape(-1, 3)
    total_tris = len(tris)
    if total_tris <= target_tris:
        return pos, nor, uv, tris
    mn = pos.min(axis=0)
    mx = pos.max(axis=0)
    span = np.maximum(mx - mn, 1e-6)
    max_span = float(span.max())
    best = None
    lo, hi = 8, 220
    for _ in range(14):
        n = (lo + hi) // 2
        grid = np.maximum(1, np.round(span / max_span * n).astype(int))
        q = np.floor((pos - mn) / span * grid).astype(np.int64)
        q = np.clip(q, 0, grid - 1 if False else None)
        keys = (q[:, 0] * (grid[1] + 1) + q[:, 1]) * (grid[2] + 1) + q[:, 2]
        uniq, inv = np.unique(keys, return_inverse=True)
        t = inv[tris]
        keep = (t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2])
        t = t[keep]
        # Dedup triangles regardless of winding order.
        t_sorted = np.sort(t, axis=1)
        _, unique_idx = np.unique(t_sorted, axis=0, return_index=True)
        t = t[np.sort(unique_idx)]
        count = len(t)
        if best is None or abs(count - target_tris) < abs(best[0] - target_tris):
            best = (count, inv, len(uniq), t)
        if count > target_tris:
            hi = n - 1
        else:
            lo = n + 1
        if lo > hi:
            break
    count, inv, nclusters, t = best
    # Aggregate vertex attributes per cluster.
    counts = np.bincount(inv, minlength=nclusters).astype(np.float64)
    p = np.zeros((nclusters, 3))
    n = np.zeros((nclusters, 3))
    u = np.zeros((nclusters, 2))
    for axis in range(3):
        p[:, axis] = (
            np.bincount(inv, weights=pos[:, axis], minlength=nclusters) / counts
        )
        n[:, axis] = np.bincount(inv, weights=nor[:, axis], minlength=nclusters)
    for axis in range(2):
        u[:, axis] = np.bincount(inv, weights=uv[:, axis], minlength=nclusters) / counts
    lens = np.linalg.norm(n, axis=1, keepdims=True)
    n = n / np.maximum(lens, 1e-9)
    return p, n, u, t


def image_to_webp(source_path: Path, size: int, quality: int = 62) -> bytes:
    im = Image.open(source_path)
    if im.mode not in ("RGB", "RGBA"):
        im = im.convert("RGB")
    if im.size != (size, size):
        im = im.resize((size, size), Image.LANCZOS)
    out = io.BytesIO()
    im.save(out, format="WEBP", quality=quality, method=4)
    return out.getvalue()


def image_bytes_to_webp(data: bytes, size: int, quality: int = 62) -> bytes:
    im = Image.open(io.BytesIO(data))
    if im.size != (size, size):
        im = im.resize((size, size), Image.LANCZOS)
    out = io.BytesIO()
    im.save(out, format="WEBP", quality=quality, method=4)
    return out.getvalue()


def build_glb(gltf_path: Path, spec, out_path: Path):
    j, prims = collect_primitives(gltf_path, spec["nodes"])
    # Group primitives by material index, decimating each primitive.
    by_mat = {}
    for prim in prims:
        by_mat.setdefault(prim["mat"], []).append(prim)
    mat_defs = j.get("materials", [])
    textures = j.get("textures", [])
    images = j.get("images", [])
    src_dir = gltf_path.parent

    mat_images = {}
    for mat_idx in by_mat:
        mat = mat_defs[mat_idx]
        pbr = mat.get("pbrMetallicRoughness", {})

        def resolve_tex(tex_info):
            if not tex_info:
                return None
            tex = textures[tex_info["index"]]
            img = images[tex["source"]]
            uri = img.get("uri")
            return src_dir / uri if uri else None

        mat_images[mat_idx] = {
            "name": mat.get("name", f"material_{mat_idx}"),
            "base": resolve_tex(pbr.get("baseColorTexture")),
            "normal": resolve_tex(mat.get("normalTexture")),
            "mr": resolve_tex(pbr.get("metallicRoughnessTexture")),
            "roughness": float(pbr.get("roughnessFactor", 1.0)),
            "metallic": float(pbr.get("metallicFactor", 1.0)),
        }

    # Decimate per material group proportionally.
    total_raw = sum(sum(len(p["idx"]) // 3 for p in plist) for plist in by_mat.values())
    bin_parts = []
    offset = 0

    def add_view(data: bytes, target=None):
        nonlocal offset
        pad = (4 - (offset % 4)) % 4
        if pad:
            bin_parts.append(b"\x00" * pad)
            offset += pad
        start = offset
        bin_parts.append(data)
        offset += len(data)
        view = {"buffer": 0, "byteOffset": start, "byteLength": len(data)}
        if target is not None:
            view["target"] = target
        return len(views), view

    views = []
    accessors = []
    gltf_images = []
    gltf_textures = []
    gltf_materials = []
    meshes_prims = []
    tex_cache = {}

    texture_report = []

    def add_image(path: Path):
        if path in tex_cache:
            return tex_cache[path]
        data = image_to_webp(path, spec["tex_size"], quality=68)
        filename = f"{path.stem}.webp"
        tex_path = out_path.parent / "tex" / filename
        tex_path.parent.mkdir(parents=True, exist_ok=True)
        tex_path.write_bytes(data)
        texture_report.append(
            {
                "path": str(tex_path),
                "bytes": len(data),
                "sha256": sha256_bytes(data),
            }
        )
        gi = len(gltf_images)
        # External URI (no embedded blob): CSP connect-src blocks blob fetches
        # used by three's ImageBitmapLoader, while same-origin https is allowed.
        gltf_images.append({"uri": filename})
        tex_cache[path] = gi
        return gi

    def add_texture(img_idx):
        ti = len(gltf_textures)
        gltf_textures.append(
            {
                "sampler": 0,
                "source": img_idx,
                "extensions": {"EXT_texture_webp": {"source": img_idx}},
            }
        )
        return ti

    def add_accessor(arr, atype, comp_type, target, minmax=False):
        data = arr.astype("<f4" if comp_type == 5126 else "<u4").tobytes()
        vi, view = add_view(data, target)
        views.append(view)
        acc = {
            "bufferView": vi,
            "componentType": comp_type,
            "count": len(arr),
            "type": atype,
        }
        if minmax:
            acc["min"] = [float(x) for x in arr.min(axis=0)]
            acc["max"] = [float(x) for x in arr.max(axis=0)]
        accessors.append(acc)
        return len(accessors) - 1

    tri_total = 0
    vert_total = 0
    for mat_idx, plist in by_mat.items():
        info = mat_images[mat_idx]
        raw_mat_tris = sum(len(p["idx"]) // 3 for p in plist)
        target = max(60, int(spec["target_tris"] * raw_mat_tris / total_raw))
        all_pos = []
        all_nor = []
        all_uv = []
        all_tris = []
        base_v = 0
        for prim in plist:
            prim_tris = len(prim["idx"]) // 3
            prim_target = max(60, int(round(target * prim_tris / max(1, raw_mat_tris))))
            pos, nor, uv, tris = decimate_prim(prim, prim_target)
            all_pos.append(pos)
            all_nor.append(nor)
            all_uv.append(uv)
            all_tris.append(tris + base_v)
            base_v += len(pos)
        pos = np.concatenate(all_pos)
        nor = np.concatenate(all_nor)
        uv = np.concatenate(all_uv)
        tris = np.concatenate(all_tris)
        # Recenter horizontally and drop base to y=0 so runtime placement uses ground y.
        mn = pos.min(axis=0)
        mx = pos.max(axis=0)
        center = np.array([(mn[0] + mx[0]) / 2, 0.0, (mn[2] + mx[2]) / 2])
        pos = pos - center
        # Replace positions/indices for very small vertex counts.
        pos_a = add_accessor(pos, "VEC3", 5126, 34962, minmax=True)
        nor_a = add_accessor(nor, "VEC3", 5126, 34962)
        uv_a = add_accessor(uv, "VEC2", 5126, 34962)
        if len(pos) <= 65535:
            idx = tris.reshape(-1).astype("<u2")
            data = idx.tobytes()
            vi, view = add_view(data, 34963)
            views.append(view)
            accessors.append(
                {
                    "bufferView": vi,
                    "componentType": 5123,
                    "count": len(idx),
                    "type": "SCALAR",
                }
            )
            idx_a = len(accessors) - 1
        else:
            idx_a = add_accessor(tris.reshape(-1), "SCALAR", 5125, 34963)

        mat_def = {
            "name": info["name"],
            "doubleSided": bool(spec["double_sided"]),
            "pbrMetallicRoughness": {
                "baseColorFactor": [1, 1, 1, 1],
                "metallicFactor": float(spec.get("metallic", 0.0)),
                "roughnessFactor": 1.0,
            },
        }
        if spec.get("alpha_mask"):
            mat_def["alphaMode"] = "MASK"
            mat_def["alphaCutoff"] = 0.5
        if info["base"] and info["base"].exists():
            mat_def["pbrMetallicRoughness"]["baseColorTexture"] = {
                "index": add_texture(add_image(info["base"]))
            }
        if info["mr"] and info["mr"].exists():
            mat_def["pbrMetallicRoughness"]["metallicRoughnessTexture"] = {
                "index": add_texture(add_image(info["mr"]))
            }
        if info["normal"] and info["normal"].exists():
            mat_def["normalTexture"] = {
                "index": add_texture(add_image(info["normal"])),
                "scale": 1.0,
            }
        gltf_materials.append(mat_def)
        meshes_prims.append(
            {
                "attributes": {"POSITION": pos_a, "NORMAL": nor_a, "TEXCOORD_0": uv_a},
                "indices": idx_a,
                "material": len(gltf_materials) - 1,
                "mode": 4,
            }
        )
        tri_total += len(tris)
        vert_total += len(pos)

    bin_blob = b"".join(bin_parts)
    while len(bin_blob) % 4:
        bin_blob += b"\x00"
    gltf = {
        "asset": {"version": "2.0", "generator": "battlebit-golden-scene-assets"},
        "extensions": {},
        "extensionsUsed": ["EXT_texture_webp"],
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": gltf_path.parent.name, "mesh": 0}],
        "meshes": [{"primitives": meshes_prims}],
        "materials": gltf_materials,
        "textures": gltf_textures,
        "images": gltf_images,
        "samplers": [
            {"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}
        ],
        "accessors": accessors,
        "bufferViews": views,
        "buffers": [{"byteLength": len(bin_blob)}],
    }
    json_bytes = json.dumps(gltf, separators=(",", ":")).encode()
    while len(json_bytes) % 4:
        json_bytes += b" "
    total = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
    out = bytearray()
    out += struct.pack("<4sII", b"glTF", 2, total)
    out += struct.pack("<I4s", len(json_bytes), b"JSON") + json_bytes
    out += struct.pack("<I4s", len(bin_blob), b"BIN\x00") + bin_blob
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(bytes(out))
    # Bounds after centering (runtime normalizes against these).
    all_p = np.concatenate([p["pos"] for p in prims])
    return {
        "path": str(out_path),
        "bytes": len(out),
        "sha256": sha256_bytes(bytes(out)),
        "triangles": tri_total,
        "vertices": vert_total,
        "materials": len(gltf_materials),
        "rawTriangles": total_raw,
        "textureFiles": texture_report,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", default="/tmp/opencode/asset-scout")
    ap.add_argument("--out", default="client/src/assets/scene")
    ap.add_argument("--report", default="")
    args = ap.parse_args()
    src = Path(args.source)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    report = {"textures": [], "env": [], "models": []}

    for set_name, files in TEXTURE_SETS.items():
        for role, fname in files.items():
            src_path = src / "textures" / fname
            if not src_path.exists():
                raise SystemExit(f"missing texture source: {src_path}")
            size = 512
            data = image_to_webp(
                src_path, size, quality=62 if role == "diffuse" else 60
            )
            dst = out / "textures" / set_name / f"{role}.webp"
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(data)
            report["textures"].append(
                {
                    "set": set_name,
                    "role": role,
                    "path": str(dst),
                    "bytes": len(data),
                    "sha256": sha256_bytes(data),
                    "sourceFile": fname,
                    "sourceSha256": sha256_file(src_path),
                }
            )

    env_src = src / "hdri" / "wasteland_clouds_puresky_1k.hdr"
    env_dst = out / "env" / "wasteland_clouds_puresky_512.hdr"
    downsample_hdr(env_src, env_dst, 512, 256)
    report["env"].append(
        {
            "path": str(env_dst),
            "bytes": env_dst.stat().st_size,
            "sha256": sha256_file(env_dst),
            "sourceFile": env_src.name,
        }
    )

    for model_id, spec in PROP_SPECS.items():
        res = build_glb(src / spec["gltf"], spec, out / "models" / f"{model_id}.glb")
        res["id"] = model_id
        report["models"].append(res)

    if args.report:
        Path(args.report).write_text(json.dumps(report, indent=2) + "\n")
    total = sum(
        x["bytes"] for x in report["textures"] + report["env"] + report["models"]
    )
    print(
        f"wrote {len(report['textures'])} textures, {len(report['env'])} hdr, {len(report['models'])} models, total {total / 1024:.1f} KiB"
    )
    for m in report["models"]:
        print(
            f"  {m['id']}: {m['bytes'] / 1024:.1f} KiB, tris {m['rawTriangles']} -> {m['triangles']}, verts {m['vertices']}, mats {m['materials']}"
        )


if __name__ == "__main__":
    main()
