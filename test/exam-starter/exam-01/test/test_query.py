#!/usr/bin/env python3
"""
评分脚本 - 统一网关查询
自动检测 5 个维度：HTTP 状态码、JSON 结构、去重逻辑、排序逻辑、降级标记
满分 100 分
"""

import json
import time
import sys

try:
    import requests
except ImportError:
    print("ERROR: 'requests' not installed. Run: pip install requests")
    sys.exit(1)

GATEWAY_URL = "http://localhost:8080"
TOTAL_SCORE = 100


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
    print("  统一网关查询 - 评分测试")
    print("=" * 60)

    # ── 连通性检查 ──────────────────────────────────────────────
    print("\n[连通性检查]")
    try:
        r = requests.post(
            f"{GATEWAY_URL}/api/query",
            json={"keyword": "flood", "page": 1, "page_size": 10},
            timeout=10,
        )
        if r.status_code != 200:
            print(f"  [ERROR] 网关未就绪 (HTTP {r.status_code})")
            print(f"\n结果: 0/{TOTAL_SCORE} (网关无法连接)")
            return
        print("  [OK] 网关已就绪")
        base = r.json()
    except Exception as e:
        print(f"  [ERROR] 无法连接网关: {e}")
        print(f"\n结果: 0/{TOTAL_SCORE} (网关无法连接)")
        return

    # ── 测试 1: 响应结构 (20 分) ─────────────────────────────────
    print("\n[测试 1] 响应结构检查")
    score += check("HTTP 200", r.status_code == 200, 5, errors)
    score += check("包含 'items' 字段", "items" in base, 5, errors)
    score += check("包含 'total' 字段", "total" in base, 3, errors)
    score += check("包含 'page' 字段", "page" in base, 2, errors)
    score += check("包含 'page_size' 字段", "page_size" in base, 2, errors)
    score += check("包含 'degraded' 字段", "degraded" in base, 3, errors)

    # ── 测试 2: 数据格式 (20 分) ─────────────────────────────────
    print("\n[测试 2] 数据格式检查")
    has_items = isinstance(base.get("items"), list) and len(base["items"]) > 0
    score += check("items 为非空列表", has_items, 3, errors)

    if has_items:
        item = base["items"][0]
        fields = ["id", "title", "source", "updated"]
        for f in fields:
            score += check(
                f"条目包含 '{f}' (类型: {type(item.get(f, None)).__name__})",
                f in item and isinstance(item[f], str) and len(item[f]) > 0,
                3,
                errors,
            )
        # source 必须是 backend_a / backend_b / backend_c 之一
        valid_sources = {"backend_a", "backend_b", "backend_c"}
        score += check(
            "source 值合法 (backend_a/b/c)",
            all(it.get("source") in valid_sources for it in base["items"]),
            5,
            errors,
        )
    else:
        score += check("跳过条目字段检查 (items 为空)", False, 17, errors)

    # ── 测试 3: 去重逻辑 (20 分) ─────────────────────────────────
    print("\n[测试 3] 去重逻辑")
    ids = [it["id"] for it in base.get("items", [])]
    unique_ids = set(ids)
    score += check(
        f"无重复 ID ({len(ids)} 条, {len(unique_ids)} 个唯一)",
        len(ids) == len(unique_ids),
        15,
        errors,
    )

    # 去重后：全量 = 12 (A:5 + B:5 + C:4 - 2重复)；降级 = 9 (A:5 + B:5 - 1重复)
    total = base.get("total", 0)
    degraded = base.get("degraded", [])
    expected_total = 9 if "backend_c" in degraded else 12
    score += check(
        f"total 字段正确 (期望 {expected_total}, 实际 {total})",
        total == expected_total,
        5,
        errors,
    )

    # ── 测试 4: 排序与分页 (20 分) ─────────────────────────────────
    print("\n[测试 4] 排序与分页")
    if has_items and len(base["items"]) > 1:
        dates = [it["updated"] for it in base["items"]]
        is_sorted = all(dates[i] >= dates[i + 1] for i in range(len(dates) - 1))
        score += check("按 updated 降序排列", is_sorted, 10, errors)
    else:
        score += check("跳过排序检查", False, 10, errors)

    # 分页：page_size=3 时应返回 3 条
    try:
        pg = requests.post(
            f"{GATEWAY_URL}/api/query",
            json={"keyword": "flood", "page": 1, "page_size": 3},
            timeout=10,
        ).json()
        pg_count = len(pg.get("items", []))
        score += check(
            f"分页 page_size=3 返回 3 条 (实际 {pg_count})",
            pg_count == 3,
            5,
            errors,
        )
        score += check(
            f"分页 total 一致 (期望 {total}, 实际 {pg.get('total', 0)})",
            pg.get("total") == total,
            5,
            errors,
        )
    except Exception as e:
        print(f"  [ERROR] 分页请求失败: {e}")
        errors.append("分页请求失败")

    # ── 测试 5: 超时降级 (20 分) ──────────────────────────────────
    print("\n[测试 5] 超时降级检测 (发送 10 次请求)")
    degraded_seen = False
    degraded_valid = True

    for i in range(10):
        try:
            res = requests.post(
                f"{GATEWAY_URL}/api/query",
                json={"keyword": "flood", "page": 1, "page_size": 10},
                timeout=10,
            ).json()
            deg = res.get("degraded", [])
            if not isinstance(deg, list):
                degraded_valid = False
            if len(deg) > 0:
                degraded_seen = True
                # 验证降级列表中的值合法
                for name in deg:
                    if name not in valid_sources:
                        degraded_valid = False
        except Exception as e:
            print(f"  [ERROR] 第 {i+1} 次请求失败: {e}")

    score += check("降级标记被触发 (backend_c 延迟)", degraded_seen, 15, errors)
    score += check("degraded 字段格式正确 (list of str)", degraded_valid, 5, errors)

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
