"""Strategy Lab: back- and forward-testing web app for the strategies in engine/strategies.py.  Run:  python app.py  then open http://127.0.0.1:5000"""
import os
import re

from flask import Flask, jsonify, request, send_from_directory

from engine import markets as M
from engine import service as SV
from engine import strategies as S

ROOT = os.path.dirname(os.path.abspath(__file__))
app = Flask(__name__, static_folder=os.path.join(ROOT, "static"), static_url_path="/static")

@app.after_request
def _revalidate_assets(resp):
    # always check for a newer UI file (ETag makes unchanged files a cheap 304)
    if request.path == "/" or request.path.startswith("/static/"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


def _need_ready(mid):
    ctx = SV.ctx_for(mid)
    if not ctx.ready:
        return jsonify({"error": f"{ctx.market['name']} data is still loading", "status": ctx.status()}), 503
    return None


def _pick(body_or_args):
    """Validated (market, strategy) from a request, or an error response."""
    mid, sid = body_or_args.get("market"), body_or_args.get("strategy")
    if mid not in M.MARKETS:
        return None, None, (jsonify({"error": "Unknown market"}), 400)
    if sid not in S.STRATEGIES or not S.supports(S.get(sid), mid):
        return None, None, (jsonify({"error": "That strategy is not available for this market"}), 400)
    return mid, sid, None


def _valid_id(pid):
    return re.fullmatch(r"[0-9a-f]{10}", pid or "") is not None


@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.get("/api/status")
def status():
    return jsonify(SV.status())


@app.post("/api/refresh")
def refresh():
    mid = request.args.get("market")
    SV.start_background_load(force=True, market=mid if mid in M.MARKETS else None)
    return jsonify({"ok": True})


@app.get("/api/options")
def options():
    return jsonify({"markets": [M.public(m) for m in M.MARKETS.values()],
                    "strategies": [S.public(s) for s in S.STRATEGIES.values()]})


@app.get("/api/universe")
def universe():
    mid, sid, err = _pick(request.args)
    return err or _need_ready(mid) or jsonify(SV.universe_snapshot(mid, sid))


@app.get("/api/portfolios")
def portfolios():
    return jsonify(SV.list_portfolios())


@app.post("/api/portfolios")
def create():
    body = request.get_json(silent=True) or {}
    mid, sid, err = _pick(body)
    if err:
        return err
    nr = _need_ready(mid)
    if nr:
        return nr
    name = str(body.get("name") or "").strip()[:60] or f"{S.get(sid)['name']} · {M.get(mid)['name']}"
    pid = SV.create_portfolio(name, mid, sid)
    return jsonify({"id": pid})


@app.get("/api/portfolios/<pid>")
def portfolio(pid):
    if not _valid_id(pid):
        return jsonify({"error": "Bad id"}), 400
    try:
        nr = _need_ready(SV.portfolio_market(pid))
        if nr:
            return nr
        return jsonify(SV.get_portfolio(pid))
    except FileNotFoundError:
        return jsonify({"error": "Not found"}), 404


@app.delete("/api/portfolios/<pid>")
def delete(pid):
    if not _valid_id(pid):
        return jsonify({"error": "Bad id"}), 400
    SV.delete_portfolio(pid)
    return jsonify({"ok": True})


if __name__ == "__main__":
    SV.start_background_load()
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", 5000)), debug=False, threaded=True)
