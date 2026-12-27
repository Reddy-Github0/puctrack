"""
Train the final lapse-risk model and save it with everything the prediction service needs.

  python export_model.py        (takes a few seconds; needs data/snapshots.csv from simulate.py)

The Low / Medium / High cut-offs are the 60th and 85th percentiles of the model's predicted risk on a
held-out test split, so roughly 15 % of in-window vehicles are flagged High, 25 % Medium and 60 % Low.
"""
import os

import joblib
import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_AGE_YEARS = 6.0     # used when a vehicle has no manufacture year (about the simulator's mean age)


def export(seed=42, quiet=False):
    from train_eval import FEATURES, make_model, split      # imported here to avoid a circular import
    df = pd.read_csv(f"{HERE}/data/snapshots.csv")
    tr, va, te = split(df, seed)
    held_out = make_model("hgb", seed).fit(tr[FEATURES], tr.lapsed)
    p = held_out.predict_proba(te[FEATURES])[:, 1]
    cutoffs = {"medium": float(np.quantile(p, 0.60)), "high": float(np.quantile(p, 0.85))}
    final = make_model("hgb", seed).fit(df[FEATURES], df.lapsed)
    bundle = dict(model=final, features=FEATURES, cutoffs=cutoffs, version="phase2-v1", kind="HistGradientBoostingClassifier",
                  trained_on="synthetic simulator (ml/simulate.py)", snapshots=int(len(df)), base_rate=float(df.lapsed.mean()),
                  default_age_years=DEFAULT_AGE_YEARS, valid_days_to_expiry=[0, 60])
    os.makedirs(f"{HERE}/models", exist_ok=True)
    joblib.dump(bundle, f"{HERE}/models/risk_model.joblib")
    if not quiet:
        print("saved models/risk_model.joblib | cut-offs:", {k: round(v, 3) for k, v in cutoffs.items()})
    return bundle


if __name__ == "__main__":
    export()
