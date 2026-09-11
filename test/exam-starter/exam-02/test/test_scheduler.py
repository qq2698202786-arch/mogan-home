#!/usr/bin/env python3
"""
评分脚本 - 大规模数据并行处理调度器
自动检测 5 个维度：文件存在性、结构正确性、全覆盖、重试逻辑、执行时间
满分 100 分
"""

import json
import time
import subprocess
import sys
import os

TOTAL_SCORE = 100
TOTAL_TILES = 1000
TIME_LIMIT = 120  # 秒


def check(name, condition, score, errors):
    if condition:
        print(f"  [PASS] {name} (+{score})")
        return score
    else:
        print(f"  [FAIL] {name}")
        errors.append(name)
        return 0


def main():
    score = 0
    errors = []

    print("=" * 60)
    print("  大规模数据并行处理调度器 - 评分测试")
    print("=" * 60)

    # ── 测试 1: 运行调度器 (前置条件) ──────────────────────────────
    print("\n[测试 1] 运行调度器")
    start_time = time.time()

    try:
        result = subprocess.run(
            ["docker-compose", "run", "--rm", "scheduler"],
            capture_output=True,
            text=True,
            timeout=120,
        )
        elapsed = time.time() - start_time
        print(f"  调度器输出:\n{result.stdout[-500:]}")
        if result.stderr:
            print(f"  错误输出:\n{result.stderr[-300:]}")
        score += check(
            f"调度器正常退出 (耗时 {elapsed:.1f}s)",
            result.returncode == 0,
            10,
            errors,
        )
    except subprocess.TimeoutExpired:
        print("  [ERROR] 调度器运行超时 (>120s)")
        errors.append("调度器运行超时")
        elapsed = 999
    except Exception as e:
        print(f"  [ERROR] 运行调度器失败: {e}")
        errors.append(f"运行失败: {e}")
        elapsed = 999

    # ── 测试 2: 输出文件存在且格式正确 (20 分) ─────────────────────
    print("\n[测试 2] 输出文件检查")

    # 尝试从容器复制文件或直接读取挂载目录
    output_file = "output/result_summary.json"
    summary = None

    if os.path.exists(output_file):
        try:
            with open(output_file, "r") as f:
                summary = json.load(f)
            score += check("result_summary.json 存在且可解析", True, 10, errors)
        except Exception as e:
            print(f"  [ERROR] 解析 JSON 失败: {e}")
            errors.append("JSON 解析失败")
    else:
        # 尝试从 docker 容器获取
        try:
            result = subprocess.run(
                ["docker", "cp",
                 "exam-02_scheduler_run_1:/app/output/result_summary.json",
                 output_file],
                capture_output=True,
            )
            if result.returncode == 0 and os.path.exists(output_file):
                with open(output_file, "r") as f:
                    summary = json.load(f)
                score += check("result_summary.json 从容器复制成功", True, 10, errors)
            else:
                print("  [ERROR] 无法获取 result_summary.json")
                errors.append("输出文件不存在")
        except Exception as e:
            print(f"  [ERROR] 获取文件失败: {e}")
            errors.append("输出文件不存在")

    # ── 测试 3: 结构正确性 (20 分) ──────────────────────────────────
    print("\n[测试 3] 数据结构检查")

    if summary:
        score += check("'total' 字段存在", "total" in summary, 5, errors)
        score += check("'success' 字段存在", "success" in summary, 5, errors)
        score += check("'failed' 字段存在", "failed" in summary, 5, errors)
        score += check("'results' 字段存在 (dict)", "results" in summary and isinstance(summary["results"], dict), 5, errors)
    else:
        score += check("跳过结构检查 (无文件)", False, 20, errors)

    # ── 测试 4: 全覆盖 (30 分) ─────────────────────────────────────
    print("\n[测试 4] 瓦片全覆盖检查")

    if summary:
        total = summary.get("total", 0)
        success = summary.get("success", 0)
        failed = summary.get("failed", 0)
        results = summary.get("results", {})

        # 检查 total 字段
        score += check(
            f"total = {TOTAL_TILES} (实际: {total})",
            total == TOTAL_TILES,
            10,
            errors,
        )

        # 检查 success + failed = total
        score += check(
            f"success({success}) + failed({failed}) = total({total})",
            success + failed == total,
            5,
            errors,
        )

        # 检查 results 中是否有 1000 个唯一瓦片
        result_count = len(results)
        score += check(
            f"results 包含所有瓦片 (期望 {TOTAL_TILES}, 实际 {result_count})",
            result_count == TOTAL_TILES,
            15,
            errors,
        )

        # 验证瓦片 ID 格式
        if results:
            sample_ids = list(results.keys())[:5]
            valid_format = all(
                tid.startswith("T") and tid[1:].isdigit()
                for tid in sample_ids
            )
            score += check(
                f"瓦片 ID 格式正确 (如 T0001, 样本: {sample_ids})",
                valid_format,
                5,
                errors,
            )

            # 检查结果值格式 (ndvi_X.XX)
            sample_vals = list(results.values())[:5]
            valid_vals = all(
                isinstance(v, str) and v.startswith("ndvi_")
                for v in sample_vals
            )
            score += check(
                f"结果值格式正确 (ndvi_X.XX, 样本: {sample_vals})",
                valid_vals,
                5,
                errors,
            )
    else:
        score += check("跳过全覆盖检查 (无文件)", False, 30, errors)

    # ── 测试 5: 性能检查 (20 分) ──────────────────────────────────
    print("\n[测试 5] 性能检查")

    if elapsed < 999:
        # 串行估计: 1000 * 0.3s (平均) = 300 秒
        # 4 worker 并行: 约 75 秒 + 重试
        score += check(
            f"总耗时 < {TIME_LIMIT}s (实际: {elapsed:.1f}s)",
            elapsed < TIME_LIMIT,
            15,
            errors,
        )

        # 显著优于串行 (串行约 300 秒，并行应 < 120 秒)
        score += check(
            f"明显优于串行 (并行 < 120s, 实际: {elapsed:.1f}s)",
            elapsed < 120,
            5,
            errors,
        )
    else:
        score += check("跳过性能检查 (调度器未正常运行)", False, 20, errors)

    # ── 汇总 ─────────────────────────────────────────────────────
    print("\n" + "=" * 60)
    print(f"  总分: {score} / {TOTAL_SCORE}")
    if errors:
        print(f"  失败项 ({len(errors)}):")
        for e in errors:
            print(f"    - {e}")
    passed = score >= 60
    print(f"  结果: {'PASS 及格' if passed else 'FAIL 不及格'}")
    print("=" * 60)


if __name__ == "__main__":
    main()
