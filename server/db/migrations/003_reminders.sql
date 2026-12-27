-- Phase 2: remembers which owners were reminded, so the daily sweep does not e-mail the same owner every day.
--   psql -U postgres -d puctrack -f db/migrations/003_reminders.sql
CREATE TABLE IF NOT EXISTS reminders (
  id          SERIAL PRIMARY KEY,
  vehicle_id  INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  expiry_date DATE NOT NULL,
  level       VARCHAR(10) NOT NULL,
  sent_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_reminders_vehicle ON reminders(vehicle_id, expiry_date, sent_at DESC);
