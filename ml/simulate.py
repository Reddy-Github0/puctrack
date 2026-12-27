"""
PUCTrack Phase 2 - synthetic vehicle-compliance history simulator.

WHY SYNTHETIC: no real fleet data exists for this project. The simulator generates the
kind of history the Phase 1 database records (PUC certificates, fines and payments) so
the machine-learning pipeline can be built, tested and compared against the Phase 1
rule-based EcoScore. Every assumption is explicit below and is reported in the thesis.

PREDICTION TASK ("lapse prediction"):
  At a snapshot date t, a vehicle's latest PUC certificate expires in 5-55 days.
  Predict whether the owner will let it LAPSE (renew after the expiry date).
  This is the group of vehicles an administrator would send reminders to.

NO LEAKAGE: every feature is computed only from events that happened before t.
  - past renewal delays use renewals that were already issued before t
  - fines count only if issued before t; a fine counts as paid only if paid before t

THE KEY ASSUMPTION (stated, not proven): an owner has a hidden "diligence" level.
Less diligent owners renew late more often, pay fines later and collect more fines.
`signal` scales how strongly behaviour depends on diligence/age/type. With signal = 0
behaviour is pure noise, so NO method should beat chance (used as a null experiment).
"""
import argparse
import json
import os

import numpy as np
import pandas as pd

CENSOR_GUARD = 150      # days: avoids label bias from renewals that happen after the simulated horizon
TYPE_EFFECT = {"car": 0.0, "bike": 0.3, "commercial": -0.4}   # on log-odds of renewing late


def sigmoid(x):
    return 1.0 / (1.0 + np.exp(-x))


def simulate(n_vehicles=3000, horizon=1100, validity=180, signal=1.0, seed=42):
    rng = np.random.default_rng(seed)
    rows = []
    sd_delta = np.sqrt(4 * 2 / (6 ** 2 * 7))                  # sd of Beta(4, 2)
    for vid in range(n_vehicles):
        vtype = rng.choice(["car", "bike", "commercial"], p=[0.55, 0.38, 0.07])
        age0 = float(np.clip(rng.gamma(2.2, 3.0), 0, 20))      # vehicle age in years at day 0
        delta = rng.beta(4, 2)                                 # hidden owner diligence (0..1)
        s = (delta - 4 / 6) / sd_delta                         # standardised diligence

        # ---- certificates: (issue_day, expiry_day); first one issued before day 0 ----
        issue = -rng.uniform(0, validity)
        certs = [(issue, issue + validity)]
        while True:
            prev_exp = certs[-1][1]
            age_at = age0 + prev_exp / 365
            z = -1.1 + signal * (-1.1 * s + 0.03 * age_at + TYPE_EFFECT[vtype])
            if rng.random() < sigmoid(z):                      # renews LATE
                mean_late = 10 + signal * 20 * (1 - delta)
                late = 1 + rng.exponential(mean_late) * (3 if rng.random() < 0.10 else 1)
                new_issue = prev_exp + late
            else:                                              # renews on time / slightly early
                new_issue = prev_exp - rng.uniform(0, 10)
            if new_issue > horizon:
                break
            certs.append((new_issue, new_issue + validity))

        # ---- fines: (issued_day, paid_day) ----
        fine_issue = []
        for j in range(len(certs) - 1):                        # fines issued during lapses
            gap = certs[j + 1][0] - certs[j][1]
            if gap > 0:
                n = rng.poisson(gap * 0.012 * (1 + signal * 0.5 * (1 - delta)))
                fine_issue += list(certs[j][1] + rng.uniform(0, gap, n))
        lam = (1 / 160) * (1 + signal * (2.0 * (1 - delta) + 0.04 * age0))   # random violations / day
        n = rng.poisson(lam * (horizon + validity))
        fine_issue += list(rng.uniform(-validity, horizon, n))
        pay_mean = 5 + signal * 40 * (1 - delta)
        fines = [(fi, fi + 1 + rng.exponential(pay_mean)) for fi in fine_issue]

        # ---- snapshots: one per certificate whose renewal outcome is observed ----
        for k in range(len(certs) - 1):
            exp_k = certs[k][1]
            if exp_k > horizon - CENSOR_GUARD:                 # renewal may fall after the horizon: unobservable, skip
                continue
            u = rng.uniform(5, 55)                             # days from snapshot to expiry
            t = exp_k - u
            label = int(certs[k + 1][0] > exp_k)               # 1 = lapsed (renewed after expiry)

            delays = [certs[j + 1][0] - certs[j][1] for j in range(k)]   # all observed by t
            late_days = [max(d, 0) for d in delays]
            before = [(fi, pd_) for fi, pd_ in fines if fi < t]
            unpaid = sum(1 for fi, pd_ in before if pd_ > t)
            last90 = sum(1 for fi, pd_ in before if fi > t - 90)
            paid_delays = [pd_ - fi for fi, pd_ in before if pd_ <= t]

            # Phase 1 rule-based EcoScore at time t (same rules as server/utils/ecoscore.js)
            score = 100 - (5 if u <= 14 else 0) - min(10 * unpaid, 30) + (5 if len(before) == 0 else 0)
            score = max(0, min(100, score))

            rows.append(dict(
                vehicle_id=vid, snapshot_day=round(t, 1), lapsed=label,
                age_years=round(age0 + t / 365, 2), is_bike=int(vtype == "bike"), is_commercial=int(vtype == "commercial"),
                days_to_expiry=round(u, 1), n_prior_renewals=k,
                mean_days_late=round(float(np.mean(late_days)), 2) if k else 0.0,
                late_fraction=round(float(np.mean([d > 0 for d in delays])), 3) if k else 0.0,
                max_days_late=round(float(max(late_days)), 2) if k else 0.0,
                last_days_late=round(float(late_days[-1]), 2) if k else 0.0,
                fines_total=len(before), fines_unpaid=unpaid, fines_last_90d=last90,
                mean_days_to_pay=round(float(np.mean(paid_delays)), 2) if paid_delays else 0.0,
                ecoscore=score,
            ))
    return pd.DataFrame(rows)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--vehicles", type=int, default=3000)
    ap.add_argument("--signal", type=float, default=1.0)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--out", default="data/snapshots.csv")
    a = ap.parse_args()
    df = simulate(a.vehicles, signal=a.signal, seed=a.seed)
    os.makedirs(os.path.dirname(a.out) or ".", exist_ok=True)
    df.to_csv(a.out, index=False)
    meta = dict(vehicles=a.vehicles, signal=a.signal, seed=a.seed, snapshots=len(df), lapse_rate=round(float(df.lapsed.mean()), 4))
    json.dump(meta, open(a.out.replace(".csv", "_meta.json"), "w"), indent=2)
    print(meta)
