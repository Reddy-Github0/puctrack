# PUCTrack Phase 2 — ML lapse-risk prediction

**Task.** For a vehicle whose PUC certificate expires in 5–55 days, predict whether the owner will
let it **lapse** (renew after the expiry date). Administrators can use the ranking to decide whom to
remind or contact first. The Phase 1 rule-based EcoScore is the **baseline to beat**.

## Run it
```
cd ml
pip install -r requirements.txt
python simulate.py                 # creates data/snapshots.csv (3,000 vehicles, ~15.5k snapshots)
python train_eval.py               # 30 splits + null experiment + sensitivity sweep (~80 s)
```
Outputs: `results/summary.csv`, `paired_tests.csv`, `null_experiment.csv`, `sensitivity.csv`,
`feature_importance.csv`, four figures, and `models/risk_model.joblib` (gradient boosting).

## IMPORTANT: the data are synthetic
No real fleet data exists, so `simulate.py` generates certificate / fine / payment histories that mimic what
the Phase 1 database stores. The central assumption (stated, **not proven**) is that each owner has a
hidden diligence level that influences late renewals, fine payment delay and fine counts.
Therefore the results show that **the pipeline works and that history-based models can beat the
rule-based score when such a relationship exists** — they do **not** show how well the model would work on
real owners. Real validation needs real RTO data.

## Safeguards built in
* **No leakage:** every feature uses only events before the snapshot date.
* **Group splits:** all snapshots of a vehicle stay on one side of the train/validation/test split.
* **Threshold chosen on validation only;** metrics reported on the untouched test set.
* **30 repeated splits,** mean ± SD, paired Wilcoxon tests vs the baseline with Holm correction.
* **Null experiment** (signal = 0, behaviour is pure noise): every method gives AUC ≈ 0.50, so the
  pipeline does not invent signal.
* **Sensitivity sweep:** the advantage over the baseline grows with the simulator's signal strength.

## Features (all available from the Phase 1 database)
age (needs `vehicles.manufacture_year`, added in the integration step), vehicle type, days to expiry,
number of prior renewals, mean / max / last days late, late-renewal fraction, fines total / unpaid /
last 90 days, mean days to pay a fine.

## Integration (done)
* `service.py` — Flask prediction service (`POST /predict`, `GET /health`) on port 8000.
* `export_model.py` — trains the final model and stores the Low / Medium / High cut-offs.
* Node API: `GET /api/vehicles/:id/risk` (owner or admin) and `GET /api/admin/risk?ids=...` (admin).
  Features are built from PostgreSQL with the same definitions as the simulator (`server/utils/riskFeatures.js`).
  Risk is shown only for certificates expiring in 0-60 days (the range the model was trained on); other vehicles
  show "Not due yet" or "Already expired". If the service is down, the EcoScore rule answers and says so.
* Dashboards: Lapse-risk column (admin) and Renewal-risk card with plain-language reasons (owner).
* Tests: 10 new API tests (access control, behaviour, fallback, no raw-feature leak).

## Next milestones
1. Evaluate on real data if the RTO / guide can provide any (the simulated results do not transfer automatically).
2. Calibration check, and a second prediction target (e.g. unpaid-fine risk).
3. Phase 2 report, presentation and research paper.
