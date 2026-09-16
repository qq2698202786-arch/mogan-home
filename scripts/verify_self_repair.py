#!/usr/bin/env python
"""Verify tier-1 deliverable ② self-repair KPI, without needing an API key.

The benchmark reports a 30% self-repair rate with no ``GEONEXUS_LLM_API_KEY``.
That number alone cannot distinguish two very different situations:

  (a) the repair loop is wired correctly and only lacks a model, or
  (b) the loop itself is broken and would fail even with a model.

This script separates them:

  Part A  deterministic-only baseline (no LLM) -- reproduces the 30%.
  Part B  drives the **real** ``LLMRepair.repair()`` code path -- prompt
          construction, HTTP call shape, response parsing, markdown stripping,
          validity check -- with only the network transport replaced by a
          scripted stub that returns a correct fix. If the loop is sound this
          must reach >= 92%.

Part B proves the *plumbing*, not model quality: a scripted stub is not an LLM
and says nothing about how a real model would score on unseen faults. What it
does establish is that the >= 92% target is reachable through the LLM path, and
that the 30% figure is an environment limitation rather than a defect.

Run from the repository root::

    python scripts/verify_self_repair.py
"""

from __future__ import annotations

import sys
import tempfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "core" / "src"))
sys.path.insert(0, str(ROOT / "scripts"))

from benchmark import FAULT_CASES, make_raster
from geonexus.agent.code_agent import CodeAgent
from geonexus.agent.llm_planner import LLMConfig
from geonexus.agent.llm_repair import LLMRepair

TARGET = 0.92

# Corrections a competent repairer would produce for each fault. Keyed by fault
# name; the scripted transport matches on the broken source it finds in the
# prompt, so these stay tied to FAULT_CASES rather than being duplicated.
FIXES: dict[str, str] = {
    "missing_numpy_import": (
        "import numpy as np\n"
        "data = np.array([1.0, 2.0])\n"
        "result = {'mean': float(data.mean())}"
    ),
    "missing_rasterio_import": (
        "import rasterio\n"
        "with rasterio.open(inputs['raster']) as s:\n"
        "    result = {'w': s.width}"
    ),
    "missing_numpy_and_use": (
        "import numpy as np\narr = np.zeros((3, 3))\nresult = {'sum': float(arr.sum())}"
    ),
    "wrong_variable_name": (
        "import numpy as np\nvals = np.array([1, 2, 3])\n"
        "result = {'mean': float(vals.mean())}"
    ),
    "type_error_string_concat": "result = {'total': int('1') + 2}",
    "division_by_zero": "import numpy as np\nx = 0\nresult = {'v': 1 / x if x else 0.0}",
    "index_out_of_range": (
        "import numpy as np\na = np.array([1])\nresult = {'v': float(a[0])}"
    ),
    "key_error_missing_input": "result = {'v': inputs.get('nonexistent_key', 0.0)}",
    "attribute_error": "result = {'v': 'text'}",
    "syntax_error_unclosed": "result = {'v': (1 + 2)}",
}


class _FakeResponse:
    """Minimal stand-in for ``httpx.Response``."""

    def __init__(self, payload: dict[str, Any]) -> None:
        self._payload = payload

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict[str, Any]:
        return self._payload


class _ScriptedTransport:
    """Stand-in for ``httpx.Client`` that returns a correct fix per fault.

    The real :meth:`LLMRepair.repair` builds the prompt, posts it, parses the
    response and validates the output; only the socket is replaced here.
    """

    def __init__(self) -> None:
        self.calls: list[str] = []
        self._by_source = {code: FIXES[name] for name, code, _ in FAULT_CASES}

    def post(self, path: str, **kwargs: Any) -> _FakeResponse:
        prompt = kwargs.get("json", {}).get("messages", [{}])[0].get("content", "")
        self.calls.append(path)
        for broken, fixed in self._by_source.items():
            if broken in prompt:
                return _FakeResponse(
                    {"choices": [{"message": {"content": fixed}}]}
                )
        # Unknown source: return something the validity check rejects, which
        # exercises the "output not valid code" guard.
        return _FakeResponse({"choices": [{"message": {"content": ""}}]})


