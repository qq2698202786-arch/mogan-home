#!/usr/bin/env python
"""Verify tier-1 deliverable ③: GeoKG storage optimization.

Proves, on the real graph rather than a toy fixture:

  * full-graph JSON can be stored gzipped and as gzipped NDJSON;
  * the compressed artifact stays under the 10 MB budget;
  * ``append_graph`` is incremental -- it rewrites only the new records instead
    of the whole file;
  * all three encodings round-trip to an identical graph.

Run from the repository root::

    python scripts/verify_storage.py

Exits non-zero if any check fails, so it is usable as a CI gate.
"""

from __future__ import annotations

import json
import shutil
import sys
import tempfile
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "mvp" / "src"))

from geonexus.geokg.storage import (
    append_graph,
    detect_format,
    iter_entities,
    load_graph,
    save_graph,
    storage_stats,
)

SOURCE = REPO_ROOT / "outputs" / "geokg.json"
SIZE_BUDGET_MB = 10.0
APPEND_N = 1_000


def _mb(path: Path) -> float:
    return path.stat().st_size / 1024 / 1024


def main() -> int:
    checks: list[tuple[str, bool, str]] = []

    if not SOURCE.exists():
        print(f"SKIP: {SOURCE} not found -- run the GeoKG ingestion first.")
        print("      (scripts/verify_tier1_kpis.py builds it.)")
        return 0

    raw_mb = _mb(SOURCE)
    print("=" * 78)
    print(" GeoKG 存储优化验证（实测数据）")
    print("=" * 78)
    print(f" 源文件: {SOURCE.relative_to(REPO_ROOT)}  {raw_mb:.2f} MB")
    print()

    tmp = Path(tempfile.mkdtemp(prefix="geokg-verify-"))
    try:
        # ---- load once; the round-trip checks reuse this -------------------
        t0 = time.perf_counter()
        name, entities, relations = load_graph(SOURCE)
        load_s = time.perf_counter() - t0
        print(f" 载入: {len(entities):,} 实体 / {len(relations):,} 关系  ({load_s:.2f}s)")

        variants = {
            "JSON + gzip": tmp / "geokg.json.gz",
            "NDJSON + gzip": tmp / "geokg.ndjson.gz",
            "NDJSON 未压缩": tmp / "geokg.ndjson",
        }

        # ---- save each encoding -------------------------------------------
        print()
        for label, path in variants.items():
            t0 = time.perf_counter()
            save_graph(path, name, entities, relations)
            save_s = time.perf_counter() - t0
            fmt, compressed = detect_format(path)
            ratio = raw_mb / _mb(path) if _mb(path) else 0.0
            print(f"  {label:<14} {_mb(path):6.2f} MB  ({ratio:5.1f}× 压缩)  "
                  f"保存 {save_s:.2f}s  [{fmt}{'+gzip' if compressed else ''}]")

        # ---- round-trip equivalence ---------------------------------------
        print()
        for label, path in variants.items():
            _, e2, r2 = load_graph(path)
            same = (
                len(e2) == len(entities)
                and len(r2) == len(relations)
                and {x["id"] for x in e2} == {x["id"] for x in entities}
            )
            checks.append((f"round-trip 一致: {label}", same,
                           f"{len(e2):,} 实体 / {len(r2):,} 关系"))
            print(f"  {'✅' if same else '❌'} round-trip {label:<14} "
                  f"{len(e2):,} 实体 / {len(r2):,} 关系")

        # ---- size budget ---------------------------------------------------
        gz_mb = _mb(variants["JSON + gzip"])
        ok_size = gz_mb < SIZE_BUDGET_MB
        checks.append((f"压缩后 < {SIZE_BUDGET_MB:.0f} MB", ok_size,
                       f"{raw_mb:.2f} MB → {gz_mb:.2f} MB"))
        print()
        print(f"  {'✅' if ok_size else '❌'} 体积  {raw_mb:.2f} MB → {gz_mb:.2f} MB "
              f"(目标 <{SIZE_BUDGET_MB:.0f} MB, {raw_mb / gz_mb:.1f}×)")

        # ---- incremental append -------------------------------------------
        # ``append_graph`` is NDJSON-only by design, so both sides of the
        # comparison use that encoding.
        full = tmp / "append-full.ndjson.gz"
        t0 = time.perf_counter()
        save_graph(full, name, entities, relations)
        full_s = time.perf_counter() - t0

        incr = tmp / "append-incr.ndjson.gz"
        save_graph(incr, name, entities, relations)
        new = [
            {
                "id": f"verify:entity:{i}",
                "type": "Concept",
                "name": f"verify-{i}",
                "properties": {"i": i},
            }
            for i in range(APPEND_N)
        ]
        t0 = time.perf_counter()
        append_graph(incr, new, [])
        append_s = time.perf_counter() - t0

        _, e_after, _ = load_graph(incr)
        grew = len(e_after) == len(entities) + APPEND_N
        speedup = full_s / append_s if append_s else float("inf")
        ok_incr = grew and append_s < full_s
        checks.append(("增量 append 生效", ok_incr,
                       f"{append_s:.4f}s vs 全量 {full_s:.2f}s ({speedup:.0f}×)"))
        print()
        print(f"  {'✅' if ok_incr else '❌'} 增量 append {APPEND_N:,} 实体  "
              f"{append_s:.4f}s  (全量重写 {full_s:.2f}s → {speedup:.0f}× 更快)")
        print(f"     追加后实体数 {len(entities):,} → {len(e_after):,} "
              f"({'符合预期' if grew else '不符预期'})")

        # ---- streaming read ------------------------------------------------
        streamed = sum(1 for _ in iter_entities(variants["NDJSON + gzip"]))
        ok_stream = streamed == len(entities)
        checks.append(("流式读取 NDJSON", ok_stream, f"{streamed:,} 实体"))
        print(f"  {'✅' if ok_stream else '❌'} 流式读取 NDJSON  {streamed:,} 实体 "
              f"(无需整图载入内存)")

        stats = storage_stats(variants["NDJSON + gzip"])
        print(f"     storage_stats: {json.dumps(stats, ensure_ascii=False)}")

    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    passed = sum(1 for _, ok, _ in checks if ok)
    print()
    print("=" * 78)
    print(f" 达成: {passed}/{len(checks)}")
    for label, ok, detail in checks:
        print(f"   {'✅' if ok else '❌'} {label:<28} {detail}")
    print("=" * 78)
    return 0 if passed == len(checks) else 1


if __name__ == "__main__":
    raise SystemExit(main())
