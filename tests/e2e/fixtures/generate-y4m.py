"""Pure-Python 3.13 generator for synthetic .y4m video & .png portrait fixtures.

Zero external dependencies (uses only math, pathlib, struct, zlib).
Generates:
  - face-a.y4m & face-a.png  (distinct portrait identity A)
  - face-b.y4m & face-b.png  (distinct portrait identity B)
  - multi-face.y4m           (face A and face B side-by-side)
  - no-face.y4m              (textured chalkboard gradient, zero faces)
"""

from __future__ import annotations

import math
import struct
import zlib
from dataclasses import dataclass
from pathlib import Path

WIDTH = 640
HEIGHT = 480
FPS_NUM = 15
FPS_DEN = 1
NUM_FRAMES = 15
Y4M_HEADER = f"YUV4MPEG2 W{WIDTH} H{HEIGHT} F{FPS_NUM}:{FPS_DEN} Ip A0:0 C420jpeg\n".encode("ascii")


@dataclass(frozen=True)
class PortraitStyle:
    skin: tuple[int, int, int]
    shadow_skin: tuple[int, int, int]
    hair: tuple[int, int, int]
    hair_highlight: tuple[int, int, int]
    iris: tuple[int, int, int]
    lip_upper: tuple[int, int, int]
    lip_lower: tuple[int, int, int]
    shirt: tuple[int, int, int]
    bg_top: tuple[int, int, int]
    bg_bottom: tuple[int, int, int]
    jaw_taper: float
    eye_dx_ratio: float
    eye_rx_ratio: float
    eye_ry_ratio: float
    brow_arch: float
    brow_thickness: float
    nose_width_ratio: float
    nose_len_ratio: float
    mouth_width_ratio: float
    smile_curve: float
    hair_volume: float
    has_stubble_mustache: bool


FACE_A_STYLE = PortraitStyle(
    skin=(226, 184, 156),
    shadow_skin=(162, 118, 94),
    hair=(32, 26, 22),
    hair_highlight=(64, 52, 44),
    iris=(62, 102, 138),
    lip_upper=(168, 100, 92),
    lip_lower=(204, 132, 122),
    shirt=(36, 62, 104),
    bg_top=(178, 194, 212),
    bg_bottom=(132, 152, 174),
    jaw_taper=0.22,
    eye_dx_ratio=0.39,
    eye_rx_ratio=0.22,
    eye_ry_ratio=0.095,
    brow_arch=0.018,
    brow_thickness=0.065,
    nose_width_ratio=0.145,
    nose_len_ratio=0.25,
    mouth_width_ratio=0.34,
    smile_curve=0.045,
    hair_volume=1.06,
    has_stubble_mustache=True,
)

FACE_B_STYLE = PortraitStyle(
    skin=(142, 92, 64),
    shadow_skin=(88, 52, 34),
    hair=(86, 40, 24),
    hair_highlight=(128, 66, 40),
    iris=(42, 26, 18),
    lip_upper=(108, 60, 52),
    lip_lower=(138, 82, 72),
    shirt=(40, 92, 68),
    bg_top=(216, 200, 178),
    bg_bottom=(176, 156, 132),
    jaw_taper=0.12,
    eye_dx_ratio=0.43,
    eye_rx_ratio=0.24,
    eye_ry_ratio=0.115,
    brow_arch=0.055,
    brow_thickness=0.045,
    nose_width_ratio=0.185,
    nose_len_ratio=0.21,
    mouth_width_ratio=0.31,
    smile_curve=0.012,
    hair_volume=1.24,
    has_stubble_mustache=False,
)


def _clamp_u8(v: float) -> int:
    iv = int(v + 0.5)
    if iv < 0:
        return 0
    if iv > 255:
        return 255
    return iv


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def _smoothstep(edge0: float, edge1: float, x: float) -> float:
    if edge1 <= edge0:
        return 0.0
    t = (x - edge0) / (edge1 - edge0)
    if t <= 0.0:
        return 0.0
    if t >= 1.0:
        return 1.0
    return t * t * (3.0 - 2.0 * t)


def _hash_noise(x: int, y: int) -> float:
    n = (x * 374761393 + y * 668265263) & 0xFFFFFFFF
    n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
    n = n ^ (n >> 16)
    return (n & 0xFF) / 255.0 - 0.5


