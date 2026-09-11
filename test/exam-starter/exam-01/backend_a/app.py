from flask import Flask, request, Response

app = Flask(__name__)

DATA = [
    {"id": "GEO-001", "name": "2024 Yangtze River Flood Assessment", "category": "hydrology", "modified": "2024-03-15T10:30:00Z"},
    {"id": "GEO-002", "name": "Urban Flood Risk Mapping System", "category": "disaster", "modified": "2024-03-14T08:20:00Z"},
    {"id": "GEO-006", "name": "Coastal Flood Defense Infrastructure", "category": "engineering", "modified": "2024-03-10T14:00:00Z"},
    {"id": "GEO-007", "name": "Flash Flood Early Warning Network", "category": "monitoring", "modified": "2024-03-09T11:45:00Z"},
    {"id": "GEO-010", "name": "Global Flood Monitoring Satellite Data", "category": "remote-sensing", "modified": "2024-03-06T16:20:00Z"},
]


@app.route("/search")
def search():
    keyword = request.args.get("q", "")
    page = int(request.args.get("page", 1))
    page_size = int(request.args.get("limit", 10))

    if keyword:
        results = [d for d in DATA if keyword.lower() in d["name"].lower()]
    else:
        results = DATA

    start = (page - 1) * page_size
    end = start + page_size
    page_results = results[start:end]

    xml_items = []
    for item in page_results:
        xml_items.append(
            f'  <item>\n'
            f'    <id>{item["id"]}</id>\n'
            f'    <name>{item["name"]}</name>\n'
            f'    <category>{item["category"]}</category>\n'
            f'    <modified>{item["modified"]}</modified>\n'
            f'  </item>'
        )

    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<results>\n'
        + "\n".join(xml_items)
        + "\n</results>"
    )
    return Response(xml, mimetype="application/xml")


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=8001)
