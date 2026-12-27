"""
PUCTrack Phase 2 - train and evaluate lapse-risk models against the Phase 1 baseline.

Compared methods (all rank vehicles by risk of letting the PUC lapse):
  ecoscore   Phase 1 rule-based EcoScore (risk = 100 - score)         <- the baseline to beat
  last_late  heuristic: days late at the previous renewal
  logreg     logistic regression (standardised features)
  rf         random forest
  hgb        histogram gradient boosting

Protocol (so results can be trusted):
  * splits are by VEHICLE (all snapshots of a vehicle stay on one side) -> no identity leakage
  * 56 % train / 14 % validation / 30 % test; the decision threshold is chosen on validation only
  * the whole procedure is repeated over several random splits; mean +- SD are reported
  * paired Wilcoxon signed-rank tests vs the baseline, Holm-corrected across comparisons
  * a NULL experiment (signal = 0, behaviour is pure noise) must give AUC ~ 0.5 for everyone
  * a SENSITIVITY sweep shows how results depend on the simulator's signal strength

Run:  python simulate.py            (creates data/snapshots.csv)
      python train_eval.py          (creates results/*, models/risk_model.joblib)
"""
import argparse
import json
import os
import time
import warnings

import joblib
import matplotlib
import numpy as np
import pandas as pd
from scipy.stats import wilcoxon
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.inspection import permutation_importance
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (average_precision_score, brier_score_loss, f1_score, precision_score, recall_score,
                             roc_auc_score, roc_curve)
from sklearn.model_selection import GroupShuffleSplit
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from simulate import simulate

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

warnings.filterwarnings("ignore")
FEATURES = ["age_years", "is_bike", "is_commercial", "days_to_expiry", "n_prior_renewals", "mean_days_late",
            "late_fraction", "max_days_late", "last_days_late", "fines_total", "fines_unpaid", "fines_last_90d",
            "mean_days_to_pay"]
LABELS = {"ecoscore": "Phase 1 EcoScore (baseline)", "last_late": "Late-last-time rule", "logreg": "Logistic regression",
          "rf": "Random forest", "hgb": "Gradient boosting"}
HERE = os.path.dirname(os.path.abspath(__file__))


def make_model(name, seed):
    if name == "logreg":
        return make_pipeline(StandardScaler(), LogisticRegression(max_iter=1000))
    if name == "rf":
        return RandomForestClassifier(n_estimators=80, min_samples_leaf=30, n_jobs=1, random_state=seed)
    if name == "hgb":
        return HistGradientBoostingClassifier(max_depth=4, learning_rate=0.08, max_iter=150, random_state=seed)
    raise ValueError(name)


def best_threshold(y, risk):
    cands = np.unique(np.quantile(risk, np.linspace(0.05, 0.95, 91)))
    f1s = [f1_score(y, risk >= c, zero_division=0) for c in cands]
    return cands[int(np.argmax(f1s))]


def precision_at(y, risk, frac):
    k = max(1, int(len(y) * frac))
    idx = np.argsort(-risk, kind="stable")[:k]
    return float(np.mean(np.asarray(y)[idx]))


def metrics(y, risk, thr, proba=False):
    out = dict(roc_auc=roc_auc_score(y, risk), pr_auc=average_precision_score(y, risk),
               p_at_10=precision_at(y, risk, 0.10), p_at_20=precision_at(y, risk, 0.20),
               precision=precision_score(y, risk >= thr, zero_division=0), recall=recall_score(y, risk >= thr, zero_division=0),
               f1=f1_score(y, risk >= thr, zero_division=0))
    if proba:
        out["brier"] = brier_score_loss(y, risk)
    return out


def split(df, seed):
    g = GroupShuffleSplit(n_splits=1, test_size=0.30, random_state=seed)
    tr_idx, te_idx = next(g.split(df, groups=df.vehicle_id))
    tr, te = df.iloc[tr_idx], df.iloc[te_idx]
    g2 = GroupShuffleSplit(n_splits=1, test_size=0.20, random_state=seed + 1000)
    a, b = next(g2.split(tr, groups=tr.vehicle_id))
    return tr.iloc[a], tr.iloc[b], te        # train, validation, test


def run_once(df, seed, methods):
    tr, va, te = split(df, seed)
    res, risks = {}, {}
    for m in methods:
        if m == "ecoscore":
            rv, rt, proba = (100 - va.ecoscore).values, (100 - te.ecoscore).values, False
        elif m == "last_late":
            rv, rt, proba = va.last_days_late.values, te.last_days_late.values, False
        else:
            mod = make_model(m, seed).fit(tr[FEATURES], tr.lapsed)
            rv, rt, proba = mod.predict_proba(va[FEATURES])[:, 1], mod.predict_proba(te[FEATURES])[:, 1], True
        thr = best_threshold(va.lapsed.values, rv)
        res[m] = metrics(te.lapsed.values, rt, thr, proba)
        risks[m] = rt
    return res, risks, te