def _blend_pixel(
    buf: bytearray,
    idx: int,
    r: float,
    g: float,
    b: float,
    alpha: float,
) -> None:
    if alpha <= 0.0:
        return
    if alpha >= 1.0:
        buf[idx] = _clamp_u8(r)
        buf[idx + 1] = _clamp_u8(g)
        buf[idx + 2] = _clamp_u8(b)
        return
    inv = 1.0 - alpha
    buf[idx] = _clamp_u8(buf[idx] * inv + r * alpha)
    buf[idx + 1] = _clamp_u8(buf[idx + 1] * inv + g * alpha)
    buf[idx + 2] = _clamp_u8(buf[idx + 2] * inv + b * alpha)


def render_background(
    buf: bytearray,
    w: int,
    h: int,
    top_rgb: tuple[int, int, int],
    bot_rgb: tuple[int, int, int],
) -> None:
    tr, tg, tb = top_rgb
    br, bg, bb = bot_rgb
    cx = w * 0.5
    cy = h * 0.42
    max_r2 = (w * 0.7) ** 2

    for y in range(h):
        ty = y / max(1, h - 1)
        row_r = _lerp(tr, br, ty)
        row_g = _lerp(tg, bg, ty)
        row_b = _lerp(tb, bb, ty)
        dy2 = (y - cy) ** 2
        row_off = y * w * 3
        for x in range(w):
            dist2 = (x - cx) ** 2 + dy2
            vig = 1.0 - 0.14 * min(1.0, dist2 / max_r2)
            grain = _hash_noise(x, y) * 3.0
            i = row_off + x * 3
            buf[i] = _clamp_u8(row_r * vig + grain)
            buf[i + 1] = _clamp_u8(row_g * vig + grain)
            buf[i + 2] = _clamp_u8(row_b * vig + grain)


