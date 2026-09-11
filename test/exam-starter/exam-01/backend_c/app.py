import time
import random
from flask import Flask, request, jsonify

app = Flask(__name__)

DATA = [
    {"entry_id": "GEO-003", "label": "River Basin Flood Plain Zones", "type": "geography", "date": "2024-03-13T16:45:00Z"},
    {"entry_id": "GEO-005", "label": "Seasonal Flood Pattern Analysis", "type": "climate", "date": "2024-03-11T14:20:00Z"},
    {"entry_id": "GEO-009", "label": "Flood Impact Remote Sensing Data", "type": "satellite", "date": "2024-03-07T13:15:00Z"},
    {"entry_id": "GEO-011", "label": "Emergency Flood Response Coordination", "type": "operations", "date": "2024-03-05T09:00:00Z"},
]


@app.route("/query")
def query():
    # 50% chance of 3-second delay to simulate slow backend
    if random.random() < 0.5:
        time.sleep(3)

    keyword = request.args.get("keyword", "")
    page = int(request.args.get("page", 1))
    size = int(request.args.get("size", 10))

    if keyword:
        results = [d for d in DATA if keyword.lower() in d["label"].lower()]
    else:
        results = DATA

    start = (page - 1) * size
    end = start + size
    page_results = results[start:end]

    return jsonify({"entries": page_results, "count": len(results)})


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=8003)
