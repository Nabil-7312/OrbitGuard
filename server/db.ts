import Database from "better-sqlite3";
import path from "path";
import fs from "fs";
import type {
  EmailAlertRecord,
  EventStatus,
  OrbitGuardReportJSON,
  SavedEventRecord,
  ScreeningPolicy,
  WatchlistItem,
} from "../src/types/orbitguard.ts";

const dataDir = path.resolve(process.cwd(), ".orbitguard-data");
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, "orbitguard.db");
export const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS watchlist (
    norad_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    object_id TEXT,
    category TEXT NOT NULL DEFAULT 'General',
    added_at TEXT NOT NULL,
    last_screened_at TEXT,
    notes TEXT
  );

  CREATE TABLE IF NOT EXISTS gp_cache (
    norad_id TEXT PRIMARY KEY,
    object_name TEXT NOT NULL,
    object_id TEXT NOT NULL,
    epoch TEXT NOT NULL,
    raw_json TEXT NOT NULL,
    source TEXT NOT NULL,
    pool_group TEXT,
    fetched_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pool_sync (
    pool_group TEXT PRIMARY KEY,
    fetched_at TEXT NOT NULL,
    record_count INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS screening_policy (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    criteria_version TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    high_miss_km REAL NOT NULL DEFAULT 2.0,
    medium_miss_km REAL NOT NULL DEFAULT 10.0,
    max_tle_age_hours REAL NOT NULL DEFAULT 72.0,
    warning_tle_age_hours REAL NOT NULL DEFAULT 36.0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS conjunction_events (
    event_id TEXT PRIMARY KEY,
    primary_norad_id TEXT NOT NULL,
    primary_name TEXT NOT NULL,
    secondary_norad_id TEXT NOT NULL,
    secondary_name TEXT NOT NULL,
    event_status TEXT NOT NULL,
    miss_distance_km REAL,
    tca_utc TEXT,
    relative_velocity_km_s REAL,
    collision_probability REAL,
    data_quality_status TEXT NOT NULL,
    screening_status TEXT NOT NULL,
    criteria_version TEXT,
    screening_reason TEXT,
    ai_explanation TEXT,
    report_json TEXT NOT NULL,
    human_review_required INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS event_history_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL,
    primary_norad_id TEXT NOT NULL,
    secondary_norad_id TEXT NOT NULL,
    miss_distance_km REAL,
    tca_utc TEXT,
    relative_velocity_km_s REAL,
    screening_status TEXT NOT NULL,
    data_epoch TEXT,
    recorded_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS email_alerts (
    alert_id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL,
    recipient_email TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    approval_status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    delivery_status TEXT NOT NULL DEFAULT 'NOT_SENT',
    delivery_error TEXT,
    created_at TEXT NOT NULL,
    approved_at TEXT,
    sent_at TEXT
  );

  CREATE TABLE IF NOT EXISTS operation_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operation TEXT NOT NULL,
    detail TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

// Seed default screening policy if not present
const existingPolicy = db
  .prepare("SELECT id FROM screening_policy WHERE id = 1")
  .get();
if (!existingPolicy) {
  db.prepare(
    `INSERT INTO screening_policy (id, criteria_version, enabled, high_miss_km, medium_miss_km, max_tle_age_hours, warning_tle_age_hours, updated_at)
     VALUES (1, 'OG-SCREEN-1.0', 1, 2.0, 10.0, 72.0, 36.0, ?)`
  ).run(new Date().toISOString());
}

// Seed initial monitored watchlist entries (real NORAD catalog IDs only; orbital data is always fetched live)
const watchlistCount = db
  .prepare("SELECT COUNT(*) as count FROM watchlist")
  .get() as { count: number };
if (watchlistCount.count === 0) {
  const now = new Date().toISOString();
  const insertWatch = db.prepare(
    `INSERT INTO watchlist (norad_id, name, object_id, category, added_at, notes)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  insertWatch.run(
    "25544",
    "ISS (ZARYA)",
    "1998-067A",
    "Crewed Station",
    now,
    "Primary LEO crewed research station"
  );
  insertWatch.run(
    "48274",
    "CSS (TIANHE)",
    "2021-035A",
    "Crewed Station",
    now,
    "Tiangong space station core module"
  );
  insertWatch.run(
    "20580",
    "HST",
    "1990-037B",
    "Science Observatory",
    now,
    "Hubble Space Telescope (LEO ~530 km)"
  );
  insertWatch.run(
    "40697",
    "SENTINEL-2A",
    "2015-028A",
    "Earth Observation",
    now,
    "Copernicus sun-synchronous optical mission"
  );
}

export function logOperation(
  operation: string,
  detail: string,
  status: "OK" | "WARN" | "ERROR"
): void {
  db.prepare(
    `INSERT INTO operation_logs (operation, detail, status, created_at) VALUES (?, ?, ?, ?)`
  ).run(operation, detail, status, new Date().toISOString());
}

export function getWatchlist(): WatchlistItem[] {
  return db
    .prepare(
      `SELECT norad_id, name, object_id, category, added_at, last_screened_at, notes
       FROM watchlist ORDER BY added_at DESC`
    )
    .all() as WatchlistItem[];
}

export function upsertWatchlistItem(item: {
  norad_id: string;
  name: string;
  object_id?: string | null;
  category?: string;
  notes?: string | null;
}): WatchlistItem {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO watchlist (norad_id, name, object_id, category, added_at, notes)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(norad_id) DO UPDATE SET
       name = excluded.name,
       object_id = COALESCE(excluded.object_id, watchlist.object_id),
       category = COALESCE(excluded.category, watchlist.category),
       notes = COALESCE(excluded.notes, watchlist.notes)`
  ).run(
    item.norad_id,
    item.name,
    item.object_id ?? null,
    item.category ?? "Monitored",
    now,
    item.notes ?? null
  );
  return db
    .prepare(`SELECT * FROM watchlist WHERE norad_id = ?`)
    .get(item.norad_id) as WatchlistItem;
}

export function removeWatchlistItem(noradId: string): boolean {
  const info = db
    .prepare(`DELETE FROM watchlist WHERE norad_id = ?`)
    .run(noradId);
  return info.changes > 0;
}

export function markWatchlistScreened(noradId: string): void {
  db.prepare(`UPDATE watchlist SET last_screened_at = ? WHERE norad_id = ?`).run(
    new Date().toISOString(),
    noradId
  );
}

export function getScreeningPolicy(): ScreeningPolicy {
  const row = db
    .prepare(`SELECT * FROM screening_policy WHERE id = 1`)
    .get() as {
    criteria_version: string;
    enabled: number;
    high_miss_km: number;
    medium_miss_km: number;
    max_tle_age_hours: number;
    warning_tle_age_hours: number;
    updated_at: string;
  };
  return {
    criteria_version: row.criteria_version,
    enabled: row.enabled === 1,
    high_miss_km: row.high_miss_km,
    medium_miss_km: row.medium_miss_km,
    max_tle_age_hours: row.max_tle_age_hours,
    warning_tle_age_hours: row.warning_tle_age_hours,
    updated_at: row.updated_at,
  };
}

export function updateScreeningPolicy(patch: {
  enabled?: boolean;
  high_miss_km?: number;
  medium_miss_km?: number;
  max_tle_age_hours?: number;
  warning_tle_age_hours?: number;
}): ScreeningPolicy {
  const current = getScreeningPolicy();
  const next: ScreeningPolicy = {
    criteria_version: current.criteria_version,
    enabled: patch.enabled ?? current.enabled,
    high_miss_km:
      typeof patch.high_miss_km === "number" && patch.high_miss_km > 0
        ? patch.high_miss_km
        : current.high_miss_km,
    medium_miss_km:
      typeof patch.medium_miss_km === "number" && patch.medium_miss_km > 0
        ? patch.medium_miss_km
        : current.medium_miss_km,
    max_tle_age_hours:
      typeof patch.max_tle_age_hours === "number" && patch.max_tle_age_hours > 0
        ? patch.max_tle_age_hours
        : current.max_tle_age_hours,
    warning_tle_age_hours:
      typeof patch.warning_tle_age_hours === "number" &&
      patch.warning_tle_age_hours > 0
        ? patch.warning_tle_age_hours
        : current.warning_tle_age_hours,
    updated_at: new Date().toISOString(),
  };

  db.prepare(
    `UPDATE screening_policy
     SET enabled = ?, high_miss_km = ?, medium_miss_km = ?, max_tle_age_hours = ?, warning_tle_age_hours = ?, updated_at = ?
     WHERE id = 1`
  ).run(
    next.enabled ? 1 : 0,
    next.high_miss_km,
    next.medium_miss_km,
    next.max_tle_age_hours,
    next.warning_tle_age_hours,
    next.updated_at
  );

  return getScreeningPolicy();
}

export function getLatestEventForPair(
  primaryNoradId: string,
  secondaryNoradId: string
): SavedEventRecord | null {
  const row = db
    .prepare(
      `SELECT * FROM conjunction_events
       WHERE (primary_norad_id = ? AND secondary_norad_id = ?)
          OR (primary_norad_id = ? AND secondary_norad_id = ?)
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(
      primaryNoradId,
      secondaryNoradId,
      secondaryNoradId,
      primaryNoradId
    ) as Record<string, unknown> | undefined;
  if (!row) return null;
  return mapRowToSavedEvent(row);
}

export function saveConjunctionEvent(report: OrbitGuardReportJSON): SavedEventRecord {
  const now = new Date().toISOString();
  const satA = report.satellites[0] ?? { name: "Unknown A", norad_id: "0" };
  const satB = report.satellites[1] ?? { name: "Unknown B", norad_id: "0" };
  const eventId =
    report.event_id ??
    `EVT-${satA.norad_id}-${satB.norad_id}-${now.slice(0, 10).replace(/-/g, "")}`;

  const normalizedReport: OrbitGuardReportJSON = {
    ...report,
    event_id: eventId,
  };

  db.prepare(
    `INSERT INTO conjunction_events (
       event_id, primary_norad_id, primary_name, secondary_norad_id, secondary_name,
       event_status, miss_distance_km, tca_utc, relative_velocity_km_s, collision_probability,
       data_quality_status, screening_status, criteria_version, screening_reason,
       ai_explanation, report_json, human_review_required, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(event_id) DO UPDATE SET
       event_status = excluded.event_status,
       miss_distance_km = excluded.miss_distance_km,
       tca_utc = excluded.tca_utc,
       relative_velocity_km_s = excluded.relative_velocity_km_s,
       collision_probability = excluded.collision_probability,
       data_quality_status = excluded.data_quality_status,
       screening_status = excluded.screening_status,
       criteria_version = excluded.criteria_version,
       screening_reason = excluded.screening_reason,
       ai_explanation = COALESCE(excluded.ai_explanation, conjunction_events.ai_explanation),
       report_json = excluded.report_json,
       human_review_required = excluded.human_review_required,
       updated_at = excluded.updated_at`
  ).run(
    eventId,
    satA.norad_id,
    satA.name,
    satB.norad_id,
    satB.name,
    normalizedReport.event_status,
    normalizedReport.conjunction.miss_distance_km,
    normalizedReport.conjunction.tca_utc,
    normalizedReport.conjunction.relative_velocity_km_s,
    normalizedReport.conjunction.collision_probability,
    normalizedReport.data_quality.status,
    normalizedReport.screening.status,
    normalizedReport.screening.criteria_version,
    normalizedReport.screening.reason,
    normalizedReport.ai_explanation,
    JSON.stringify(normalizedReport),
    normalizedReport.human_review_required ? 1 : 0,
    now,
    now
  );

  db.prepare(
    `INSERT INTO event_history_snapshots (
       event_id, primary_norad_id, secondary_norad_id, miss_distance_km,
       tca_utc, relative_velocity_km_s, screening_status, data_epoch, recorded_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    eventId,
    satA.norad_id,
    satB.norad_id,
    normalizedReport.conjunction.miss_distance_km,
    normalizedReport.conjunction.tca_utc,
    normalizedReport.conjunction.relative_velocity_km_s,
    normalizedReport.screening.status,
    normalizedReport.data_quality.epoch,
    now
  );

  return getEventById(eventId)!;
}

export function getEventById(eventId: string): SavedEventRecord | null {
  const row = db
    .prepare(`SELECT * FROM conjunction_events WHERE event_id = ?`)
    .get(eventId) as Record<string, unknown> | undefined;
  return row ? mapRowToSavedEvent(row) : null;
}

export function listSavedEvents(limit = 50): SavedEventRecord[] {
  const rows = db
    .prepare(
      `SELECT * FROM conjunction_events ORDER BY updated_at DESC LIMIT ?`
    )
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map(mapRowToSavedEvent);
}

export function getEventSnapshots(eventId: string) {
  return db
    .prepare(
      `SELECT * FROM event_history_snapshots WHERE event_id = ? ORDER BY recorded_at DESC LIMIT 20`
    )
    .all(eventId) as Array<{
    id: number;
    event_id: string;
    miss_distance_km: number | null;
    tca_utc: string | null;
    relative_velocity_km_s: number | null;
    screening_status: string;
    data_epoch: string | null;
    recorded_at: string;
  }>;
}

export function updateEventExplanation(
  eventId: string,
  explanation: string
): SavedEventRecord | null {
  const existing = getEventById(eventId);
  if (!existing) return null;
  const updatedReport: OrbitGuardReportJSON = {
    ...existing.report,
    ai_explanation: explanation,
  };
  db.prepare(
    `UPDATE conjunction_events SET ai_explanation = ?, report_json = ?, updated_at = ? WHERE event_id = ?`
  ).run(
    explanation,
    JSON.stringify(updatedReport),
    new Date().toISOString(),
    eventId
  );
  return getEventById(eventId);
}

export function updateEventNotificationStatus(
  eventId: string,
  status: OrbitGuardReportJSON["notification"]["status"]
): void {
  const existing = getEventById(eventId);
  if (!existing) return;
  const updatedReport: OrbitGuardReportJSON = {
    ...existing.report,
    notification: {
      ...existing.report.notification,
      status,
    },
  };
  db.prepare(
    `UPDATE conjunction_events SET report_json = ?, updated_at = ? WHERE event_id = ?`
  ).run(JSON.stringify(updatedReport), new Date().toISOString(), eventId);
}

export function listEmailAlerts(limit = 50): EmailAlertRecord[] {
  return db
    .prepare(`SELECT * FROM email_alerts ORDER BY created_at DESC LIMIT ?`)
    .all(limit) as EmailAlertRecord[];
}

export function getEmailAlertById(alertId: string): EmailAlertRecord | null {
  const row = db
    .prepare(`SELECT * FROM email_alerts WHERE alert_id = ?`)
    .get(alertId) as EmailAlertRecord | undefined;
  return row ?? null;
}

export function findRecentIdenticalAlert(
  eventId: string,
  recipientEmail: string
): EmailAlertRecord | null {
  const row = db
    .prepare(
      `SELECT * FROM email_alerts
       WHERE event_id = ? AND recipient_email = ? AND delivery_status = 'SENT'
       ORDER BY sent_at DESC LIMIT 1`
    )
    .get(eventId, recipientEmail) as EmailAlertRecord | undefined;
  return row ?? null;
}

function mapRowToSavedEvent(row: Record<string, unknown>): SavedEventRecord {
  const report = JSON.parse(String(row.report_json)) as OrbitGuardReportJSON;
  return {
    event_id: String(row.event_id),
    primary_norad_id: String(row.primary_norad_id),
    primary_name: String(row.primary_name),
    secondary_norad_id: String(row.secondary_norad_id),
    secondary_name: String(row.secondary_name),
    event_status: row.event_status as EventStatus,
    miss_distance_km:
      row.miss_distance_km === null ? null : Number(row.miss_distance_km),
    tca_utc: row.tca_utc === null ? null : String(row.tca_utc),
    relative_velocity_km_s:
      row.relative_velocity_km_s === null
        ? null
        : Number(row.relative_velocity_km_s),
    collision_probability:
      row.collision_probability === null
        ? null
        : Number(row.collision_probability),
    data_quality_status: row.data_quality_status as SavedEventRecord["data_quality_status"],
    screening_status: row.screening_status as SavedEventRecord["screening_status"],
    criteria_version:
      row.criteria_version === null ? null : String(row.criteria_version),
    screening_reason:
      row.screening_reason === null ? null : String(row.screening_reason),
    ai_explanation:
      row.ai_explanation === null ? null : String(row.ai_explanation),
    report,
    human_review_required: Number(row.human_review_required) === 1,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}