def render_portrait(
    buf: bytearray,
    w: int,
    h: int,
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    style: PortraitStyle,
) -> None:
    sr, sg, sb = style.skin
    ssr, ssg, ssb = style.shadow_skin
    hr, hg, hb = style.hair
    hhr, hhg, hhb = style.hair_highlight
    ir, ig, ib = style.iris
    lur, lug, lub = style.lip_upper
    llr, llg, llb = style.lip_lower
    shr, shg, shb = style.shirt

    # Key light from upper-left front
    lx, ly, lz = -0.32, -0.40, 0.86

    # 1. Hair Back Volume (rendered before shoulders/neck/head so face & neck layer cleanly)
    hair_rx = rx * style.hair_volume
    hair_ry = ry * (1.03 if style.hair_volume > 1.1 else 0.95)
    hair_cy = cy - ry * 0.14
    hy0 = max(0, int(hair_cy - hair_ry - 6))
    hy1 = min(h, int(cy + ry * (0.72 if style.hair_volume > 1.1 else 0.18)))
    hx0 = max(0, int(cx - hair_rx - 6))
    hx1 = min(w, int(cx + hair_rx + 7))
    for y in range(hy0, hy1):
        dy = (y - hair_cy) / hair_ry
        row_off = y * w * 3
        for x in range(hx0, hx1):
            dx = (x - cx) / hair_rx
            wave = 0.03 * math.sin(y * 0.14 + x * 0.05) if style.hair_volume > 1.1 else 0.012 * math.sin(y * 0.18)
            d = math.hypot(dx, dy) + wave
            if d < 1.03:
                alpha = 1.0 - _smoothstep(0.95, 1.03, d)
                strand = 0.90 + 0.06 * math.sin((x - cx) * 0.25 + y * 0.06) + 0.04 * _hash_noise(x, y // 2)
                spec = max(0.0, 1.0 - abs(dy + 0.45) * 2.4) * 0.45
                r = _lerp(hr, hhr, spec) * strand
                g = _lerp(hg, hhg, spec) * strand
                b = _lerp(hb, hhb, spec) * strand
                _blend_pixel(buf, row_off + x * 3, r, g, b, alpha)

    # 2. Shoulders & Shirt (smooth curved trapezius slope)
    sh_w = rx * 2.25
    sh_h = ry * 1.15
    sh_cy = cy + ry * 2.18
    sh_y0 = max(0, int(sh_cy - sh_h - 4))
    for y in range(sh_y0, h):
        dy = (y - sh_cy) / sh_h
        row_off = y * w * 3
        for x in range(max(0, int(cx - sh_w - 4)), min(w, int(cx + sh_w + 5))):
            dx = (x - cx) / sh_w
            d = math.hypot(dx, dy)
            if d < 1.02:
                alpha = 1.0 - _smoothstep(0.96, 1.02, d)
                shade = 0.85 + 0.18 * max(0.0, (-dx * 0.35 + (1.0 - max(0.0, dy)) * 0.45))
                v_collar = abs(x - cx) / max(1.0, (y - (cy + ry * 1.15)) * 0.75 + rx * 0.25)
                if y > cy + ry * 1.15 and y < cy + ry * 1.60 and v_collar < 0.85:
                    shade *= 0.88
                _blend_pixel(buf, row_off + x * 3, shr * shade, shg * shade, shb * shade, alpha)

    # 3. Neck with chin cast shadow
    neck_rx = rx * 0.44
    neck_y0 = max(0, int(cy + ry * 0.55))
    neck_y1 = min(h, int(cy + ry * 1.38))
    chin_y = cy + ry * 0.94
    for y in range(neck_y0, neck_y1):
        row_off = y * w * 3
        chin_dist = max(0.0, (y - chin_y + ry * 0.08) / (ry * 0.36))
        chin_shadow = 0.54 + 0.46 * _smoothstep(0.0, 1.0, chin_dist)
        for x in range(max(0, int(cx - neck_rx - 3)), min(w, int(cx + neck_rx + 4))):
            nx = (x - cx) / neck_rx
            if abs(nx) < 1.04:
                alpha = 1.0 - _smoothstep(0.92, 1.04, abs(nx))
                nz = math.sqrt(max(0.04, 1.0 - min(1.0, nx * nx)))
                ndotl = max(0.15, nx * lx + nz * lz)
                cyl_shade = (0.42 + 0.58 * ndotl) * chin_shadow
                r = _lerp(ssr, sr, cyl_shade)
                g = _lerp(ssg, sg, cyl_shade)
                b = _lerp(ssb, sb, cyl_shade)
                _blend_pixel(buf, row_off + x * 3, r, g, b, alpha)

    # 4. Ears
    for side in (-1.0, 1.0):
        ex = cx + side * rx * 0.96
        ey = cy + ry * 0.06
        erx = rx * 0.14
        ery = ry * 0.21
        for y in range(max(0, int(ey - ery - 2)), min(h, int(ey + ery + 3))):
            dy = (y - ey) / ery
            row_off = y * w * 3
            for x in range(max(0, int(ex - erx - 2)), min(w, int(ex + erx + 3))):
                dx = (x - ex) / erx
                d = math.hypot(dx, dy)
                if d < 1.04:
                    alpha = 1.0 - _smoothstep(0.88, 1.04, d)
                    concha = 0.72 if math.hypot(dx + side * 0.18, dy) < 0.55 else 0.92
                    shade = concha * (0.85 if side > 0 else 0.96)
                    _blend_pixel(buf, row_off + x * 3, sr * shade, sg * shade, sb * shade, alpha)

    # 5. Head / Face 2.5D Lambertian Shell with Jaw Taper
    fy0 = max(0, int(cy - ry - 4))
    fy1 = min(h, int(cy + ry + 4))
    fx0 = max(0, int(cx - rx - 4))
    fx1 = min(w, int(cx + rx + 5))
    for y in range(fy0, fy1):
        ny = (y - cy) / ry
        taper = 1.0 - style.jaw_taper * max(0.0, ny) ** 1.4
        eff_rx = rx * taper
        row_off = y * w * 3
        for x in range(max(0, int(cx - eff_rx - 4)), min(w, int(cx + eff_rx + 5))):
            nx = (x - cx) / eff_rx
            r2 = nx * nx + ny * ny
            if r2 < 1.04:
                d = math.sqrt(r2)
                alpha = 1.0 - _smoothstep(0.95, 1.02, d)
                nz = math.sqrt(max(0.02, 1.0 - min(1.0, r2)))
                ndotl = max(0.0, nx * lx + ny * ly + nz * lz)

                # Cheekbone / forehead / chin 3D relief
                forehead_hi = 0.08 * math.exp(-((nx + 0.15) ** 2 / 0.25 + (ny + 0.45) ** 2 / 0.12))
                cheek_hi_l = 0.06 * math.exp(-((nx + 0.46) ** 2 / 0.10 + (ny - 0.16) ** 2 / 0.09))
                cheek_hi_r = 0.05 * math.exp(-((nx - 0.46) ** 2 / 0.10 + (ny - 0.16) ** 2 / 0.09))
                limb = 0.72 + 0.28 * _smoothstep(0.0, 0.55, nz)

                # Orbital socket shading around eyes
                eye_ny = -0.02
                eye_nx = style.eye_dx_ratio
                orb_l = 0.14 * math.exp(-(((nx + eye_nx) / 0.26) ** 2 + ((ny - (eye_ny - 0.03)) / 0.14) ** 2))
                orb_r = 0.14 * math.exp(-(((nx - eye_nx) / 0.26) ** 2 + ((ny - (eye_ny - 0.03)) / 0.14) ** 2))

                # Subtle nasolabial fold shadow
                fold_l = 0.06 * math.exp(-(((nx + 0.26 + 0.12 * max(0.0, ny - 0.15)) / 0.07) ** 2 + ((ny - 0.34) / 0.22) ** 2))
                fold_r = 0.06 * math.exp(-(((nx - 0.26 - 0.12 * max(0.0, ny - 0.15)) / 0.07) ** 2 + ((ny - 0.34) / 0.22) ** 2))

                shade = (0.34 + 0.66 * ndotl + forehead_hi + cheek_hi_l + cheek_hi_r - orb_l - orb_r - fold_l - fold_r) * limb
                shade = max(0.12, min(1.08, shade))
                micro = _hash_noise(x, y) * 3.5

                r = _lerp(ssr, sr, min(1.0, shade)) + max(0.0, shade - 1.0) * 90.0 + micro
                g = _lerp(ssg, sg, min(1.0, shade)) + max(0.0, shade - 1.0) * 80.0 + micro
                b = _lerp(ssb, sb, min(1.0, shade)) + max(0.0, shade - 1.0) * 70.0 + micro

                # Mustache / subtle upper lip shadow for Face A identity contrast
                if style.has_stubble_mustache:
                    m_dx = abs(nx) / 0.34
                    m_dy = (ny - 0.375) / 0.055
                    if m_dx < 1.0 and abs(m_dy) < 1.0:
                        m_mask = (1.0 - _smoothstep(0.45, 1.0, m_dx)) * (1.0 - _smoothstep(0.3, 1.0, abs(m_dy)))
                        m_tex = 0.55 + 0.45 * _hash_noise(x * 2, y * 2)
                        r = _lerp(r, hr * 1.35, m_mask * 0.48 * m_tex)
                        g = _lerp(g, hg * 1.35, m_mask * 0.48 * m_tex)
                        b = _lerp(b, hb * 1.35, m_mask * 0.48 * m_tex)

                _blend_pixel(buf, row_off + x * 3, r, g, b, alpha)

    # 6. Forehead Hairline / Top Hair Cap (seamless blend with back hair)
    hl_y_base = cy - ry * 0.56
    for y in range(max(0, int(cy - ry * 1.10)), min(h, int(cy - ry * 0.25))):
        ny = (y - cy) / ry
        row_off = y * w * 3
        for x in range(max(0, int(cx - rx * 1.08)), min(w, int(cx + rx * 1.09))):
            nx = (x - cx) / rx
            head_d = math.hypot(nx, ny / 1.02)
            part_offset = 0.06 * math.exp(-((nx + 0.25) ** 2) / 0.04) if style.hair_volume < 1.1 else 0.0
            hairline_y = hl_y_base - ry * (0.10 * (nx * nx) - part_offset)
            if y < hairline_y + 4 and head_d < 1.00:
                h_alpha = (1.0 - _smoothstep(hairline_y - 3.0, hairline_y + 3.0, float(y))) * (1.0 - _smoothstep(0.92, 1.00, head_d))
                if h_alpha > 0.0:
                    strand = 0.90 + 0.06 * math.sin((x - cx) * 0.25 + y * 0.06) + 0.04 * _hash_noise(x, y // 2)
                    spec = max(0.0, 1.0 - abs(ny + 0.72) * 3.0) * 0.40
                    r = _lerp(hr, hhr, spec) * strand
                    g = _lerp(hg, hhg, spec) * strand
                    b = _lerp(hb, hhb, spec) * strand
                    _blend_pixel(buf, row_off + x * 3, r, g, b, h_alpha)

    # 7. Eyebrows
    brow_y = cy - ry * 0.17
    brow_half_w = rx * 0.25
    brow_h = ry * style.brow_thickness
    for side in (-1.0, 1.0):
        bx_c = cx + side * rx * style.eye_dx_ratio
        for y in range(max(0, int(brow_y - brow_h * 3)), min(h, int(brow_y + brow_h * 3))):
            row_off = y * w * 3
            for x in range(max(0, int(bx_c - brow_half_w - 3)), min(w, int(bx_c + brow_half_w + 4))):
                u = (x - bx_c) / brow_half_w
                if abs(u) <= 1.05:
                    # Arch curve (outer half lifts slightly)
                    arch_y = brow_y - ry * style.brow_arch * (1.0 - u * u) + side * u * ry * 0.015
                    v = (y - arch_y) / (brow_h * (1.0 - 0.35 * max(0.0, abs(u) - 0.3)))
                    d = math.hypot(u * 0.92, v)
                    if d < 1.0:
                        alpha = (1.0 - _smoothstep(0.45, 1.0, d)) * 0.86
                        hair_tex = 0.82 + 0.18 * math.sin(x * 0.9 + y * 0.4)
                        _blend_pixel(buf, row_off + x * 3, hr * hair_tex, hg * hair_tex, hb * hair_tex, alpha)

    # 8. Eyes (Almond Aperture, Sclera, Iris, Pupil, Catchlight, Dark Upper Lash Line)
    eye_y = cy - ry * 0.02
    eye_rx = rx * style.eye_rx_ratio
    eye_ry = ry * style.eye_ry_ratio
    iris_r = eye_ry * 0.88
    pupil_r = iris_r * 0.46

    for side in (-1.0, 1.0):
        ex_c = cx + side * rx * style.eye_dx_ratio
        for y in range(max(0, int(eye_y - eye_ry * 2.2)), min(h, int(eye_y + eye_ry * 2.2))):
            row_off = y * w * 3
            for x in range(max(0, int(ex_c - eye_rx - 4)), min(w, int(ex_c + eye_rx + 5))):
                u = (x - ex_c) / eye_rx
                if abs(u) > 1.08:
                    continue
                # Parabolic upper/lower eyelids
                lid_span = max(0.0, 1.0 - u * u)
                upper_y = eye_y - eye_ry * (0.95 * lid_span + 0.05)
                lower_y = eye_y + eye_ry * (0.78 * lid_span + 0.04)

                # Inside eye aperture
                if y >= upper_y - 1.5 and y <= lower_y + 1.5:
                    top_a = _smoothstep(upper_y - 1.2, upper_y + 1.2, float(y))
                    bot_a = 1.0 - _smoothstep(lower_y - 1.0, lower_y + 1.2, float(y))
                    ap_alpha = min(top_a, bot_a) * (1.0 - _smoothstep(0.92, 1.05, abs(u)))

                    if ap_alpha > 0.0:
                        # Base off-white sclera shaded near upper lid & corners
                        corner_shade = 1.0 - 0.16 * (u * u)
                        lid_shadow = 0.84 + 0.16 * _smoothstep(upper_y, upper_y + eye_ry * 0.55, float(y))
                        er = 240.0 * corner_shade * lid_shadow
                        eg = 236.0 * corner_shade * lid_shadow
                        eb = 232.0 * corner_shade * lid_shadow

                        # Iris + limbal ring + pupil
                        dist_iris = math.hypot(x - ex_c, y - (eye_y - eye_ry * 0.05))
                        if dist_iris <= iris_r + 1.2:
                            iris_a = 1.0 - _smoothstep(iris_r - 1.0, iris_r + 1.0, dist_iris)
                            limbal = 0.55 + 0.45 * (1.0 - _smoothstep(iris_r * 0.72, iris_r, dist_iris))
                            angle = math.atan2(y - eye_y, x - ex_c)
                            radial = 0.88 + 0.12 * math.cos(angle * 12.0)
                            ir_r = ir * limbal * radial
                            ir_g = ig * limbal * radial
                            ir_b = ib * limbal * radial
                            er = _lerp(er, ir_r, iris_a)
                            eg = _lerp(eg, ir_g, iris_a)
                            eb = _lerp(eb, ir_b, iris_a)

                            if dist_iris <= pupil_r + 0.9:
                                pup_a = 1.0 - _smoothstep(pupil_r - 0.8, pupil_r + 0.8, dist_iris)
                                er = _lerp(er, 18.0, pup_a)
                                eg = _lerp(eg, 18.0, pup_a)
                                eb = _lerp(eb, 20.0, pup_a)

                        # Specular catchlight
                        catch_d = math.hypot(x - (ex_c - iris_r * 0.34), y - (eye_y - iris_r * 0.30))
                        if catch_d < iris_r * 0.28:
                            ca = 1.0 - _smoothstep(iris_r * 0.10, iris_r * 0.28, catch_d)
                            er = _lerp(er, 255.0, ca * 0.95)
                            eg = _lerp(eg, 255.0, ca * 0.95)
                            eb = _lerp(eb, 255.0, ca * 0.95)

                        _blend_pixel(buf, row_off + x * 3, er, eg, eb, ap_alpha)

                # Dark upper eyelash & crease line
                lash_dist = abs(y - (upper_y - 0.6))
                if lash_dist < 2.2 and abs(u) < 1.02:
                    lash_a = (1.0 - _smoothstep(0.6, 2.2, lash_dist)) * (1.0 - _smoothstep(0.85, 1.02, abs(u))) * 0.88
                    _blend_pixel(buf, row_off + x * 3, 28.0, 22.0, 20.0, lash_a)

                # Subtle lower lash shadow
                low_lash_dist = abs(y - (lower_y + 0.8))
                if low_lash_dist < 1.6 and abs(u) < 0.92:
                    ll_a = (1.0 - _smoothstep(0.4, 1.6, low_lash_dist)) * 0.32
                    _blend_pixel(buf, row_off + x * 3, ssr * 0.5, ssg * 0.5, ssb * 0.5, ll_a)

    # 9. 3D Nose (Dorsal Bridge Highlight, Lateral Side Shadows, Tip Highlight, Nostrils)
    nose_top_y = cy - ry * 0.04
    nose_tip_y = cy + ry * style.nose_len_ratio
    nose_hw = rx * style.nose_width_ratio
    for y in range(max(0, int(nose_top_y - 4)), min(h, int(nose_tip_y + ry * 0.14))):
        t_y = (y - nose_top_y) / max(1.0, nose_tip_y - nose_top_y)
        glabella_fade = _smoothstep(-0.05, 0.28, t_y)
        cur_hw = nose_hw * (0.48 + 0.52 * _smoothstep(0.0, 1.0, max(0.0, min(1.0, t_y))))
        row_off = y * w * 3
        for x in range(max(0, int(cx - cur_hw * 1.9)), min(w, int(cx + cur_hw * 1.9 + 1))):
            nx_n = (x - cx) / max(1.0, cur_hw)
            # Bridge highlight
            if abs(nx_n) < 0.42 and -0.05 <= t_y <= 1.02:
                hi = (1.0 - _smoothstep(0.0, 0.42, abs(nx_n))) * (1.0 - _smoothstep(0.85, 1.08, t_y)) * glabella_fade
                _blend_pixel(buf, row_off + x * 3, min(255, sr + 32), min(255, sg + 28), min(255, sb + 25), hi * 0.35)
            # Side-plane nose shadows (right side stronger due to left key light)
            if 0.35 < abs(nx_n) < 1.35 and 0.0 <= t_y <= 1.05:
                side_w = 0.34 if nx_n > 0 else 0.20
                sh_a = (1.0 - _smoothstep(0.55, 1.35, abs(nx_n))) * _smoothstep(0.35, 0.72, abs(nx_n)) * (1.0 - _smoothstep(0.85, 1.08, t_y)) * glabella_fade
                _blend_pixel(buf, row_off + x * 3, ssr * 0.78, ssg * 0.78, ssb * 0.78, sh_a * side_w)

    # Nasal tip highlight + underside shadow
    tip_r = nose_hw * 0.58
    for y in range(max(0, int(nose_tip_y - tip_r)), min(h, int(nose_tip_y + tip_r * 1.4))):
        row_off = y * w * 3
        for x in range(max(0, int(cx - nose_hw * 1.3)), min(w, int(cx + nose_hw * 1.3 + 1))):
            dt = math.hypot((x - (cx - tip_r * 0.18)) / tip_r, (y - (nose_tip_y - tip_r * 0.25)) / (tip_r * 0.8))
            if dt < 1.0:
                _blend_pixel(buf, row_off + x * 3, min(255, sr + 36), min(255, sg + 32), min(255, sb + 28), (1.0 - dt) * 0.36)
            du = math.hypot((x - cx) / (nose_hw * 1.05), (y - (nose_tip_y + tip_r * 0.45)) / (tip_r * 0.55))
            if du < 1.0:
                _blend_pixel(buf, row_off + x * 3, ssr * 0.72, ssg * 0.72, ssb * 0.72, (1.0 - du) * 0.42)

    # Nostrils
    nos_y = nose_tip_y + tip_r * 0.28
    nos_rx = nose_hw * 0.24
    nos_ry = tip_r * 0.22
    for side in (-1.0, 1.0):
        nx_c = cx + side * nose_hw * 0.46
        for y in range(max(0, int(nos_y - nos_ry - 2)), min(h, int(nos_y + nos_ry + 3))):
            row_off = y * w * 3
            for x in range(max(0, int(nx_c - nos_rx - 2)), min(w, int(nx_c + nos_rx + 3))):
                dn = math.hypot((x - nx_c) / nos_rx, (y - nos_y) / nos_ry)
                if dn < 1.0:
                    na = (1.0 - _smoothstep(0.35, 1.0, dn)) * 0.78
                    _blend_pixel(buf, row_off + x * 3, 42.0, 26.0, 22.0, na)

    # 10. Mouth (M-shaped Upper Lip, Crisp Lip-Parting Line, Brighter Lower Lip, Chin Crease)
    mouth_y = cy + ry * 0.48
    mouth_hw = rx * style.mouth_width_ratio
    upper_h = ry * 0.055
    lower_h = ry * 0.072

    for y in range(max(0, int(mouth_y - upper_h * 2.5)), min(h, int(mouth_y + lower_h * 3.0))):
        row_off = y * w * 3
        for x in range(max(0, int(cx - mouth_hw - 4)), min(w, int(cx + mouth_hw + 5))):
            u = (x - cx) / mouth_hw
            if abs(u) > 1.05:
                continue
            smile_offset = -ry * style.smile_curve * (u * u)
            part_y = mouth_y + smile_offset
            # Cupid's bow on upper lip
            cupid = 0.25 * math.exp(-((abs(u) - 0.24) ** 2) / 0.03) - 0.14 * math.exp(-(u * u) / 0.015)
            top_lip_y = part_y - upper_h * (max(0.1, 1.0 - u * u) + cupid)
            bot_lip_y = part_y + lower_h * max(0.1, 1.0 - 0.85 * u * u)
            edge_fade = 1.0 - _smoothstep(0.84, 1.05, abs(u))

            # Upper lip
            if top_lip_y - 1.0 <= y <= part_y + 0.5:
                ua = _smoothstep(top_lip_y - 1.0, top_lip_y + 1.5, float(y)) * (1.0 - _smoothstep(part_y - 0.5, part_y + 1.0, float(y))) * edge_fade
                _blend_pixel(buf, row_off + x * 3, lur, lug, lub, ua * 0.88)

            # Lower lip with central highlight
            if part_y - 0.5 <= y <= bot_lip_y + 1.0:
                la = _smoothstep(part_y - 0.5, part_y + 1.0, float(y)) * (1.0 - _smoothstep(bot_lip_y - 1.5, bot_lip_y + 1.2, float(y))) * edge_fade
                hi = 1.0 + 0.16 * max(0.0, 1.0 - (u * 2.0) ** 2)
                _blend_pixel(buf, row_off + x * 3, min(255, llr * hi), min(255, llg * hi), min(255, llb * hi), la * 0.88)

            # Lip-parting line
            p_dist = abs(y - part_y)
            if p_dist < 1.8:
                pa = (1.0 - _smoothstep(0.4, 1.8, p_dist)) * edge_fade * 0.82
                _blend_pixel(buf, row_off + x * 3, 54.0, 30.0, 28.0, pa)

            # Chin / mentolabial shadow below lower lip
            c_dist = abs(y - (bot_lip_y + lower_h * 0.65))
            if c_dist < lower_h * 0.7 and abs(u) < 0.75:
                ca = (1.0 - _smoothstep(0.0, lower_h * 0.7, c_dist)) * (1.0 - _smoothstep(0.35, 0.75, abs(u))) * 0.25
                _blend_pixel(buf, row_off + x * 3, ssr * 0.85, ssg * 0.85, ssb * 0.85, ca)


def render_no_face(w: int, h: int) -> bytearray:
    buf = bytearray(w * h * 3)
    for y in range(h):
        ty = y / max(1, h - 1)
        row_off = y * w * 3
        for x in range(w):
            tx = x / max(1, w - 1)
            diag = 0.55 * tx + 0.45 * ty
            sun = 14.0 * math.exp(-((tx * 0.7 + ty * 0.5 - 0.55) ** 2) / 0.05)
            grain = _hash_noise(x, y) * 4.0
            r = 56.0 - 20.0 * diag + sun + grain
            g = 92.0 - 30.0 * diag + sun + grain
            b = 78.0 - 24.0 * diag + sun + grain

            # Subtle asymmetric ruled chalk grid lines (zero face-like symmetry)
            if (y % 64 == 0 and 40 <= x <= w - 40) or (x % 96 == 0 and 30 <= y <= h - 30):
                r += 16.0
                g += 18.0
                b += 16.0

            # Outer wooden board border
            if x < 18 or x >= w - 18 or y < 18 or y >= h - 18:
                r = 118.0 + grain
                g = 82.0 + grain
                b = 54.0 + grain

            i = row_off + x * 3
            buf[i] = _clamp_u8(r)
            buf[i + 1] = _clamp_u8(g)
            buf[i + 2] = _clamp_u8(b)
    return buf


def rgb_to_i420_planes(rgb: bytearray, w: int, h: int) -> tuple[bytearray, bytes, bytes]:
    half_w = w >> 1
    half_h = h >> 1
    y_plane = bytearray(w * h)
    u_acc = [0] * (half_w * half_h)
    v_acc = [0] * (half_w * half_h)

    for py in range(h):
        row_off = py * w
        c_row = (py >> 1) * half_w
        rgb_row = row_off * 3
        for px in range(w):
            i = rgb_row + px * 3
            r = rgb[i]
            g = rgb[i + 1]
            b = rgb[i + 2]
            y_val = ((66 * r + 129 * g + 25 * b + 128) >> 8) + 16
            u_val = ((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128
            v_val = ((112 * r - 94 * g - 18 * b + 128) >> 8) + 128

            y_plane[row_off + px] = 16 if y_val < 16 else (235 if y_val > 235 else y_val)
            ci = c_row + (px >> 1)
            u_acc[ci] += 16 if u_val < 16 else (240 if u_val > 240 else u_val)
            v_acc[ci] += 16 if v_val < 16 else (240 if v_val > 240 else v_val)

    u_plane = bytearray(half_w * half_h)
    v_plane = bytearray(half_w * half_h)
    for ci in range(len(u_acc)):
        u_plane[ci] = (u_acc[ci] + 2) >> 2
        v_plane[ci] = (v_acc[ci] + 2) >> 2

    return y_plane, bytes(u_plane), bytes(v_plane)


def write_y4m(path: Path, rgb: bytearray, w: int, h: int, frames: int) -> None:
    base_y, u_bytes, v_bytes = rgb_to_i420_planes(rgb, w, h)
    n_y = w * h
    with path.open("wb") as f:
        f.write(Y4M_HEADER)
        for frame_idx in range(frames):
            f.write(b"FRAME\n")
            if frame_idx == 0:
                f.write(base_y)
            else:
                # Subtle deterministic sensor grain (+/- 1 luma) per frame
                jittered = bytearray(base_y)
                step = 17 + frame_idx * 13
                for idx in range(frame_idx % 7, n_y, step):
                    val = jittered[idx] + (1 if ((idx + frame_idx) & 1) == 0 else -1)
                    if 16 <= val <= 235:
                        jittered[idx] = val
                f.write(jittered)
            f.write(u_bytes)
            f.write(v_bytes)


def encode_png_rgb(rgb: bytearray, w: int, h: int) -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    stride = w * 3
    raw = bytearray((stride + 1) * h)
    for y in range(h):
        dst = y * (stride + 1)
        raw[dst] = 0
        raw[dst + 1 : dst + 1 + stride] = rgb[y * stride : (y + 1) * stride]

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 6))
        + chunk(b"IEND", b"")
    )


def main() -> None:
    out_dir = Path(__file__).resolve().parent

    # 1. Face A
    face_a_rgb = bytearray(WIDTH * HEIGHT * 3)
    render_background(face_a_rgb, WIDTH, HEIGHT, FACE_A_STYLE.bg_top, FACE_A_STYLE.bg_bottom)
    render_portrait(face_a_rgb, WIDTH, HEIGHT, 320.0, 232.0, 94.0, 132.0, FACE_A_STYLE)
    write_y4m(out_dir / "face-a.y4m", face_a_rgb, WIDTH, HEIGHT, NUM_FRAMES)
    (out_dir / "face-a.png").write_bytes(encode_png_rgb(face_a_rgb, WIDTH, HEIGHT))

    # 2. Face B
    face_b_rgb = bytearray(WIDTH * HEIGHT * 3)
    render_background(face_b_rgb, WIDTH, HEIGHT, FACE_B_STYLE.bg_top, FACE_B_STYLE.bg_bottom)
    render_portrait(face_b_rgb, WIDTH, HEIGHT, 320.0, 236.0, 104.0, 128.0, FACE_B_STYLE)
    write_y4m(out_dir / "face-b.y4m", face_b_rgb, WIDTH, HEIGHT, NUM_FRAMES)
    (out_dir / "face-b.png").write_bytes(encode_png_rgb(face_b_rgb, WIDTH, HEIGHT))

    # 3. Multi-face (Face A at x=170, Face B at x=470 -> non-overlapping)
    multi_rgb = bytearray(WIDTH * HEIGHT * 3)
    render_background(multi_rgb, WIDTH, HEIGHT, (198, 200, 194), (156, 160, 152))
    render_portrait(multi_rgb, WIDTH, HEIGHT, 170.0, 240.0, 74.0, 104.0, FACE_A_STYLE)
    render_portrait(multi_rgb, WIDTH, HEIGHT, 470.0, 240.0, 82.0, 100.0, FACE_B_STYLE)
    write_y4m(out_dir / "multi-face.y4m", multi_rgb, WIDTH, HEIGHT, NUM_FRAMES)

    # 4. No-face
    no_face_rgb = render_no_face(WIDTH, HEIGHT)
    write_y4m(out_dir / "no-face.y4m", no_face_rgb, WIDTH, HEIGHT, NUM_FRAMES)

    print("Generated all 6 fixture files in", out_dir)


if __name__ == "__main__":
    main()
