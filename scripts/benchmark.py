#!/usr/bin/env python
"""GeoNexus 性能基准 — 实测考核性能指标。

运行：
    PYTHONPATH="mvp/src" python scripts/benchmark.py

输出四项考核性能指标的实测值：
  1. 遥感影像智能推荐响应  ≤3 秒
  2. 自修复成功率          ≥92%
  3. SDG 指标计算延迟      ≤30 秒
  4. GeoKG 查询延迟        （参考，无考核目标）
"""
from __future__ import annotations

import statistics
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "mvp" / "src"))

import logging

# 抑制 LLMRepair 的重复告警（基准输出需干净）
logging.getLogger("geonexus.agent.llm_repair").setLevel(logging.ERROR)

import numpy as np
import rasterio
from rasterio.transform import from_bounds


# --------------------------------------------------------------------------- #
# 工具
# --------------------------------------------------------------------------- #
def pct(values: list[float], p: float) -> float:
    """百分位数。"""
    if not values:
        return 0.0
    s = sorted(values)
    k = (len(s) - 1) * p / 100
    lo, hi = int(k), min(int(k) + 1, len(s) - 1)
    return s[lo] + (s[hi] - s[lo]) * (k - lo)


def make_raster(path: str, value: float, width: int = 200, height: int = 150) -> str:
    data = np.full((height, width), value, dtype=np.float32)
    with rasterio.open(
        path, "w", driver="GTiff", dtype=rasterio.float32, count=1,
        width=width, height=height, crs="EPSG:4326",
        transform=from_bounds(-10, -5, 10, 5, width, height),
    ) as dst:
        dst.write(data, 1)
    return path


def header(title: str) -> None:
    print()
    print("=" * 74)
    print(f" {title}")
    print("=" * 74)


def report(label: str, target: str, measured: str, ok: bool | None) -> None:
    mark = "—" if ok is None else ("✅" if ok else "❌")
    print(f"  {mark} {label:<28} 目标 {target:<10} 实测 {measured}")


# --------------------------------------------------------------------------- #
# 基准 1：遥感影像智能推荐响应
# --------------------------------------------------------------------------- #
def bench_recommendation(iterations: int = 30) -> dict:
    """自然语言 → 数据源组合推荐 的端到端延迟。

    链路：DataAgent.bind() = GAAG 语义检索 + 合约门控双验证。
    """
    from geonexus.agent.data_agent import DataAgent
    from geonexus.gaag import ContractGate, GAAGRegistry, embed_text

    registry = GAAGRegistry()
    # 注册一批候选数据产品
    queries = [
        ("mekong flood water extent", "Sentinel-2 MSI L2A Mekong Delta flood"),
        ("punjab crop ndvi health", "Sentinel-2 MSI L2A Punjab crop NDVI"),
        ("nairobi urban heat island", "Landsat 8/9 TIRS Nairobi urban heat"),
        ("amazon forest cover change", "Sentinel-2 MSI L2A Amazon forest"),
        ("sahara desert dust storm", "MODIS aerosol Sahara dust"),
        ("arctic sea ice extent", "Sentinel-1 SAR Arctic sea ice"),
    ]
    with tempfile.TemporaryDirectory() as tmp:
        for i, (key, desc) in enumerate(queries):
            path = make_raster(str(Path(tmp) / f"asset_{i}.tif"), 0.5)
            c = registry.register_asset(path, description=desc)
            c.semantic_embedding = embed_text(desc)
            c.provenance = f"local:asset_{i}.tif"

    agent = DataAgent(registry, gate=ContractGate(semantic_threshold=0.05), node_id="bench")

    latencies: list[float] = []
    for i in range(iterations):
        q, _ = queries[i % len(queries)]
        t0 = time.perf_counter()
        agent.bind(q, bbox=[-10, -5, 10, 5], crs="EPSG:4326")
        latencies.append((time.perf_counter() - t0) * 1000)

    return {
        "iterations": iterations,
        "mean_ms": statistics.mean(latencies),
        "p50_ms": pct(latencies, 50),
        "p95_ms": pct(latencies, 95),
        "max_ms": max(latencies),
    }


