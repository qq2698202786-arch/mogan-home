import time
import random
from flask import Flask, request, jsonify

app = Flask(__name__)

# 模拟不同瓦片类型的处理结果
NDVI_VALUES = [0.12, 0.34, 0.56, 0.78, 0.82, 0.91, 0.45, 0.67, 0.23, 0.88]


@app.route("/process", methods=["POST"])
def process():
    data = request.get_json()
    tile_id = data.get("tile_id", "UNKNOWN")

    # 10% 概率崩溃
    if random.random() < 0.1:
        return jsonify({"error": "Worker internal error", "tile_id": tile_id}), 500

    # 处理耗时 0.1~0.5 秒
    sleep_time = random.uniform(0.1, 0.5)
    time.sleep(sleep_time)

    # 基于 tile_id 生成确定性结果（相同 tile_id 总是返回相同结果）
    seed = sum(ord(c) for c in tile_id)
    ndvi = NDVI_VALUES[seed % len(NDVI_VALUES)]

    return jsonify({
        "tile_id": tile_id,
        "status": "done",
        "result": f"ndvi_{ndvi:.2f}",
    })


@app.route("/health")
def health():
    return jsonify({"status": "ok"})


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, threaded=True)
