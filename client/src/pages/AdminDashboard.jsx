import React, { useCallback, useEffect, useState } from "react";
import { Car, ParkingSquare, Plus, UserPlus, History, Bell, Search, ChevronLeft, ChevronRight } from "lucide-react";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import TopBar from "../components/shared/TopBar";
import { PucStatusBadge, RiskBadge } from "../components/shared/Badges";
import IssueFineForm from "../components/admin/IssueFineForm";
import IssuePucForm from "../components/admin/IssuePucForm";
import AdminAddVehicleForm from "../components/admin/AdminAddVehicleForm";
import AnalyticsCharts from "../components/admin/AnalyticsCharts";
import AuditLogPanel from "../components/admin/AuditLogPanel";

export default function AdminDashboard() {
  const { token } = useAuth();
  const [stats, setStats] = useState(null);
  const [fleet, setFleet] = useState([]);
  const [fleetTotal, setFleetTotal] = useState(0);
  const [risks, setRisks] = useState({});
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [slots, setSlots] = useState([]);
  const [timeline, setTimeline] = useState([]);
  const [fineTarget, setFineTarget] = useState(null);
  const [pucTarget, setPucTarget] = useState(null);
  const [showAddVehicle, setShowAddVehicle] = useState(false);
  const [showAuditLog, setShowAuditLog] = useState(false);
  const [reminderStatus, setReminderStatus] = useState("");
  const [sendingReminders, setSendingReminders] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const PAGE_SIZE = 10;

  // The fleet table is paginated / searched / filtered on the SERVER, so the page
  // stays fast however many vehicles exist.
  const loadFleet = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ page, limit: PAGE_SIZE });
      if (search) qs.set("search", search);
      if (statusFilter) qs.set("status", statusFilter);
      const res = await api.get(`/vehicles?${qs.toString()}`, token);
      setFleet(res.vehicles);
      setFleetTotal(res.total);
      // Phase 2: lapse-risk for the vehicles on this page (one request; fails quietly if unavailable)
      if (res.vehicles.length) {
        api
          .get(`/admin/risk?ids=${res.vehicles.map((v) => v.id).join(",")}`, token)
          .then((r) => setRisks(r.risks))
          .catch(() => setRisks({}));
      }
    } catch (err) {
      setError(err.message);
    }
  }, [token, page, search, statusFilter]);

  const loadOverview = useCallback(async () => {
    try {
      const [statsRes, slotsRes, timelineRes] = await Promise.all([
        api.get("/admin/stats", token),
        api.get("/parking/slots", token),
        api.get("/admin/analytics/fines-timeline", token),
      ]);
      setStats(statsRes);
      setSlots(slotsRes.slots);
      setTimeline(timelineRes.timeline);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [token]);

  // after any change (fine, PUC, new vehicle) refresh everything
  const loadAll = useCallback(() => {
    loadOverview();
    loadFleet();
  }, [loadOverview, loadFleet]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    loadFleet();
  }, [loadFleet]);

  // wait 350 ms after the last keystroke before searching
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [searchInput]);

  async function sendReminders() {
    setSendingReminders(true);
    setReminderStatus("");
    try {
      const r = await api.post("/admin/notifications/send-expiry-reminders", {}, token);
      setReminderStatus(`Checked ${r.checked} vehicle(s) — sent ${r.sent}, ${r.failed} failed.`);
    } catch (err) {
      setReminderStatus(err.message);
    } finally {
      setSendingReminders(false);
    }
  }

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center text-ink-muted text-sm">Loading…</div>;
  }

  const statCards = stats
    ? [
        { label: "Registered vehicles", value: stats.total_vehicles, className: "text-slate" },
        { label: "Expiring within 14 days", value: stats.puc_expiring, className: "text-expiring" },
        { label: "Expired, unrenewed", value: stats.puc_expired, className: "text-expired" },
        { label: "Unpaid fines", value: stats.unpaid_fines, className: "text-brand" },
      ]
    : [];

  return (
    <div className="min-h-screen bg-bg">
      <div className="w-full px-6 lg:px-10 py-6">
        <TopBar />

        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <button
              onClick={sendReminders}
              disabled={sendingReminders}
              className="inline-flex items-center gap-1.5 text-xs font-medium rounded-md px-2.5 py-1.5 border border-border text-ink-muted hover:text-ink disabled:opacity-60"
            >
              <Bell size={12} /> {sendingReminders ? "Sending…" : "Send PUC expiry reminders"}
            </button>
            <button
              onClick={() => setShowAuditLog(true)}
              className="inline-flex items-center gap-1.5 text-xs font-medium rounded-md px-2.5 py-1.5 border border-border text-ink-muted hover:text-ink"
            >
              <History size={12} /> Audit log
            </button>
          </div>
          {reminderStatus && <p className="text-xs text-ink-muted">{reminderStatus}</p>}
        </div>

        {error && <p className="mb-4 text-sm text-expired bg-expired-tint rounded-md px-3 py-2">{error}</p>}

        <div className="space-y-6">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {statCards.map((s) => (
              <div key={s.label} className="rounded-xl p-4 bg-surface border border-border">
                <p className={`text-2xl font-semibold ${s.className}`}>{s.value}</p>
                <p className="mt-1 text-xs leading-snug text-ink-muted">{s.label}</p>
              </div>
            ))}
          </div>

          {stats && <AnalyticsCharts stats={stats} timeline={timeline} />}

          <div className="rounded-xl bg-surface border border-border">
            <div className="px-6 py-4 flex items-center justify-between border-b border-border">
              <div className="flex items-center gap-2">
                <Car size={16} />
                <p className="text-sm font-medium">Fleet — PUC status</p>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-muted" />
                  <input
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="Search registration or owner"
                    className="text-xs rounded-md border border-border pl-7 pr-2.5 py-1.5 w-56 outline-none focus:ring-2 focus:ring-brand"
                  />
                </div>
                <select
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setPage(1);
                  }}
                  className="text-xs rounded-md border border-border px-2.5 py-1.5 outline-none focus:ring-2 focus:ring-brand"
                >
                  <option value="">All statuses</option>
                  <option value="valid">Valid</option>
                  <option value="expiring">Expiring soon</option>
                  <option value="expired">Expired</option>
                  <option value="no_record">No PUC record</option>
                </select>
                <button
                  onClick={() => setShowAddVehicle(true)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium rounded-md px-2.5 py-1.5 bg-brand text-white"
                >
                  <UserPlus size={12} /> Add vehicle
                </button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-ink-muted">
                    <th className="text-left font-medium px-6 py-2.5">Registration</th>
                    <th className="text-left font-medium px-6 py-2.5">Owner</th>
                    <th className="text-left font-medium px-6 py-2.5">PUC status</th>
                    <th className="text-left font-medium px-6 py-2.5">Valid until</th>
                    <th className="text-left font-medium px-6 py-2.5">Unpaid fines</th>
                    <th className="text-left font-medium px-6 py-2.5">Lapse risk</th>
                    <th className="text-right font-medium px-6 py-2.5" />
                  </tr>
                </thead>
                <tbody>
                  {fleet.map((v) => (
                    <tr key={v.id} className="border-t border-border">
                      <td className="px-6 py-3 font-mono">{v.reg_number}</td>
                      <td className="px-6 py-3">{v.owner_name}</td>
                      <td className="px-6 py-3">
                        <PucStatusBadge status={v.puc_status} size="sm" />
                      </td>
                      <td className="px-6 py-3 text-ink-muted">
                        {v.expiry_date ? new Date(v.expiry_date).toLocaleDateString() : "—"}
                      </td>
                      <td className="px-6 py-3">
                        {v.unpaid_fine_count > 0 ? (
                          <span className="font-medium text-expired">{v.unpaid_fine_count}</span>
                        ) : (
                          <span className="text-ink-muted">—</span>
                        )}
                      </td>
                      <td className="px-6 py-3">
                        <RiskBadge risk={risks[v.id]} />
                      </td>
                      <td className="px-6 py-3 text-right">
                        <div className="flex items-center justify-end gap-3">
                          <button
                            onClick={() => setPucTarget(v)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate"
                          >
                            <Plus size={12} /> {v.certificate_no ? "Renew PUC" : "Issue PUC"}
                          </button>
                          <button
                            onClick={() => setFineTarget(v)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-brand"
                          >
                            <Plus size={12} /> Issue fine
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {fleet.length === 0 && (
              <p className="px-6 py-6 text-sm text-ink-muted">No vehicles match your search or filter.</p>
            )}
            <div className="px-6 py-3 flex items-center justify-between border-t border-border text-xs text-ink-muted">
              <span>
                {fleetTotal === 0
                  ? "0 vehicles"
                  : `Showing ${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, fleetTotal)} of ${fleetTotal}`}
              </span>
              <div className="flex items-center gap-2">
                <button
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                  className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 disabled:opacity-40"
                >
                  <ChevronLeft size={12} /> Prev
                </button>
                <span>
                  Page {page} of {Math.max(1, Math.ceil(fleetTotal / PAGE_SIZE))}
                </span>
                <button
                  disabled={page >= Math.ceil(fleetTotal / PAGE_SIZE)}
                  onClick={() => setPage((p) => p + 1)}
                  className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 disabled:opacity-40"
                >
                  Next <ChevronRight size={12} />
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-xl p-6 bg-surface border border-border">
            <div className="flex items-center gap-2 mb-4">
              <ParkingSquare size={16} className="text-slate" />
              <p className="text-sm font-medium">Parking — live occupancy</p>
            </div>
            <div className="grid grid-cols-4 sm:grid-cols-8 gap-2">
              {slots.map((s) => (
                <div
                  key={s.id}
                  className={`rounded-md py-2 text-center text-xs font-medium ${
                    s.status === "free" ? "bg-valid-tint text-valid" : "bg-expired-tint text-expired"
                  }`}
                >
                  {s.slot_no}
                </div>
              ))}
            </div>
          </div>
        </div>

        {fineTarget && (
          <IssueFineForm
            vehicle={fineTarget}
            onClose={() => setFineTarget(null)}
            onIssued={() => {
              setFineTarget(null);
              loadAll();
            }}
          />
        )}

        {pucTarget && (
          <IssuePucForm
            vehicle={pucTarget}
            onClose={() => setPucTarget(null)}
            onIssued={() => {
              setPucTarget(null);
              loadAll();
            }}
          />
        )}

        {showAddVehicle && (
          <AdminAddVehicleForm
            onClose={() => setShowAddVehicle(false)}
            onAdded={() => {
              setShowAddVehicle(false);
              loadAll();
            }}
          />
        )}

        {showAuditLog && <AuditLogPanel onClose={() => setShowAuditLog(false)} />}
      </div>
    </div>
  );
}
