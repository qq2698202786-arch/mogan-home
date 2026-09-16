"""GeoNexus 执行面增强启动脚本 — 挂载 GeoNode + Agent Router + 预先注册演示合约。

用法：
    PYTHONPATH="geonexus-execution-plane/src:core/src" python start_execution_plane.py
"""
import sys, tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent / "geonexus-execution-plane" / "src"))
sys.path.insert(0, str(Path(__file__).parent / "core" / "src"))

import uvicorn
from fastapi import FastAPI
from geonexus.geonode import GeoNode
from geonexus.gaag import GAAGRegistry
from geonexus_execution_plane.agent_router import create_agent_router, init_agent
from geonexus_execution_plane.skills import BUILTIN_SKILLS

# ── 1. 创建 GeoNode ──
workdir = tempfile.mkdtemp(prefix="geonexus-exec-")
node = GeoNode(name="execution-plane", port=8787, workdir=workdir)
for s in BUILTIN_SKILLS:
    node.register_skill_object(s)

geo_app = node.create_app()

# ── 2. 创建合并 FastAPI app ──
app = FastAPI(title="GeoNexus Execution Plane")
app.mount("/", geo_app)

# ── 3. 初始化 GAAG Registry 并注册演示合约 ──
registry = GAAGRegistry()
demo_data = Path(__file__).parent / "tmp" / "demo-data"
if demo_data.exists():
    for f in demo_data.iterdir():
        if f.suffix in (".tif", ".geojson"):
            try:
                registry.register_asset(str(f), description=f"Demo asset: {f.name}")
                print(f"  registered: {f.name}")
            except Exception as e:
                print(f"  skip {f.name}: {e}")

# ── 4. 初始化 DataAgent ──
init_agent(registry=registry, node_id="execution-plane")
app.include_router(create_agent_router())

# ── 5. 启动 ──
print(f"\nGeoNexus Execution Plane (enhanced)")
print(f"  GeoMCP  : http://127.0.0.1:8787/health")
print(f"  Agent   : http://127.0.0.1:8787/api/agent/health")
print(f"  Skills  : {[s.name for s in BUILTIN_SKILLS]}")
print(f"  GAAG    : {registry.count()} contracts\n")
uvicorn.run(app, host="0.0.0.0", port=8787, log_level="info")