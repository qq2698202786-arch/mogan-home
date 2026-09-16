#!/usr/bin/env python
"""GeoNexus 第一档 KPI 交付验证脚本。

运行：
    PYTHONPATH="mvp/src" python scripts/verify_tier1_kpis.py

输出 2026 年度考核指标的实测值与达成情况。
"""
from __future__ import annotations

import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "mvp" / "src"))

from geonexus.gaag import contract_coverage
from geonexus.geokg import KnowledgeGraph
from geonexus.geokg.ingest import run_full_ingestion
from geonexus.security import legal_coverage_report, to_policy_rules


def line(label: str, target: str, actual: str, ok: bool) -> str:
    mark = "✅" if ok else "❌"
    return f"  {mark} {label:<30} 目标 {target:<12} 实测 {actual}"


def main() -> int:
    print("=" * 78)
    print(" GeoNexus 2026 年度考核指标 — 第一档交付验证")
    print("=" * 78)
    print()

    results: list[tuple[str, bool]] = []

    # ── ① GeoAsset Contract 数据类型覆盖 ──
    print("【① GeoAsset Contract 数据类型覆盖】")
    cov = contract_coverage()
    ok1 = cov["met"]
    print(line("合约数据类型", "≥6 类", f"{cov['total_types']} 类", ok1))
    print(f"     类型: {', '.join(cov['types'])}")
    results.append(("GeoAsset Contract ≥6 类", ok1))
    print()

    # ── ② GeoKG 知识图谱实体 ──
    print("【② GeoKG 知识图谱实体数】")
    t0 = time.time()
    kg = KnowledgeGraph("geonexus")
    report = run_full_ingestion(kg)
    elapsed = time.time() - t0
    stats = kg.stats()
    n = report.total_entities

    print(f"     实体总数: {n}")
    print(f"     关系总数: {kg.relation_count()}")
    print(f"     灌数耗时: {elapsed:.3f}s")
    print()
    print("     实体构成:")
    for t, c in sorted(stats["by_type"].items(), key=lambda x: -x[1]):
        print(f"       {t:22s} {c:>7d}")
    print()
    print("     分来源:")
    for src, cnt in sorted(report.by_source.items(), key=lambda x: -x[1]):
        print(f"       {src:30s} {cnt:>7d}")
    print()

    # 保存图谱
    out = ROOT / "outputs" / "geokg.json"
    kg.save(str(out))
    size_mb = out.stat().st_size / 1024 / 1024
    print(f"     已保存: {out.relative_to(ROOT)} ({size_mb:.2f} MB)")
    print()

    target_2026 = 20000
    ok2 = n >= target_2026
    print(line("2026 年度目标（含派生任务空间）", f"≥{target_2026}", f"{n}", ok2))
    print()

    # ── A+B 纯参考数据基线 ──
    kg_ref = KnowledgeGraph("reference-baseline")
    r_ref = run_full_ingestion(kg_ref, include_monitoring=False)
    n_ref = r_ref.total_entities
    print("     A+B 纯参考数据基线（不含派生任务空间）:")
    print(f"       实体 {n_ref} / 关系 {kg_ref.relation_count()}")
    for t, c in sorted(kg_ref.stats()["by_type"].items(), key=lambda x: -x[1]):
        print(f"         {t:22s} {c:>7d}")
    print()

    # 保守配置（仅国家级监测）
    kg2 = KnowledgeGraph("conservative")
    r2 = run_full_ingestion(kg2, monitor_levels=["country"])
    print(f"     保守配置（国家级监测）: {r2.total_entities} 实体")
    print()

    results.append(("GeoKG ≥2 万实体", ok2))

    # ── ③ 空间法律规则本体库 ──
    print("【③ 空间法律规则本体库】")
    legal = legal_coverage_report()
    ok3 = legal["met"]
    print(line("管辖区覆盖", "≥10 国", f"{legal['jurisdictions']} 国", ok3))
    print(f"     复核状态: {legal['review_status']}")
    rules = to_policy_rules()
    print(f"     导出 OPA 风格规则: {len(rules)} 条")
    print()
    print("     跨境传输分级:")
    for level, codes in legal["by_cross_border"].items():
        if codes:
            print(f"       {level:14s}: {', '.join(codes)}")
    results.append(("法规库 ≥10 国", ok3))
    print()

    # ── 卫星目录（附带指标） ──
    print("【附：卫星元数据索引】")
    sat_count = stats["by_type"].get("Satellite", 0)
    ok4 = sat_count >= 100
    print(line("卫星数（2026 目标）", "≥100 颗", f"{sat_count} 颗", ok4))
    ok4b = sat_count >= 400
    print(line("卫星数（终期目标）", "≥400 颗", f"{sat_count} 颗", ok4b))
    print(f"     波段实体: {stats['by_type'].get('Band', 0)}")
    results.append(("卫星 ≥100 颗", ok4))
    print()

    # ── 汇总 ──
    print("=" * 78)
    passed = sum(1 for _, ok in results if ok)
    print(f" 达成: {passed}/{len(results)}")
    for label, ok in results:
        print(f"   {'✅' if ok else '❌'} {label}")
    print("=" * 78)

    if not ok2:
        print()
        print(" GeoKG 达 2 万实体的路径：")
        print("   1. 接入 OSM Overpass 批量抓取（每区域×每要素类型 → 数百实体）")
        print("      ingest_from_osm(kg, [(label, bbox), ...], ['water','landuse','building','road'])")
        print("   2. 接入 Sentinel Hub STAC 批量注册（每景 → 1 合约实体）")
        print("      register_sentinel2_contracts(registry, bbox) + ingest_gaag_contracts(kg, registry)")
        print("   3. 图谱支持增量累积：load → ingest → save，多次运行叠加")
        print()
        print(" 注：本机网络当前无法稳定访问 Overpass API（504/超时），")
        print("     故本次仅验证离线参考数据集基线。")

    return 0 if all(ok for _, ok in results) else 1


if __name__ == "__main__":
    sys.exit(main())