# --------------------------------------------------------------------------- #
# 基准 2：自修复成功率
# --------------------------------------------------------------------------- #
#: 故障用例：(名称, 有缺陷代码, 该缺陷是否可被确定性规则修复)
FAULT_CASES: list[tuple[str, str, bool]] = [
    # ── 确定性可修复（缺 import）──
    ("missing_numpy_import",
     "data = np.array([1.0, 2.0])\nresult = {'mean': float(data.mean())}", True),
    ("missing_rasterio_import",
     "with rasterio.open(inputs['raster']) as s:\n    result = {'w': s.width}", True),
    ("missing_numpy_and_use",
     "arr = np.zeros((3, 3))\nresult = {'sum': float(arr.sum())}", True),
    # ── 需要语义理解（确定性规则不可修复）──
    ("wrong_variable_name",
     "import numpy as np\nvals = np.array([1, 2, 3])\nresult = {'mean': float(value.mean())}", False),
    ("type_error_string_concat",
     "result = {'total': '1' + 2}", False),
    ("division_by_zero",
     "import numpy as np\nx = 0\nresult = {'v': 1 / x}", False),
    ("index_out_of_range",
     "import numpy as np\na = np.array([1])\nresult = {'v': float(a[5])}", False),
    ("key_error_missing_input",
     "result = {'v': inputs['nonexistent_key']}", False),
    ("attribute_error",
     "result = {'v': 'text'.nonexistent_method()}", False),
    ("syntax_error_unclosed",
     "result = {'v': (1 + 2}", False),
]


def bench_self_repair() -> dict:
    """Code Agent 自修复成功率。

    对每个故障用例跑一次 CodeAgent（max_retries=3），统计最终成功数。
    输入使用**真实存在的栅格文件**，确保失败纯粹来自代码缺陷而非数据问题。
    LLM 修复在未配置 API key 时回退到确定性规则，因此这里测的是**无 LLM 基线**。
    """
    from geonexus.agent.code_agent import CodeAgent

    agent = CodeAgent(max_retries=3)
    llm_available = agent.llm_available

    with tempfile.TemporaryDirectory() as tmp:
        raster = make_raster(str(Path(tmp) / "input.tif"), 0.5, width=32, height=32)
        inputs = {"raster": raster}

        results = []
        for name, code, deterministic_fixable in FAULT_CASES:
            a = CodeAgent(max_retries=3, codegen=lambda k, i, c=code: c)
            r = a.run("fault", inputs)
            results.append({
                "name": name,
                "succeeded": r.succeeded,
                "attempts": r.attempts,
                "llm_used": r.llm_repair_used,
                "deterministic_fixable": deterministic_fixable,
            })

    total = len(results)
    succeeded = sum(1 for r in results if r["succeeded"])
    fixable = [r for r in results if r["deterministic_fixable"]]
    fixable_ok = sum(1 for r in fixable if r["succeeded"])

    return {
        "llm_available": llm_available,
        "total": total,
        "succeeded": succeeded,
        "rate": succeeded / total if total else 0.0,
        "fixable_total": len(fixable),
        "fixable_succeeded": fixable_ok,
        "fixable_rate": fixable_ok / len(fixable) if fixable else 0.0,
        "details": results,
    }