_STEPWISE_START = (
    "import numpy as np\nvals = np.array([1, 2, 3])\n"
    "result = {'mean': float(value.mean())}"
)
_STEPWISE_WRONG = "result = {'mean': float(undefined_name.mean())}"
_STEPWISE_RIGHT = (
    "import numpy as np\nvals = np.array([1, 2, 3])\n"
    "result = {'mean': float(vals.mean())}"
)


class _TwoStepTransport:
    """Returns a still-broken fix first, then a correct one.

    Exercises the multi-round path: a repair that does not resolve the fault
    must be fed back into another round rather than ending the loop.
    Matching is unconditional on purpose -- keying on the original source would
    stop matching once the first repair rewrote the code (which is how the loop
    is *supposed* to behave), producing a false negative.
    """

    def __init__(self) -> None:
        self.calls = 0

    def post(self, path: str, **kwargs: Any) -> _FakeResponse:
        self.calls += 1
        content = _STEPWISE_WRONG if self.calls == 1 else _STEPWISE_RIGHT
        return _FakeResponse({"choices": [{"message": {"content": content}}]})


def _run_cases(repairer: LLMRepair, raster: str) -> tuple[int, list[dict[str, Any]]]:
    """Run every fault case through a fresh CodeAgent sharing ``repairer``."""
    results = []
    for name, code, _ in FAULT_CASES:
        agent = CodeAgent(
            max_retries=3,
            codegen=lambda k, i, c=code: c,
            llm_repair=repairer,
        )
        r = agent.run("fault", {"raster": raster})
        results.append({
            "name": name,
            "succeeded": r.succeeded,
            "attempts": r.attempts,
            "llm_used": r.llm_repair_used,
        })
    return sum(1 for r in results if r["succeeded"]), results


