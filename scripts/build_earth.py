#!/usr/bin/env python3
"""生成聊天室地图使用的陆地点阵（app/web/assets/js/earth-data.js）。

为什么预先生成而不是运行时拉瓦片：
  · 门户可能部署在内网或访问境外瓦片很慢的网络里，地图不应依赖第三方服务；
  · 点阵风格的地图本身就是设计的一部分，比瓦片更统一、更轻（约 11 KB）。

数据源：Natural Earth 1:110m land（公有领域）。用法：

    curl -o /tmp/land.geojson \\
      https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_land.geojson
    python scripts/build_earth.py /tmp/land.geojson

输出为 1° 分辨率的位图：180 行（纬度 90→-90）× 360 列（经度 -180→180），
行优先、每格 1 bit，base64 编码。
"""

from __future__ import annotations

import base64
import json
import sys
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "app" / "web" / "assets" / "js" / "earth-data.js"
ROWS, COLS = 180, 360


def _rings(geometry: dict) -> list[list[list[float]]]:
    """只取外环：110m 陆地数据里的内环（湖）在 1° 网格下可以忽略。"""
    if geometry["type"] == "Polygon":
        return [geometry["coordinates"][0]]
    if geometry["type"] == "MultiPolygon":
        return [poly[0] for poly in geometry["coordinates"]]
    return []


def _inside(x: float, y: float, ring: list[list[float]]) -> bool:
    hit = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi:
            hit = not hit
        j = i
    return hit


def main(src: str) -> None:
    data = json.loads(Path(src).read_text(encoding="utf-8"))
    rings = []
    for feature in data["features"]:
        for ring in _rings(feature["geometry"]):
            xs = [p[0] for p in ring]
            ys = [p[1] for p in ring]
            rings.append((min(xs), max(xs), min(ys), max(ys), ring))

    bits = bytearray((ROWS * COLS + 7) // 8)
    land = 0
    for r in range(ROWS):
        lat = 89.5 - r
        for c in range(COLS):
            lon = -179.5 + c
            for x0, x1, y0, y1, ring in rings:
                if x0 <= lon <= x1 and y0 <= lat <= y1 and _inside(lon, lat, ring):
                    idx = r * COLS + c
                    bits[idx >> 3] |= 1 << (idx & 7)
                    land += 1
                    break

    encoded = base64.b64encode(bytes(bits)).decode("ascii")
    OUT.write_text(
        "// 由 scripts/build_earth.py 生成，请勿手改。\n"
        "// 数据：Natural Earth 1:110m land（公有领域）。\n"
        f"// {ROWS}×{COLS} 位图（1°），行优先，纬度 90→-90、经度 -180→180，每格 1 bit。\n"
        f'export const EARTH = {{ rows: {ROWS}, cols: {COLS}, bits: "{encoded}" }};\n',
        encoding="utf-8",
    )
    print(f"写入 {OUT}（陆地格 {land} / {ROWS * COLS}）")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("用法：python scripts/build_earth.py <ne_110m_land.geojson>")
    main(sys.argv[1])