# --------------------------------------------------------------------------- #
# 基准 3：SDG 指标计算延迟
# --------------------------------------------------------------------------- #
def bench_sdg_indicator(iterations: int = 5) -> dict:
    """SDG 6.6.1「水体生态系统范围变化」端到端计算延迟。

    链路：NDWI 水体提取（两期）→ 变化检测 → 范围变化百分比。
    使用执行面的真实 rasterio handler。
    """
    from geonexus.geonode.skill import SkillContext
    from geonexus_execution_plane.extended_handlers import ndwi_handler
    from geonexus_execution_plane.handlers import ndvi_change_handler

    latencies: list[float] = []
    last_result: dict = {}

    with tempfile.TemporaryDirectory() as tmp:
        tmp_p = Path(tmp)
        # 两期影像：水体制 Green/NIR 波段
        assets = {}
        for period, green_val, nir_val in [("2020", 0.55, 0.15), ("2025", 0.50, 0.22)]:
            assets[period] = {
                "green": make_raster(str(tmp_p / f"green_{period}.tif"), green_val),
                "nir": make_raster(str(tmp_p / f"nir_{period}.tif"), nir_val),
            }

        ctx = SkillContext(workdir=str(tmp_p), node_name="bench")

        for _ in range(iterations):
            t0 = time.perf_counter()

            # Step 1: 两期 NDWI
            r2020 = ndwi_handler({**assets["2020"],
                                  "output": str(tmp_p / "ndwi_2020.tif")}, ctx)
            r2025 = ndwi_handler({**assets["2025"],
                                  "output": str(tmp_p / "ndwi_2025.tif")}, ctx)

            # Step 2: 变化检测
            change = ndvi_change_handler({
                "ndvi_a": r2020["ndwi_raster"],
                "ndvi_b": r2025["ndwi_raster"],
                "output": str(tmp_p / "water_change.tif"),
            }, ctx)

            # Step 3: 指标值 = 水体范围变化百分比
            stats = change["stats"]
            extent_change_pct = stats["gain_area_pct"] - stats["loss_area_pct"]
            last_result = {
                "ndwi_2020_mean": r2020["stats"]["mean"],
                "ndwi_2025_mean": r2025["stats"]["mean"],
                "extent_change_pct": extent_change_pct,
                "pixels": stats["pixels"],
            }

            latencies.append((time.perf_counter() - t0) * 1000)

    return {
        "iterations": iterations,
        "mean_ms": statistics.mean(latencies),
        "p95_ms": pct(latencies, 95),
        "max_ms": max(latencies),
        "indicator_value": last_result,
    }


