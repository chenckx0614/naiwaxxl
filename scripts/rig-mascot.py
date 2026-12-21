"""Automatically rig naiwa/naiwa3d/naiwa_lite.glb with a 15-bone glTF 2.0 skeleton.

Pipeline:
1. Bake upright Y-up transform from node_0.
2. Surgically separate the AI-sculpt's fused armpit crease (Y in [0.47, 0.625])
   and close both the ribcage side wall and inner bicep wall with smooth,
   watertight, golden-yellow UV-matched curved domes so arms can raise/wave
   freely without pulling any belly "batwing" webbing.
3. Solve Cotangent Laplacian heat-equilibrium skinning weights on the cleanly
   separated watertight manifold mesh (100% UV-seam consistent).
4. Write standard glTF 2.0 SkinnedMesh GLB to naiwa/naiwa3d/naiwa_rigged.glb.
"""

from __future__ import annotations

import io
import json
import struct
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy.sparse import coo_matrix, csr_matrix, diags
from scipy.sparse.csgraph import connected_components, dijkstra
from scipy.sparse.linalg import spsolve


ROOT = Path(__file__).resolve().parents[1]
SRC_GLB = ROOT / "naiwa" / "naiwa3d" / "naiwa_lite.glb"
DST_GLB = ROOT / "naiwa" / "naiwa3d" / "naiwa_rigged.glb"

# 15-bone anatomical hierarchy in upright Y-up world coordinates (+X=left, +Y=up, +Z=front)
# (name, parent_index, head_xyz, tail_xyz)
BONES = [
    ("Root",     -1, ( 0.000, 0.000,  0.000), ( 0.000, 0.050,  0.000)),  # 0 (non-deforming root)
    ("Hips",      0, ( 0.000, 0.340,  0.000), ( 0.000, 0.480,  0.010)),  # 1
    ("Spine",     1, ( 0.000, 0.500,  0.010), ( 0.000, 0.675,  0.005)),  # 2
    ("Chest",     2, ( 0.000, 0.695,  0.000), ( 0.000, 0.840,  0.000)),  # 3
    ("Head",      3, ( 0.000, 0.860,  0.010), ( 0.000, 1.060,  0.010)),  # 4
    ("ArmR",      3, (-0.215, 0.655, -0.025), (-0.265, 0.515,  0.000)),  # 5 (viewer's left)
    ("ForearmR",  5, (-0.265, 0.515,  0.000), (-0.255, 0.355,  0.050)),  # 6
    ("ArmL",      3, ( 0.215, 0.655, -0.025), ( 0.265, 0.515,  0.000)),  # 7 (viewer's right)
    ("ForearmL",  7, ( 0.265, 0.515,  0.000), ( 0.255, 0.355,  0.050)),  # 8
    ("ThighR",    1, (-0.140, 0.300,  0.000), (-0.140, 0.180,  0.010)),  # 9
    ("ShinR",     9, (-0.140, 0.180,  0.010), (-0.140, 0.050, -0.010)),  # 10
    ("FootR",    10, (-0.140, 0.040, -0.010), (-0.190, 0.020,  0.110)),  # 11
    ("ThighL",    1, ( 0.140, 0.300,  0.000), ( 0.140, 0.180,  0.010)),  # 12
    ("ShinL",    12, ( 0.140, 0.180,  0.010), ( 0.140, 0.050, -0.010)),  # 13
    ("FootL",    13, ( 0.140, 0.040, -0.010), ( 0.190, 0.020,  0.110)),  # 14
]

DEFORM_BONES = list(range(1, len(BONES)))


def read_glb(path: Path):
    data = path.read_bytes()
    jlen = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20 : 20 + jlen])
    bin_view = memoryview(data)[20 + jlen + 8 :]
    return doc, bin_view


def read_accessor(doc, bin_view, idx):
    a = doc["accessors"][idx]
    bv = doc["bufferViews"][a["bufferView"]]
    types = {5126: np.float32, 5125: np.uint32, 5123: np.uint16, 5121: np.uint8}
    widths = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
    dtype = types[a["componentType"]]
    w = widths[a["type"]]
    off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    stride = bv.get("byteStride", 0)
    itemsize = np.dtype(dtype).itemsize
    if stride and stride != w * itemsize:
        out = np.empty((a["count"], w), dtype=dtype)
        for i in range(a["count"]):
            out[i] = np.frombuffer(bin_view, dtype=dtype, count=w, offset=off + i * stride)
        return out
    return np.frombuffer(bin_view, dtype=dtype, count=a["count"] * w, offset=off).reshape(-1, w).copy()


def quat_to_mat3(q):
    qx, qy, qz, qw = q
    return np.array([
        [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qz * qw),     2 * (qx * qz + qy * qw)],
        [2 * (qx * qy + qz * qw),     1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qx * qw)],
        [2 * (qx * qz - qy * qw),     2 * (qy * qz + qx * qw),     1 - 2 * (qx * qx + qy * qy)],
    ], dtype=np.float32)