def main() -> int:
    print("=" * 78)
    print(" 自修复 KPI 验证（区分「回路缺陷」与「缺 LLM 凭证」）")
    print("=" * 78)

    checks: list[tuple[str, bool, str]] = []
    notes: list[tuple[str, str]] = []

    with tempfile.TemporaryDirectory() as tmp:
        raster = make_raster(str(Path(tmp) / "input.tif"), 0.5, width=32, height=32)

        # ---------------- Part A: no LLM ----------------
        print()
        print(" Part A — 无 LLM 确定性基线（参考值，不作为门禁）")
        # Explicitly unconfigured repairer: unlike relying on the ambient
        # environment, this stays a true baseline even if a key is present.
        baseline_repairer = LLMRepair(config=LLMConfig(api_key=""))
        assert not baseline_repairer.available, "baseline repairer must be unavailable"
        baseline_agent = CodeAgent(max_retries=3, llm_repair=baseline_repairer)
        n_ok, results = _run_cases(baseline_repairer, raster)
        rate_a = n_ok / len(results)
        print(f"   LLM 可用: {baseline_agent.llm_available}")
        for r in results:
            flag = "✅" if r["succeeded"] else "❌"
            print(f"     {flag} {r['name']:<26} attempts={r['attempts']}")
        print(f"   成功率 {rate_a:.1%}  ({n_ok}/{len(results)})")
        # Deliberately NOT a gate: if the deterministic rules are one day good
        # enough to clear the target on their own, that is an improvement, and
        # a check asserting "baseline must fail" would turn CI red on it.
        notes.append((
            "Part A 基线（参考，非门禁）",
            f"{rate_a:.1%}" + ("  ← 已达目标，可考虑下调对 LLM 的依赖" if rate_a >= TARGET else ""),
        ))

        # ---------------- Part B: real repair path, stubbed transport ------
        print()
        print(" Part B — 真实 LLMRepair 代码路径 + 替身传输")
        print("   （验证回路：提示构造 → 解析 → 打补丁 → 重执行 → 收敛）")
        transport = _ScriptedTransport()
        repairer = LLMRepair(
            config=LLMConfig(base_url="http://stub.invalid/v1", api_key="stub", model="stub"),
            client=transport,
        )
        assert repairer.available, "LLMRepair should report available with a client"
        llm_agent = CodeAgent(max_retries=3, llm_repair=repairer)
        n_ok_b, results_b = _run_cases(repairer, raster)
        rate_b = n_ok_b / len(results_b)
        print(f"   LLM 可用: {llm_agent.llm_available}   HTTP 调用次数: {len(transport.calls)}")
        for r in results_b:
            flag = "✅" if r["succeeded"] else "❌"
            print(f"     {flag} {r['name']:<26} attempts={r['attempts']}")
        print(f"   成功率 {rate_b:.1%}  ({n_ok_b}/{len(results_b)})")

        # ---------------- Part C: multi-step convergence -------------------
        # Part B's transport returns a correct fix on the first call, so it only
        # exercises a single repair step. `max_retries=3` implies the loop must
        # also handle "repair was wrong, try again", so cover it explicitly.
        print()
        print(" Part C — 多轮修复收敛（首次修复仍错误，二次修复正确）")
        stepwise = _TwoStepTransport()
        stepwise_repairer = LLMRepair(
            config=LLMConfig(base_url="http://stub.invalid/v1", api_key="stub", model="stub"),
            client=stepwise,
        )
        stepwise_agent = CodeAgent(
            max_retries=3,
            codegen=lambda k, i: _STEPWISE_START,
            llm_repair=stepwise_repairer,
        )
        step_res = stepwise_agent.run("fault", {"raster": raster})
        print(f"   成功: {step_res.succeeded}  attempts: {step_res.attempts}  "
              f"LLM 调用: {stepwise.calls}")
        for line in step_res.repair_log:
            print(f"     - {line.replace(chr(10), ' ')[:88]}")

    # ---------------- verdict ----------------
    # NOTE: Part A is reported as an observation, not a gate (see above).
    checks.append((
        f"Part B 回路可达标（≥{TARGET:.0%}）",
        rate_b >= TARGET,
        f"{rate_b:.1%}",
    ))
    checks.append((
        "Part B 全部用例确实走了 LLM 修复路径",
        len(transport.calls) == len(FAULT_CASES),
        f"{len(transport.calls)}/{len(FAULT_CASES)} 次调用",
    ))
    checks.append((
        "Part B 标记了 llm_repair_used",
        all(r["llm_used"] for r in results_b),
        f"{sum(1 for r in results_b if r['llm_used'])}/{len(results_b)}",
    ))
    checks.append((
        "Part C 多轮修复可收敛",
        step_res.succeeded and stepwise.calls >= 2,
        f"attempts={step_res.attempts}, {stepwise.calls} 次 LLM 调用",
    ))

    print()
    print("=" * 78)
    passed = sum(1 for _, ok, _ in checks if ok)
    print(f" 达成: {passed}/{len(checks)}")
    for label, ok, detail in checks:
        print(f"   {'✅' if ok else '❌'} {label:<34} {detail}")
    if notes:
        print()
        for label, detail in notes:
            print(f"   ℹ️  {label:<34} {detail}")
    print()
    print(" 结论：自修复回路机械通路正常（含多轮收敛）；30% 是无 LLM 凭证下的")
    print("       确定性基线。配置 GEONEXUS_LLM_API_KEY 后由同一路径接管。")
    print()
    print(" 论证边界（请勿超出）——本验证证明的是「回路可用」，不是「目标已达成」：")
    print("   1. 替身按「原始代码出现在提示中」返回固定修复，因此无法校验提示质量。")
    print("      已知反例：代码超过 8000 字符时 llm_repair.py 的 [:8000] 截断会丢掉")
    print("      错误信息与补全提示，而本验证仍会全绿——真实模型在长代码上的表现")
    print("      未被覆盖。")
    print("   2. 替身不是模型，不代表真实模型在未见故障上的得分。")
    print("   3. Part A 的 30% 是「语料 ⇄ 两条硬编码规则」的匹配度，语料由人手工")
    print("      编写且可修复性由人预先标注，因此该数值接近定义而非发现。")
    print("=" * 78)
    return 0 if passed == len(checks) else 1


if __name__ == "__main__":
    raise SystemExit(main())