# --------------------------------------------------------------------------- #
# 基准 4：GeoKG 查询延迟（参考指标）
# --------------------------------------------------------------------------- #
def bench_geokg() -> dict:
    """GeoKG 加载 / 查询延迟。"""
    from geonexus.geokg import KnowledgeGraph
    from geonexus.geokg.ingest import run_full_ingestion

    t0 = time.perf_counter()
    kg = KnowledgeGraph("bench")
    run_full_ingestion(kg, monitor_levels=["country"])
    build_ms = (time.perf_counter() - t0) * 1000

    with tempfile.TemporaryDirectory() as tmp:
        p = str(Path(tmp) / "kg.ndjson.gz")
        t0 = time.perf_counter()
        info = kg.save(p)
        save_ms = (time.perf_counter() - t0) * 1000

        t0 = time.perf_counter()
        kg2 = KnowledgeGraph.load(p)
        load_ms = (time.perf_counter() - t0) * 1000

    # 查询延迟
    q_times = []
    for _ in range(50):
        t0 = time.perf_counter()
        kg2.search_by_type("Country")
        q_times.append((time.perf_counter() - t0) * 1000)

    n_times = []
    for _ in range(50):
        t0 = time.perf_counter()
        kg2.neighbors("country.KEN", "LOCATED_IN")
        n_times.append((time.perf_counter() - t0) * 1000)

    return {
        "entities": kg2.entity_count(),
        "relations": kg2.relation_count(),
        "build_ms": build_ms,
        "save_ms": save_ms,
        "load_ms": load_ms,
        "file_mb": info["bytes"] / 1024 / 1024,
        "search_by_type_ms": statistics.mean(q_times),
        "neighbors_ms": statistics.mean(n_times),
    }


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #
def main() -> int:
    print("=" * 74)
    print(" GeoNexus 性能基准")
    print(" 说明：本机为 Intel i5-8257U / 8GB RAM，Python 3.9.10")
    print("=" * 74)

    checks: list[tuple[str, bool]] = []

    # ── 1. 遥感推荐响应 ──
    header("① 遥感影像智能推荐响应")
    rec = bench_recommendation()
    print(f"     样本数 {rec['iterations']}")
    print(f"     均值 {rec['mean_ms']:.1f} ms | P50 {rec['p50_ms']:.1f} ms | "
          f"P95 {rec['p95_ms']:.1f} ms | Max {rec['max_ms']:.1f} ms")
    ok1 = rec["p95_ms"] <= 3000
    report("自然语言→数据源推荐", "≤3000 ms", f"{rec['p95_ms']:.1f} ms (P95)", ok1)
    checks.append(("遥感推荐 ≤3 秒", ok1))

    # ── 2. 自修复成功率 ──
    header("② Code Agent 自修复成功率")
    rep = bench_self_repair()
    print(f"     LLM 修复可用: {rep['llm_available']}")
    print(f"     故障用例 {rep['total']} 个（其中确定性可修复 {rep['fixable_total']} 个）")
    print(f"     成功 {rep['succeeded']}/{rep['total']} = {rep['rate']*100:.1f}%")
    print()
    print("     逐项结果:")
    for d in rep["details"]:
        mark = "✅" if d["succeeded"] else "❌"
        fix = "可修" if d["deterministic_fixable"] else "需LLM"
        print(f"       {mark} {d['name']:<28} [{fix}] attempts={d['attempts']}")
    print()
    ok2 = rep["rate"] >= 0.92
    report("自修复成功率（无 LLM）", "≥92%", f"{rep['rate']*100:.1f}%", ok2)
    if not rep["llm_available"]:
        print("     ⚠️  未配置 GEONEXUS_LLM_API_KEY，测的是确定性修复基线；")
        print("         接入 LLM 后语义类故障（变量名/类型/越界）预计可显著提升。")
    checks.append(("自修复 ≥92%", ok2))

    # ── 3. SDG 指标计算延迟 ──
    header("③ SDG 指标计算延迟（SDG 6.6.1）")
    sdg = bench_sdg_indicator()
    print(f"     样本数 {sdg['iterations']}")
    print(f"     均值 {sdg['mean_ms']:.1f} ms | P95 {sdg['p95_ms']:.1f} ms | Max {sdg['max_ms']:.1f} ms")
    print(f"     指标值: 水体范围变化 {sdg['indicator_value']['extent_change_pct']:+.1f}%"
          f" (像元 {sdg['indicator_value']['pixels']})")
    ok3 = sdg["p95_ms"] <= 30000
    report("单指标单区域计算", "≤30000 ms", f"{sdg['p95_ms']:.1f} ms (P95)", ok3)
    checks.append(("SDG 计算 ≤30 秒", ok3))

    # ── 4. GeoKG ──
    header("④ GeoKG 存储与查询（参考指标）")
    kgb = bench_geokg()
    print(f"     规模: {kgb['entities']} 实体 / {kgb['relations']} 关系")
    print(f"     构建 {kgb['build_ms']:.0f} ms | 保存 {kgb['save_ms']:.0f} ms | "
          f"加载 {kgb['load_ms']:.0f} ms")
    print(f"     文件体积 {kgb['file_mb']:.2f} MB")
    print(f"     search_by_type {kgb['search_by_type_ms']:.2f} ms | "
          f"neighbors {kgb['neighbors_ms']:.3f} ms")
    ok4 = kgb["file_mb"] < 10
    report("图谱文件体积", "<10 MB", f"{kgb['file_mb']:.2f} MB", ok4)
    checks.append(("图谱 <10MB", ok4))

    # ── 汇总 ──
    header("汇总")
    passed = sum(1 for _, ok in checks if ok)
    for label, ok in checks:
        print(f"  {'✅' if ok else '❌'} {label}")
    print(f"\n  达成 {passed}/{len(checks)}")
    print("=" * 74)
    return 0 if passed == len(checks) else 1


if __name__ == "__main__":
    sys.exit(main())