def sample_clean_yellow_uv(src_doc, src_bin, wpos, uv):
    """Find a clean golden-yellow frog-skin UV coordinate on the upper flank (no dark crease AO, no white belly)."""
    try:
        bti = src_doc["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
        td = src_doc["textures"][bti]
        img_idx = td.get("source")
        if img_idx is None:
            img_idx = td["extensions"]["EXT_texture_webp"]["source"]
        ibv = src_doc["bufferViews"][src_doc["images"][img_idx]["bufferView"]]
        off = ibv.get("byteOffset", 0)
        tex = np.array(Image.open(io.BytesIO(bytes(src_bin[off : off + ibv["byteLength"]]))).convert("RGB"))
        th, tw, _ = tex.shape
        up = np.clip((uv[:, 0] * tw).astype(int), 0, tw - 1)
        vp = np.clip((uv[:, 1] * th).astype(int), 0, th - 1)
        vc = tex[vp, up]
        m = (
            (np.abs(wpos[:, 0]) > 0.18) & (np.abs(wpos[:, 0]) < 0.24)
            & (wpos[:, 1] > 0.55) & (wpos[:, 1] < 0.66)
            & (wpos[:, 2] > 0.02) & (wpos[:, 2] < 0.12)
            & (vc[:, 0] > 195) & (vc[:, 1] > 130) & (vc[:, 2] < 70)
        )
        if np.any(m):
            med = np.median(vc[m], axis=0)
            best = int(np.argmin(np.linalg.norm(vc[m] - med, axis=1)))
            chosen = uv[m][best].astype(np.float32)
            print(f"Sampled clean golden-yellow skin UV: {chosen.tolist()} (RGB ~ {med.astype(int).tolist()})")
            return chosen
    except Exception as exc:
        print(f"Warning: UV texture sampling fallback ({exc})")
    return np.array([0.5316, 0.3406], dtype=np.float32)


def _get_boundary_edges(faces):
    directed = defaultdict(int)
    for a, b, c in faces:
        directed[(int(a), int(b))] += 1
        directed[(int(b), int(c))] += 1
        directed[(int(c), int(a))] += 1
    return [(u, v) for (u, v), k in directed.items() if k == 1 and directed.get((v, u), 0) == 0]


def _extract_loops(b_edges):
    nxt = defaultdict(list)
    for u, v in b_edges:
        nxt[u].append(v)
    visited = set()
    loops = []
    for u, v in b_edges:
        if (u, v) in visited:
            continue
        lp = [u]
        cur = v
        visited.add((u, v))
        while cur != lp[0]:
            lp.append(cur)
            cand = [w for w in nxt[cur] if (cur, w) not in visited]
            if not cand:
                break
            w = cand[0]
            visited.add((cur, w))
            cur = w
        loops.append(lp)
    return loops


def separate_fused_armpits(wpos, wnorm, uv, faces, yellow_uv):
    """Surgically separate the AI-sculpt's fused lower armpit crease (Y in [0.47, 0.625])
    and cap both the torso rib wall and inner bicep wall watertightly with smooth curved domes.

    Preserves all original vertices, UVs, and normals everywhere outside the cut!
    """
    # 1. Weld at 0.01mm tolerance so UV-seam duplicates unify without collapsing real thin folds
    keys = np.round(wpos * 100000).astype(np.int64)
    _, inv = np.unique(keys, axis=0, return_inverse=True)
    n_w = int(inv.max()) + 1
    wv = np.zeros((n_w, 3), dtype=np.float32)
    wn_w = np.zeros((n_w, 3), dtype=np.float32)
    cnt = np.zeros(n_w, dtype=np.float32)
    np.add.at(wv, inv, wpos)
    np.add.at(wn_w, inv, wnorm)
    np.add.at(cnt, inv, 1.0)
    wv /= cnt[:, None]
    wn_w /= np.maximum(np.linalg.norm(wn_w, axis=1, keepdims=True), 1e-8)

    wf_all = inv[faces]
    valid_f = (wf_all[:, 0] != wf_all[:, 1]) & (wf_all[:, 1] != wf_all[:, 2]) & (wf_all[:, 2] != wf_all[:, 0])
    raw_faces = faces[valid_f]
    wf = wf_all[valid_f]

    x, y, z = wv[:, 0], wv[:, 1], wv[:, 2]

    # Fit smooth torso ellipse rx(y), rz(y), z0(y) for organic curved ribcage capping
    ys_fit = np.arange(0.38, 0.72, 0.02)
    rx_pts, rz_pts, z0_pts = [], [], []
    for y0 in ys_fit:
        m = (np.abs(y - y0) < 0.012) & (np.abs(x) < 0.185)
        pts = wv[m]
        z0 = 0.5 * (pts[:, 2].min() + pts[:, 2].max())
        rz = 0.5 * (pts[:, 2].max() - pts[:, 2].min())
        ms = (np.abs(pts[:, 0]) > 0.10) & (np.abs(pts[:, 2] - z0) < 0.85 * rz)
        ps = pts[ms]
        rhs = np.maximum(0.05, 1.0 - ((ps[:, 2] - z0) / rz) ** 2)
        rx_pts.append(float(np.sqrt(np.median((ps[:, 0] ** 2) / rhs))))
        rz_pts.append(float(rz))
        z0_pts.append(float(z0))
    poly_rx = np.poly1d(np.polyfit(ys_fit, rx_pts, 3))
    poly_rz = np.poly1d(np.polyfit(ys_fit, rz_pts, 3))
    poly_z0 = np.poly1d(np.polyfit(ys_fit, z0_pts, 3))

    # 2. V-groove cut surface |X| = x_plane(y, z) following the exact armpit pinch below Y_ARMPIT
    def x_plane(yv, zv):
        t = (np.clip(yv, 0.46, 0.66) - 0.48) / (0.625 - 0.48)
        base = 0.234 - 0.008 * t - 0.014 * t * t
        return base - 0.09 * np.maximum(0.0, -zv - 0.025)

    Y_ARMPIT = 0.625
    signed_d = np.abs(x) - x_plane(y, z)
    is_arm_v = (signed_d > 0.0) & (y >= 0.32) & (y <= 0.72) & (z > -0.14) & (z < 0.10)

    # Excise a clean +-8mm strip right through the fused armpit crease (clears crushed non-manifold AI crease too!)
    f_d_min = np.min(np.abs(signed_d[wf]), axis=1)
    f_arm = is_arm_v[wf].sum(axis=1)
    f_y = y[wf].mean(axis=1)
    f_x = x[wf].mean(axis=1)
    f_z = z[wf].mean(axis=1)
    cut_cand = (
        (((f_arm > 0) & (f_arm < 3)) | (f_d_min < 0.0085))
        & (f_y >= 0.47) & (f_y <= Y_ARMPIT)
        & (f_z > -0.12) & (f_z < 0.08)
        & (np.abs(f_x) > 0.19) & (np.abs(f_x) < 0.265)
    )

    # Keep ONLY the single largest contiguous cut patch on each side (-X and +X)
    edge_to_faces = defaultdict(list)
    for fi, (a, b, c) in enumerate(wf):
        for u, v in ((a, b), (b, c), (c, a)):
            edge_to_faces[(int(min(u, v)), int(max(u, v)))].append(fi)

    clean_cut = np.zeros(len(wf), dtype=bool)
    for side in (-1, 1):
        cand = set(np.where(cut_cand & (f_x * side > 0))[0])
        comps = []
        seen = set()
        for fi in cand:
            if fi in seen:
                continue
            comp = []
            stk = [fi]
            seen.add(fi)
            while stk:
                cur = stk.pop()
                comp.append(cur)
                a, b, c = wf[cur]
                for u, v in ((a, b), (b, c), (c, a)):
                    for nb in edge_to_faces[(int(min(u, v)), int(max(u, v)))]:
                        if nb in cand and nb not in seen:
                            seen.add(nb)
                            stk.append(nb)
            comps.append(comp)
        comps.sort(key=len, reverse=True)
        if comps:
            for fi in comps[0]:
                clean_cut[fi] = True

    keep = ~clean_cut

    # Clean ear triangles (2+ boundary edges) & any non-manifold pinch vertices
    for _ in range(12):
        be = _get_boundary_edges(wf[keep])
        be_set = set(be)
        v_out = defaultdict(int)
        for u, v in be:
            v_out[u] += 1
        pinch = {u for u, c in v_out.items() if c > 1}
        changed = False
        for fi in np.where(keep)[0]:
            a, b, c = wf[fi]
            eb = int((a, b) in be_set) + int((b, c) in be_set) + int((c, a) in be_set)
            if eb >= 2:
                keep[fi] = False
                changed = True
            elif pinch and (a in pinch or b in pinch or c in pinch):
                if y[wf[fi]].mean() <= Y_ARMPIT + 0.02 and (is_arm_v[wf[fi]].sum() in (1, 2) or eb >= 1):
                    keep[fi] = False
                    changed = True
        if not changed:
            break

    be = _get_boundary_edges(wf[keep])
    loops = _extract_loops(be)
    assert len(loops) == 2, f"Expected 2 clean armpit loops, got {len(loops)}"

    # 3. Build smooth curved watertight caps in newly appended raw vertices (isolated golden-yellow UV island,
    #    exact welded positions at the boundary seam so zero cracks & exact skin-weight binding!)
    cap_pos = []
    cap_uv = []
    cap_faces = []  # indices into cap_pos
    cap_boundary_widx = {}  # welded_idx -> cap_local_idx (for boundary seam normal blending)

    def add_cap_v(pt, w_ref=None):
        idx_c = len(cap_pos)
        cap_pos.append(np.asarray(pt, dtype=np.float32))
        cap_uv.append(yellow_uv.copy())
        if w_ref is not None:
            cap_boundary_widx[idx_c] = w_ref
        return idx_c

    def fill_loop_with_curved_dome(loop_c_ids, side_sign, is_torso_cap):
        """Fill closed oriented loop (in existing half-edge order) using 2 concentric rings + center."""
        pts = np.array([cap_pos[c] for c in loop_c_ids], dtype=np.float32)
        cy = float(pts[:, 1].mean())
        cz = float(pts[:, 2].mean())
        cx = float(pts[:, 0].mean())

        def project_pt(p_base, blend_depth):
            """Project interior cap point smoothly onto organic curved ribcage or inner bicep."""
            px, py, pz = float(p_base[0]), float(p_base[1]), float(p_base[2])
            if is_torso_cap:
                # Follow the natural smooth round torso ellipse (tucked gently ~4mm inward for sleek separation!)
                rx_e = float(poly_rx(np.clip(py, 0.38, 0.70))) * 0.945
                rz_e = float(poly_rz(np.clip(py, 0.38, 0.70)))
                z0_e = float(poly_z0(np.clip(py, 0.38, 0.70)))
                rad_term = max(0.08, 1.0 - ((pz - z0_e) / max(rz_e, 0.08)) ** 2)
                x_target = side_sign * rx_e * np.sqrt(rad_term)
                px = (1.0 - blend_depth) * px + blend_depth * x_target
            else:
                # Round inner bicep cylinder tucked smoothly +11mm outward into the arm -> crisp ~1cm clearance gap!
                x_target = cx + side_sign * 0.011
                px = (1.0 - blend_depth) * px + blend_depth * x_target
            return np.array([px, py, pz], dtype=np.float32)

        center_pt = project_pt([cx, cy, cz], 1.0)
        c_id = add_cap_v(center_pt)

        n = len(loop_c_ids)
        ring1 = []
        ring2 = []
        for k in range(n):
            p = pts[k]
            p1 = project_pt(0.68 * p + 0.32 * center_pt, 0.55)
            p2 = project_pt(0.32 * p + 0.68 * center_pt, 0.90)
            ring1.append(add_cap_v(p1))
            ring2.append(add_cap_v(p2))

        for k in range(n):
            u = loop_c_ids[k]
            v = loop_c_ids[(k + 1) % n]
            r1u, r1v = ring1[k], ring1[(k + 1) % n]
            r2u, r2v = ring2[k], ring2[(k + 1) % n]
            # Reversed boundary edge (v -> u) matches original mesh orientation 100% consistently!
            cap_faces.append((v, u, r1u))
            cap_faces.append((v, r1u, r1v))
            cap_faces.append((r1v, r1u, r2u))
            cap_faces.append((r1v, r2u, r2v))
            cap_faces.append((r2v, r2u, c_id))

    for lp in loops:
        flags = [bool(is_arm_v[v]) for v in lp]
        n = len(lp)
        t_idxs = [k for k in range(n) if flags[k] != flags[(k + 1) % n]]
        assert len(t_idxs) == 2, f"Expected 2 transitions on armpit loop, got {len(t_idxs)}"

        if flags[t_idxs[0]] and not flags[(t_idxs[0] + 1) % n]:
            start = (t_idxs[0] + 1) % n
        else:
            start = (t_idxs[1] + 1) % n
        lp = lp[start:] + lp[:start]
        flags = [bool(is_arm_v[v]) for v in lp]
        k_split = flags.index(True)

        # Create boundary seam vertices at EXACT welded positions wv[v]
        w_to_c = {w_id: add_cap_v(wv[w_id], w_ref=w_id) for w_id in lp}
        torso_arc = [w_to_c[w_id] for w_id in lp[:k_split]]
        arm_arc = [w_to_c[w_id] for w_id in lp[k_split:]]

        T_start, T_end = torso_arc[0], torso_arc[-1]
        A_start, A_end = arm_arc[0], arm_arc[-1]
        side_sign = 1.0 if wv[lp][:, 0].mean() > 0 else -1.0

        # Smooth upward-arched armpit roof bridge (M=6 vertices)
        p1 = 0.5 * (cap_pos[T_end] + cap_pos[A_start])
        p2 = 0.5 * (cap_pos[A_end] + cap_pos[T_start])
        M = 6
        arch = []
        for i in range(1, M + 1):
            s = i / (M + 1)
            pt = (1.0 - s) * p1 + s * p2
            pt[1] += 0.008 * np.sin(np.pi * s)
            arch.append(add_cap_v(pt))

        # Two armpit corner triangles bridging the top edges
        cap_faces.append((A_start, T_end, arch[0]))
        cap_faces.append((T_start, A_end, arch[-1]))

        torso_loop = torso_arc + arch
        arm_loop = arm_arc + list(reversed(arch))
        fill_loop_with_curved_dome(torso_loop, side_sign, is_torso_cap=True)
        fill_loop_with_curved_dome(arm_loop, side_sign, is_torso_cap=False)

    # 4. Compute smooth area-weighted vertex normals on cap vertices (blending boundary normals with original mesh!)
    cap_pos_arr = np.array(cap_pos, dtype=np.float32)
    cap_uv_arr = np.array(cap_uv, dtype=np.float32)
    cap_faces_arr = np.array(cap_faces, dtype=np.int32)

    cap_norm = np.zeros_like(cap_pos_arr)
    v0 = cap_pos_arr[cap_faces_arr[:, 0]]
    v1 = cap_pos_arr[cap_faces_arr[:, 1]]
    v2 = cap_pos_arr[cap_faces_arr[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    np.add.at(cap_norm, cap_faces_arr[:, 0], fn)
    np.add.at(cap_norm, cap_faces_arr[:, 1], fn)
    np.add.at(cap_norm, cap_faces_arr[:, 2], fn)
    # Blend boundary seam normals with original adjacent normals so lighting transitions seamlessly
    for c_idx, w_ref in cap_boundary_widx.items():
        n_c = cap_norm[c_idx]
        n_c_len = float(np.linalg.norm(n_c))
        if n_c_len > 1e-8:
            n_c = n_c / n_c_len
        cap_norm[c_idx] = 0.45 * n_c + 0.55 * wn_w[w_ref]
    cap_norm /= np.maximum(np.linalg.norm(cap_norm, axis=1, keepdims=True), 1e-8)

    # 5. Merge kept original mesh + new watertight caps, and compact unused raw vertices
    kept_raw_faces = raw_faces[keep]
    base_offset = len(wpos)
    merged_pos = np.vstack([wpos, cap_pos_arr])
    merged_norm = np.vstack([wnorm, cap_norm])
    merged_uv = np.vstack([uv, cap_uv_arr])
    merged_faces = np.vstack([kept_raw_faces, cap_faces_arr + base_offset])

    used = np.unique(merged_faces)
    remap = np.full(len(merged_pos), -1, dtype=np.int32)
    remap[used] = np.arange(len(used), dtype=np.int32)
    out_pos = merged_pos[used].astype(np.float32)
    out_norm = merged_norm[used].astype(np.float32)
    out_uv = merged_uv[used].astype(np.float32)
    out_faces = remap[merged_faces].astype(np.int32)

    # Verify watertightness & single connected component on welded result!
    ck_keys = np.round(out_pos * 100000).astype(np.int64)
    _, ck_inv = np.unique(ck_keys, axis=0, return_inverse=True)
    ck_wf = ck_inv[out_faces]
    ck_be = _get_boundary_edges(ck_wf)
    e0 = np.concatenate([ck_wf[:, 0], ck_wf[:, 1], ck_wf[:, 2]])
    e1 = np.concatenate([ck_wf[:, 1], ck_wf[:, 2], ck_wf[:, 0]])
    n_ck = int(ck_inv.max()) + 1
    nc, _ = connected_components(csr_matrix((np.ones(len(e0)), (e0, e1)), shape=(n_ck, n_ck)), directed=False)
    print(
        f"Armpit separation complete: raw_verts={len(out_pos)}, faces={len(out_faces)}, "
        f"welded={n_ck}, open_boundary_edges={len(ck_be)}, components={nc}"
    )
    assert len(ck_be) == 0, f"Mesh not watertight after armpit separation: {len(ck_be)} open edges!"
    assert nc == 1, f"Expected 1 connected component, got {nc}"

    return out_pos, out_norm, out_uv, out_faces


def point_seg_dist(pts, a, b):
    a = np.asarray(a, dtype=np.float32)
    b = np.asarray(b, dtype=np.float32)
    ab = b - a
    ab2 = float(np.dot(ab, ab)) + 1e-12
    t = np.clip(((pts - a) @ ab) / ab2, 0.0, 1.0)
    proj = a + t[:, None] * ab[None, :]
    return np.linalg.norm(pts - proj, axis=1)


def build_cotangent_laplacian(verts, faces):
    """Symmetric positive semi-definite cotangent-weighted Laplacian + lumped mass."""
    n = len(verts)
    i0, i1, i2 = faces[:, 0], faces[:, 1], faces[:, 2]
    v0, v1, v2 = verts[i0], verts[i1], verts[i2]

    def cot_angle(u, v):
        dot = np.sum(u * v, axis=1)
        cross = np.linalg.norm(np.cross(u, v), axis=1)
        return np.clip(dot / np.maximum(cross, 1e-8), 0.01, 50.0)

    c0 = 0.5 * cot_angle(v1 - v0, v2 - v0)
    c1 = 0.5 * cot_angle(v2 - v1, v0 - v1)
    c2 = 0.5 * cot_angle(v0 - v2, v1 - v2)

    rows = np.concatenate([i1, i2, i2, i0, i0, i1])
    cols = np.concatenate([i2, i1, i0, i2, i1, i0])
    vals = np.concatenate([c0, c0, c1, c1, c2, c2])

    W = coo_matrix((vals, (rows, cols)), shape=(n, n)).tocsr()
    deg = np.asarray(W.sum(axis=1)).ravel()
    L = diags(deg) - W

    areas = 0.5 * np.linalg.norm(np.cross(v1 - v0, v2 - v0), axis=1)
    mass = np.zeros(n, dtype=np.float64)
    np.add.at(mass, i0, areas / 3.0)
    np.add.at(mass, i1, areas / 3.0)
    np.add.at(mass, i2, areas / 3.0)
    mass = np.maximum(mass, 1e-10)
    return L, mass


def compute_heat_weights(wpos, faces):
    """Compute anatomical bone weights via surface geodesic separation + Laplacian heat diffusion."""
    keys = np.round(wpos * 100000).astype(np.int64)
    _, inv = np.unique(keys, axis=0, return_inverse=True)
    n_w = int(inv.max()) + 1
    wverts = np.zeros((n_w, 3), dtype=np.float32)
    counts = np.zeros(n_w, dtype=np.float32)
    np.add.at(wverts, inv, wpos)
    np.add.at(counts, inv, 1.0)
    wverts /= counts[:, None]
    wfaces = inv[faces]

    e0 = np.concatenate([wfaces[:, 0], wfaces[:, 1], wfaces[:, 2], wfaces[:, 1], wfaces[:, 2], wfaces[:, 0]])
    e1 = np.concatenate([wfaces[:, 1], wfaces[:, 2], wfaces[:, 0], wfaces[:, 0], wfaces[:, 1], wfaces[:, 2]])
    elen = np.linalg.norm(wverts[e0] - wverts[e1], axis=1).astype(np.float64)
    geo_graph = csr_matrix((elen, (e0, e1)), shape=(n_w, n_w))

    x, y, z = wverts[:, 0], wverts[:, 1], wverts[:, 2]

    # Exact topological arm isolation!
    # Because separate_fused_armpits() cleanly detached both arms below Y~0.62,
    # the submesh (y < 0.595) splits into EXACTLY 3 disconnected components:
    #   Right Arm (x_mean < -0.20), Left Arm (x_mean > +0.20), and Torso+Legs (|x_mean| < 0.05)!
    sub_mask = y < 0.595
    sub_idx = np.where(sub_mask)[0]
    sub_remap = np.full(n_w, -1, dtype=np.int32)
    sub_remap[sub_idx] = np.arange(len(sub_idx), dtype=np.int32)
    sub_em = sub_mask[e0] & sub_mask[e1]
    sub_g = csr_matrix(
        (np.ones(int(sub_em.sum()), dtype=np.float32), (sub_remap[e0[sub_em]], sub_remap[e1[sub_em]])),
        shape=(len(sub_idx), len(sub_idx)),
    )
    n_sc, sc_labels = connected_components(sub_g, directed=False)

    is_armR_low = np.zeros(n_w, dtype=bool)
    is_armL_low = np.zeros(n_w, dtype=bool)
    for c in range(n_sc):
        members = sub_idx[sc_labels == c]
        if len(members) < 20:
            continue
        xm = float(x[members].mean())
        ym = float(y[members].mean())
        if ym > 0.30 and xm < -0.18:
            is_armR_low[members] = True
        elif ym > 0.30 and xm > 0.18:
            is_armL_low[members] = True

    print(f"Exact detached arm verts (y<0.595): ArmR={int(is_armR_low.sum())}, ArmL={int(is_armL_low.sum())}")
    assert is_armR_low.sum() > 400 and is_armL_low.sum() > 400, "Failed to isolate detached arm components!"

    # Include the upper bicep & round shoulder deltoid cap (Y in [0.595, 0.705]) outside the groove/shoulder line
    t_arm = (np.clip(y, 0.58, 0.70) - 0.48) / (0.625 - 0.48)
    xp_up = (0.234 - 0.008 * t_arm - 0.014 * t_arm * t_arm) - 0.09 * np.maximum(0.0, -z - 0.025)
    xp_up = np.where(y > 0.625, 0.195, xp_up)
    is_armR = is_armR_low | ((y >= 0.595) & (y <= 0.705) & (x < -xp_up) & (z > -0.14) & (z < 0.09))
    is_armL = is_armL_low | ((y >= 0.595) & (y <= 0.705) & (x >  xp_up) & (z > -0.14) & (z < 0.09))

    is_forearmR = is_armR & (y < 0.505)
    is_upperarmR = is_armR & (y >= 0.505)
    is_forearmL = is_armL & (y < 0.505)
    is_upperarmL = is_armL & (y >= 0.505)

    is_legR = (y < 0.315) & (x < 0.0)
    is_legL = (y < 0.315) & (x >= 0.0)

    nb = len(BONES)
    nearest = np.full(n_w, 2, dtype=np.int32)
    min_d = np.full(n_w, 1e9, dtype=np.float32)

    torso_mask = ~(is_armR | is_armL | is_legR | is_legL)
    for b_idx in [1, 2, 3, 4]:  # Hips, Spine, Chest, Head
        d = point_seg_dist(wverts, BONES[b_idx][2], BONES[b_idx][3])
        if b_idx == 4:
            d = np.where(y < 0.815, d + 0.25, d * 0.85)
        elif b_idx == 1:
            d = np.where(y > 0.43, d + 0.20, d)
        better = torso_mask & (d < min_d)
        nearest[better] = b_idx
        min_d[better] = d[better]

    nearest[is_upperarmR] = 5
    nearest[is_forearmR] = 6
    nearest[is_upperarmL] = 7
    nearest[is_forearmL] = 8

    nearest[is_legR & (y >= 0.19)] = 9
    nearest[is_legR & (y >= 0.065) & (y < 0.19)] = 10
    nearest[is_legR & (y < 0.065)] = 11

    nearest[is_legL & (y >= 0.19)] = 12
    nearest[is_legL & (y >= 0.065) & (y < 0.19)] = 13
    nearest[is_legL & (y < 0.065)] = 14

    L, mass = build_cotangent_laplacian(wverts, wfaces)
    P = np.zeros((n_w, nb), dtype=np.float64)
    P[np.arange(n_w), nearest] = 1.0

    d_assigned = np.zeros(n_w, dtype=np.float64)
    for b_idx in DEFORM_BONES:
        m = nearest == b_idx
        if np.any(m):
            d_assigned[m] = point_seg_dist(wverts[m], BONES[b_idx][2], BONES[b_idx][3])

    lam = 700.0
    conf = 1.0 / np.maximum(d_assigned * d_assigned, 0.0025)
    H_diag = mass * lam * np.clip(conf / 140.0, 0.4, 2.8)
    A = (L + diags(H_diag)).tocsc()
    RHS = (H_diag[:, None]) * P

    print("Solving Laplacian heat equilibrium for 14 deforming bones...", flush=True)
    W_welded = np.zeros((n_w, nb), dtype=np.float64)
    for b_idx in DEFORM_BONES:
        W_welded[:, b_idx] = np.clip(spsolve(A, RHS[:, b_idx]), 0.0, 1.0)

    # Strict anatomical isolation below the armpit arch (zero arm bleed onto ribcage/belly, zero torso bleed onto forearms!)
    W_welded[torso_mask & (y < 0.605), 5:9] = 0.0
    W_welded[torso_mask, 6] = 0.0
    W_welded[torso_mask, 8] = 0.0
    W_welded[torso_mask & (x > -0.14), 5] = 0.0
    W_welded[torso_mask & (x <  0.14), 7] = 0.0
    W_welded[is_armR & (y < 0.605), 1:5] = 0.0
    W_welded[is_armL & (y < 0.605), 1:5] = 0.0
    W_welded[is_armR, 7:9] = 0.0
    W_welded[is_armL, 5:7] = 0.0
    W_welded[is_legR, 12:15] = 0.0
    W_welded[is_legL, 9:12] = 0.0

    # Keep top 4 weights per welded vertex & normalize to sum=1
    top_idx = np.argpartition(-W_welded, 4, axis=1)[:, :4]
    top_w = np.take_along_axis(W_welded, top_idx, axis=1)
    ord_in = np.argsort(-top_w, axis=1)
    top_idx = np.take_along_axis(top_idx, ord_in, axis=1)
    top_w = np.take_along_axis(top_w, ord_in, axis=1)
    sums = np.sum(top_w, axis=1, keepdims=True)
    bad = sums[:, 0] < 1e-6
    top_w[bad] = [1.0, 0.0, 0.0, 0.0]
    top_idx[bad] = [2, 0, 0, 0]
    top_w = np.where(bad[:, None], top_w, top_w / np.maximum(sums, 1e-8))

    joints_raw = top_idx[inv].astype(np.uint8)
    weights_raw = top_w[inv].astype(np.float32)
    return joints_raw, weights_raw, W_welded, inv, wverts


def render_weight_qa(wverts, W_welded, out_path: Path):
    """Render Front & Side views colored by blended bone weights."""
    palette = [
        (80, 80, 80),     # 0 Root
        (255, 195, 65),   # 1 Hips
        (95, 205, 115),   # 2 Spine
        (65, 185, 235),   # 3 Chest
        (255, 115, 165),  # 4 Head
        (255, 110, 55),   # 5 ArmR
        (255, 55, 55),    # 6 ForearmR
        (165, 105, 255),  # 7 ArmL
        (225, 85, 255),   # 8 ForearmL
        (90, 145, 255),   # 9 ThighR
        (75, 225, 215),   # 10 ShinR
        (225, 245, 120),  # 11 FootR
        (255, 155, 115),  # 12 ThighL
        (245, 215, 95),   # 13 ShinL
        (255, 255, 255),  # 14 FootL
    ]
    pal = np.array(palette, dtype=np.float32)
    colors = np.clip(W_welded @ pal, 0, 255).astype(np.uint8)

    img = Image.new("RGB", (1120, 720), (20, 24, 34))
    draw = ImageDraw.Draw(img)

    def draw_view(ox, u_vals, v_vals, depth_vals, title, bone_uv_fn):
        pad_t, ph, pw = 45, 620, 480
        u_min, u_max, v_min, v_max = -0.42, 0.42, -0.04, 1.14
        for idx in np.argsort(depth_vals):
            px = int(ox + (u_vals[idx] - u_min) / (u_max - u_min) * pw)
            py = int(pad_t + ph - (v_vals[idx] - v_min) / (v_max - v_min) * ph)
            draw.rectangle([px - 1, py - 1, px + 1, py + 1], fill=tuple(int(v) for v in colors[idx]))
        for b_idx, (_, _, head, tail) in enumerate(BONES):
            if b_idx == 0:
                continue
            hu, hv = bone_uv_fn(head)
            tu, tv = bone_uv_fn(tail)
            x1 = int(ox + (hu - u_min) / (u_max - u_min) * pw)
            y1 = int(pad_t + ph - (hv - v_min) / (v_max - v_min) * ph)
            x2 = int(ox + (tu - u_min) / (u_max - u_min) * pw)
            y2 = int(pad_t + ph - (tv - v_min) / (v_max - v_min) * ph)
            draw.line([(x1, y1), (x2, y2)], fill=(255, 255, 255), width=2)
            draw.ellipse([x1 - 4, y1 - 4, x1 + 4, y1 + 4], fill=(255, 230, 60), outline=(0, 0, 0))
        draw.text((ox + 16, 12), title, fill=(255, 242, 175))

    draw_view(30,  wverts[:, 0], wverts[:, 1], wverts[:, 2], "FRONT WEIGHTS + SKELETON", lambda p: (p[0], p[1]))
    draw_view(580, wverts[:, 2], wverts[:, 1], wverts[:, 0], "SIDE WEIGHTS + SKELETON",  lambda p: (p[2], p[1]))
    img.save(out_path)


def write_rigged_glb(src_doc, src_bin, wpos, wnorm, uv, indices, joints, weights, out_path: Path):
    """Write a clean, self-contained, Y-up glTF 2.0 rigged GLB preserving all PBR textures."""
    binary = bytearray()
    views = []

    def add_view(payload: bytes, target=None):
        while len(binary) % 4:
            binary.append(0)
        bv = {"buffer": 0, "byteOffset": len(binary), "byteLength": len(payload)}
        if target is not None:
            bv["target"] = target
        views.append(bv)
        binary.extend(payload)
        return len(views) - 1

    new_images = []
    for img_def in src_doc.get("images", []):
        old_bv = src_doc["bufferViews"][img_def["bufferView"]]
        off = old_bv.get("byteOffset", 0)
        blob = bytes(src_bin[off : off + old_bv["byteLength"]])
        bv_idx = add_view(blob)
        entry = {"bufferView": bv_idx, "mimeType": img_def.get("mimeType", "image/jpeg")}
        if "name" in img_def:
            entry["name"] = img_def["name"]
        new_images.append(entry)

    idx_comp = 5123 if indices.max() < 65535 else 5125
    idx_bytes = indices.astype("<u2" if idx_comp == 5123 else "<u4").tobytes()
    idx_bv = add_view(idx_bytes, 34963)
    pos_bv = add_view(wpos.astype("<f4").tobytes(), 34962)
    nrm_bv = add_view(wnorm.astype("<f4").tobytes(), 34962)
    uv_bv  = add_view(uv.astype("<f4").tobytes(), 34962)

    w_q = np.floor(weights * 255.0 + 0.5).astype(np.int32)
    diff = 255 - w_q.sum(axis=1)
    w_q[:, 0] = np.clip(w_q[:, 0] + diff, 0, 255)
    w_u8 = w_q.astype(np.uint8)

    jnt_bv = add_view(joints.astype(np.uint8).tobytes(), 34962)
    wgt_bv = add_view(w_u8.tobytes(), 34962)

    ibm = np.zeros((len(BONES), 4, 4), dtype=np.float32)
    for i, (_, _, head, _) in enumerate(BONES):
        m = np.eye(4, dtype=np.float32)
        m[0, 3] = -head[0]
        m[1, 3] = -head[1]
        m[2, 3] = -head[2]
        ibm[i] = m.T
    ibm_bv = add_view(ibm.astype("<f4").tobytes())

    n_verts = len(wpos)
    accessors = [
        {"bufferView": idx_bv, "componentType": idx_comp, "count": int(indices.size), "type": "SCALAR"},
        {"bufferView": pos_bv, "componentType": 5126, "count": n_verts, "type": "VEC3",
         "min": wpos.min(axis=0).tolist(), "max": wpos.max(axis=0).tolist()},
        {"bufferView": nrm_bv, "componentType": 5126, "count": n_verts, "type": "VEC3"},
        {"bufferView": uv_bv,  "componentType": 5126, "count": n_verts, "type": "VEC2"},
        {"bufferView": jnt_bv, "componentType": 5121, "count": n_verts, "type": "VEC4"},
        {"bufferView": wgt_bv, "componentType": 5121, "normalized": True, "count": n_verts, "type": "VEC4"},
        {"bufferView": ibm_bv, "componentType": 5126, "count": len(BONES), "type": "MAT4"},
    ]

    nodes = [{"name": "NaiwaMesh", "mesh": 0, "skin": 0}]
    children_map = {i: [] for i in range(len(BONES))}
    for i, (_, parent, _, _) in enumerate(BONES):
        if parent >= 0:
            children_map[parent].append(i + 1)

    for i, (name, parent, head, _) in enumerate(BONES):
        if parent >= 0:
            ph = BONES[parent][2]
            rel = [float(head[0] - ph[0]), float(head[1] - ph[1]), float(head[2] - ph[2])]
        else:
            rel = [float(head[0]), float(head[1]), float(head[2])]
        nd = {"name": name, "translation": rel}
        if children_map[i]:
            nd["children"] = children_map[i]
        nodes.append(nd)

    root_wrapper_idx = len(nodes)
    nodes.append({"name": "NaiwaRig", "children": [0, 1]})

    doc = {
        "asset": {"version": "2.0", "generator": "naiwa-auto-rigger"},
        "scene": 0,
        "scenes": [{"name": "Scene", "nodes": [root_wrapper_idx]}],
        "nodes": nodes,
        "skins": [{
            "name": "NaiwaSkeleton",
            "inverseBindMatrices": 6,
            "skeleton": 1,
            "joints": list(range(1, 1 + len(BONES))),
        }],
        "meshes": [{
            "name": "NaiwaMesh",
            "primitives": [{
                "attributes": {
                    "POSITION": 1,
                    "NORMAL": 2,
                    "TEXCOORD_0": 3,
                    "JOINTS_0": 4,
                    "WEIGHTS_0": 5,
                },
                "indices": 0,
                "material": 0,
                "mode": 4,
            }],
        }],
        "materials": src_doc.get("materials", []),
        "textures": src_doc.get("textures", []),
        "samplers": src_doc.get("samplers", []),
        "images": new_images,
        "bufferViews": views,
        "accessors": accessors,
        "buffers": [{"byteLength": len(binary)}],
    }
    if "extensionsUsed" in src_doc:
        doc["extensionsUsed"] = src_doc["extensionsUsed"]

    payload = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf8")
    payload += b" " * (-len(payload) % 4)
    binary.extend(b"\0" * (-len(binary) % 4))
    total_len = 12 + 8 + len(payload) + 8 + len(binary)
    out_path.write_bytes(
        struct.pack("<4sII", b"glTF", 2, total_len)
        + struct.pack("<I4s", len(payload), b"JSON") + payload
        + struct.pack("<I4s", len(binary), b"BIN\0") + binary
    )


def main():
    doc, bin_view = read_glb(SRC_GLB)
    prim = doc["meshes"][0]["primitives"][0]
    pos = read_accessor(doc, bin_view, prim["attributes"]["POSITION"])
    norm = read_accessor(doc, bin_view, prim["attributes"]["NORMAL"])
    uv = read_accessor(doc, bin_view, prim["attributes"]["TEXCOORD_0"])
    indices = read_accessor(doc, bin_view, prim["indices"]).ravel()
    faces = indices.reshape(-1, 3)

    # Bake node_0 rotation into vertices & normals so the rigged model is cleanly Y-up
    R = quat_to_mat3(doc["nodes"][0].get("rotation", [0, 0, 0, 1]))
    wpos = (pos @ R.T).astype(np.float32)
    wnorm = (norm @ R.T).astype(np.float32)
    wnorm /= np.maximum(np.linalg.norm(wnorm, axis=1, keepdims=True), 1e-8)

    yellow_uv = sample_clean_yellow_uv(doc, bin_view, wpos, uv)
    wpos, wnorm, uv, faces = separate_fused_armpits(wpos, wnorm, uv, faces, yellow_uv)

    joints, weights, W_welded, _, wverts = compute_heat_weights(wpos, faces)
    write_rigged_glb(doc, bin_view, wpos, wnorm, uv, faces.ravel(), joints, weights, DST_GLB)
    print(f"Wrote rigged GLB: {DST_GLB} ({DST_GLB.stat().st_size / 1e6:.2f} MB)")

    if "--qa" in sys.argv:
        qa_path = Path(sys.argv[sys.argv.index("--qa") + 1])
        render_weight_qa(wverts, W_welded, qa_path)
        print(f"Saved weight QA image: {qa_path}")


if __name__ == "__main__":
    main()