def holm(pvals):
    order = np.argsort(pvals)
    adj = np.empty(len(pvals))
    run = 0.0
    for rank, i in enumerate(order):
        run = max(run, (len(pvals) - rank) * pvals[i])
        adj[i] = min(1.0, run)
    return adj


def summarise(all_runs, methods):
    rows = []
    for m in methods:
        d = {k: [r[m][k] for r in all_runs] for k in all_runs[0][m]}
        rows.append(dict(method=m, **{f"{k}_mean": float(np.mean(v)) for k, v in d.items()}, **{f"{k}_sd": float(np.std(v, ddof=1)) for k, v in d.items()}))
    return pd.DataFrame(rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--vehicles", type=int, default=3000)
    ap.add_argument("--repeats", type=int, default=30)
    ap.add_argument("--sweep-repeats", type=int, default=6)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--skip-sweep", action="store_true")
    a = ap.parse_args()
    t0 = time.time()
    os.makedirs(f"{HERE}/results", exist_ok=True)
    os.makedirs(f"{HERE}/models", exist_ok=True)

    df = pd.read_csv(f"{HERE}/data/snapshots.csv")
    methods = ["ecoscore", "last_late", "logreg", "rf", "hgb"]
    print(f"dataset: {len(df)} snapshots, {df.vehicle_id.nunique()} vehicles, lapse rate {df.lapsed.mean():.3f}")

    # ---------------- main experiment ----------------
    runs, first = [], None
    for r in range(a.repeats):
        res, risks, te = run_once(df, a.seed + r, methods)
        runs.append(res)
        if r == 0:
            first = (risks, te.lapsed.values)
        if (r + 1) % 5 == 0:
            print(f"  split {r + 1}/{a.repeats} done ({time.time() - t0:.0f}s)")
    summ = summarise(runs, methods)
    summ.to_csv(f"{HERE}/results/summary.csv", index=False)

    # paired tests vs baseline
    tests = []
    for metric in ["roc_auc", "pr_auc", "p_at_10"]:
        base = np.array([r["ecoscore"][metric] for r in runs])
        for m in ["last_late", "logreg", "rf", "hgb"]:
            x = np.array([r[m][metric] for r in runs])
            p = wilcoxon(x, base).pvalue if np.any(x != base) else 1.0
            tests.append(dict(metric=metric, method=m, mean_diff=float(np.mean(x - base)), p=float(p), wins=int(np.sum(x > base)), n=len(x)))
    adj = holm(np.array([t["p"] for t in tests]))
    for t, p in zip(tests, adj):
        t["p_holm"] = float(p)
    pd.DataFrame(tests).to_csv(f"{HERE}/results/paired_tests.csv", index=False)

    # ---------------- null experiment (signal = 0) ----------------
    null_df = simulate(a.vehicles, signal=0.0, seed=a.seed + 7)
    null_runs = [run_once(null_df, a.seed + r, ["ecoscore", "logreg", "hgb"])[0] for r in range(min(10, a.repeats))]
    null = summarise(null_runs, ["ecoscore", "logreg", "hgb"])
    null.to_csv(f"{HERE}/results/null_experiment.csv", index=False)
    print(f"null experiment done ({time.time() - t0:.0f}s)")

    # ---------------- sensitivity sweep ----------------
    sweep = []
    if not a.skip_sweep:
        for sig in [0.0, 0.25, 0.5, 1.0, 1.5]:
            d = simulate(a.vehicles, signal=sig, seed=a.seed + 11)
            rr = [run_once(d, a.seed + r, ["ecoscore", "logreg", "hgb"])[0] for r in range(a.sweep_repeats)]
            for m in ["ecoscore", "logreg", "hgb"]:
                v = [x[m]["roc_auc"] for x in rr]
                sweep.append(dict(signal=sig, method=m, auc_mean=float(np.mean(v)), auc_sd=float(np.std(v, ddof=1)), lapse_rate=float(d.lapsed.mean())))
            print(f"  sweep signal={sig} done ({time.time() - t0:.0f}s)")
        pd.DataFrame(sweep).to_csv(f"{HERE}/results/sensitivity.csv", index=False)

    # ---------------- final model + importance ----------------
    tr, va, te = split(df, a.seed)
    imp_model = make_model("hgb", a.seed).fit(tr[FEATURES], tr.lapsed)
    pi = permutation_importance(imp_model, te[FEATURES], te.lapsed, scoring="roc_auc", n_repeats=5, random_state=a.seed)
    imp = pd.DataFrame(dict(feature=FEATURES, importance=pi.importances_mean, sd=pi.importances_std)).sort_values("importance", ascending=False)
    imp.to_csv(f"{HERE}/results/feature_importance.csv", index=False)
    summary_main = {m: {k: round(float(summ.loc[summ.method == m, k + "_mean"].iloc[0]), 4) for k in ["roc_auc", "pr_auc", "p_at_10"]} for m in methods}
    from export_model import export          # saves the deployable model incl. Low/Medium/High cut-offs
    export(a.seed, quiet=True)

    # ---------------- figures (greyscale for black-ink printing) ----------------
    plt.rcParams.update({"font.family": "DejaVu Serif", "font.size": 9, "axes.spines.top": False, "axes.spines.right": False})
    shades = {"ecoscore": "#FFFFFF", "last_late": "#DDDDDD", "logreg": "#AAAAAA", "rf": "#777777", "hgb": "#222222"}
    hatches = {"ecoscore": "//", "last_late": "..", "logreg": "", "rf": "", "hgb": ""}
    fig, ax = plt.subplots(1, 3, figsize=(7.4, 3.0))
    for axi, (metric, title) in zip(ax, [("roc_auc", "ROC-AUC"), ("pr_auc", "PR-AUC"), ("p_at_10", "Precision in top 10 %")]):
        for i, m in enumerate(methods):
            axi.bar(i, summ.loc[summ.method == m, metric + "_mean"].iloc[0], yerr=summ.loc[summ.method == m, metric + "_sd"].iloc[0], color=shades[m],
                    edgecolor="black", hatch=hatches[m], capsize=3, linewidth=0.8)
        axi.set_xticks(range(len(methods)))
        axi.set_xticklabels(["EcoScore", "Late-last", "LogReg", "RF", "GB"], rotation=30, ha="right", fontsize=8)
        axi.set_title(title, fontsize=9.5, fontweight="bold")
        axi.set_ylim(0, 1)
        axi.grid(axis="y", alpha=0.3)
    plt.tight_layout()
    plt.savefig(f"{HERE}/results/fig_metrics.png", dpi=220)
    plt.close()

    risks, y = first
    fig, ax = plt.subplots(figsize=(4.2, 3.6))
    styles = {"ecoscore": ("-", "#888888"), "last_late": (":", "#555555"), "logreg": ("-.", "#333333"), "rf": ("--", "#111111"), "hgb": ("-", "#000000")}
    for m in methods:
        f, t, _ = roc_curve(y, risks[m])
        ax.plot(f, t, linestyle=styles[m][0], color=styles[m][1], lw=1.8 if m in ("hgb", "ecoscore") else 1.2, label=f"{LABELS[m]} ({roc_auc_score(y, risks[m]):.3f})")
    ax.plot([0, 1], [0, 1], color="#BBBBBB", lw=0.8)
    ax.set_xlabel("False positive rate")
    ax.set_ylabel("True positive rate")
    ax.legend(fontsize=7, frameon=False, loc="lower right")
    ax.grid(alpha=0.3)
    plt.tight_layout()
    plt.savefig(f"{HERE}/results/fig_roc.png", dpi=220)
    plt.close()

    if sweep:
        sw = pd.DataFrame(sweep)
        fig, ax = plt.subplots(figsize=(4.4, 3.2))
        for m, (mk, ls) in {"ecoscore": ("o", ":"), "logreg": ("s", "--"), "hgb": ("^", "-")}.items():
            d = sw[sw.method == m]
            ax.errorbar(d.signal, d.auc_mean, yerr=d.auc_sd, marker=mk, linestyle=ls, color="black", capsize=3, label=LABELS[m], markerfacecolor="white" if m == "ecoscore" else "black")
        ax.axhline(0.5, color="#999999", lw=0.8)
        ax.set_xlabel("Signal strength of the simulator")
        ax.set_ylabel("ROC-AUC (test)")
        ax.set_ylim(0.4, 1.0)
        ax.legend(fontsize=7.5, frameon=False)
        ax.grid(alpha=0.3)
        plt.tight_layout()
        plt.savefig(f"{HERE}/results/fig_sensitivity.png", dpi=220)
        plt.close()

    top = imp.head(8).iloc[::-1]
    fig, ax = plt.subplots(figsize=(4.4, 3.0))
    ax.barh(top.feature, top.importance, xerr=top.sd, color="#555555", edgecolor="black", capsize=2)
    ax.set_xlabel("Drop in ROC-AUC when the feature is shuffled")
    ax.grid(axis="x", alpha=0.3)
    plt.tight_layout()
    plt.savefig(f"{HERE}/results/fig_importance.png", dpi=220)
    plt.close()

    json.dump(dict(vehicles=a.vehicles, snapshots=len(df), lapse_rate=float(df.lapsed.mean()), repeats=a.repeats, sweep_repeats=a.sweep_repeats,
                   seconds=round(time.time() - t0, 1)), open(f"{HERE}/results/run_info.json", "w"), indent=2)
    print(summ[["method", "roc_auc_mean", "roc_auc_sd", "pr_auc_mean", "p_at_10_mean"]].round(3).to_string(index=False))
    print(f"finished in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
