from flask import Flask, request, jsonify

app = Flask(__name__)

DATA = [
    {"record_id": "GEO-002", "record_title": "Urban Flood Risk Mapping System v2", "data_source": "disaster-mgmt", "last_updated": "2024-03-14T09:15:00Z"},
    {"record_id": "GEO-003", "record_title": "River Basin Flood Plain Analysis", "data_source": "hydrology", "last_updated": "2024-03-13T15:30:00Z"},
    {"record_id": "GEO-004", "record_title": "Flood Damage Assessment Framework", "data_source": "economics", "last_updated": "2024-03-12T09:00:00Z"},
    {"record_id": "GEO-005", "record_title": "Seasonal Flood Prediction Model", "data_source": "climate", "last_updated": "2024-03-11T12:00:00Z"},
    {"record_id": "GEO-008", "record_title": "Flood Resilience Index for Cities", "data_source": "urban-planning", "last_updated": "2024-03-08T10:30:00Z"},
]


@app.route("/api/data")
def get_data():
    query = request.args.get("query", "")
    offset = int(request.args.get("offset", 0))
    limit = int(request.args.get("limit", 10))

    if query:
        results = [d for d in DATA if query.lower() in d["record_title"].lower()]
    else:
        results = DATA

    page_results = results[offset : offset + limit]
    return jsonify({"data": page_results, "total_count": len(results)})


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=8002)
