"""
PUCTrack Phase 2 - prediction service (Flask).

  python service.py                 listens on http://127.0.0.1:8000  (set ML_PORT to change)

POST /predict   {"rows": [ {feature: value, ...}, ... ]}   (up to 500 rows)
             -> {"model_version": "...", "predictions": [{"risk": 0.63, "level": "high"}, ...]}
GET  /health    -> {"status": "ok", "model_version": "...", "features": [...]}

This is a research prototype server (Flask development server), not a hardened production service.
"""
import os

import joblib
import pandas as pd
from flask import Flask, jsonify, request

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_PATH = os.environ.get("ML_MODEL_PATH", f"{HERE}/models/risk_model.joblib")
BUNDLE = joblib.load(MODEL_PATH)
MODEL, FEATURES, CUT = BUNDLE["model"], BUNDLE["features"], BUNDLE["cutoffs"]

app = Flask(__name__)


def level(p):
    return "high" if p >= CUT["high"] else "medium" if p >= CUT["medium"] else "low"


@app.get("/health")
def health():
    return jsonify(status="ok", model_version=BUNDLE["version"], features=FEATURES, cutoffs=CUT, trained_on=BUNDLE["trained_on"])


@app.post("/predict")
def predict():
    body = request.get_json(silent=True) or {}
    rows = body.get("rows")
    if not isinstance(rows, list) or not rows:
        return jsonify(error="'rows' must be a non-empty list"), 400
    if len(rows) > 500:
        return jsonify(error="at most 500 rows per request"), 400
    try:
        df = pd.DataFrame(rows)[FEATURES].astype(float)
    except (KeyError, ValueError, TypeError) as e:
        return jsonify(error=f"each row needs numeric values for: {', '.join(FEATURES)} ({e})"), 400
    proba = MODEL.predict_proba(df)[:, 1]
    return jsonify(model_version=BUNDLE["version"], predictions=[{"risk": round(float(p), 4), "level": level(float(p))} for p in proba])


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("ML_PORT", "8000")))
