export type EventStatus =
  | "NEW_EVENT"
  | "UPDATED_EVENT"
  | "UNCHANGED_EVENT"
  | "RESOLVED_FROM_SCREENING"
  | "DATA_UNAVAILABLE";

export type DataQualityStatus = "VALID" | "WARNING" | "INSUFFICIENT";

export type ScreeningStatus =
  | "LOW"
  | "MEDIUM"
  | "HIGH"
  | "INSUFFICIENT DATA"
  | "UNCLASSIFIED";

export type NotificationStatus =
  | "NOT_PREPARED"
  | "PENDING_APPROVAL"
  | "APPROVED_READY"
  | "SENT"
  | "FAILED"
  | "REJECTED";

export interface CelesTrakGP {
  OBJECT_NAME: string;
  OBJECT_ID: string;
  EPOCH: string;
  MEAN_MOTION: number;
  ECCENTRICITY: number;
  INCLINATION: number;
  RA_OF_ASC_NODE: number;
  ARG_OF_PERICENTER: number;
  MEAN_ANOMALY: number;
  EPHEMERIS_TYPE: number;
  CLASSIFICATION_TYPE: string;
  NORAD_CAT_ID: number;
  ELEMENT_SET_NO: number;
  REV_AT_EPOCH: number;
  BSTAR: number;
  MEAN_MOTION_DOT: number;
  MEAN_MOTION_DDOT: number;
}

export interface OrbitalDataRecord {
  norad_id: string;
  name: string;
  object_id: string;
  epoch: string;
  source: string;
  fetched_at: string;
  gp: CelesTrakGP;
  from_cache: boolean;
}

export interface OrbitalValidationResult {
  valid: boolean;
  status: DataQualityStatus;
  norad_id: string;
  name: string;
  epoch: string | null;
  age_hours: number | null;
  source: string;
  warnings: string[];
  errors: string[];
  apogee_km: number | null;
  perigee_km: number | null;
  period_min: number | null;
}

export interface PropagatedPoint {
  timestamp_utc: string;
  offset_min: number;
  eci_km: { x: number; y: number; z: number };
  velocity_km_s: { vx: number; vy: number; vz: number };
  speed_km_s: number;
  geodetic: { lat_deg: number; lon_deg: number; alt_km: number };
}

export interface OrbitGuardReportJSON {
  success: boolean;
  event_id: string | null;
  event_status: EventStatus;
  satellites: Array<{
    name: string;
    norad_id: string;
  }>;
  conjunction: {
    miss_distance_km: number | null;
    tca_utc: string | null;
    relative_velocity_km_s: number | null;
    collision_probability: number | null;
  };
  data_quality: {
    status: DataQualityStatus;
    source: string | null;
    epoch: string | null;
    warnings: string[];
  };
  screening: {
    status: ScreeningStatus;
    criteria_version: string | null;
    reason: string | null;
  };
  historical_analysis: {
    available: boolean;
    summary: string | null;
    matched_records?: HistoricalReferenceRecord[];
    limitations?: string[];
  };
  ml_analysis: {
    available: boolean;
    model_name: string | null;
    model_score: number | null;
    limitations: string[];
  };
  ai_explanation: string | null;
  uncertainty_and_limitations: string[];
  human_review_required: boolean;
  notification: {
    status: NotificationStatus;
    approval_required: boolean;
  };
}

export interface HistoricalReferenceRecord {
  record_id: string;
  dataset: "ESA Kelvins Collision Avoidance Challenge" | "SOCRATES Historical Reference";
  regime: string;
  typical_miss_km: number;
  typical_rel_vel_km_s: number;
  notes: string;
  license_note: string;
}

export interface ConjunctionCandidate {
  event_id: string;
  primary_norad_id: string;
  primary_name: string;
  secondary_norad_id: string;
  secondary_name: string;
  miss_distance_km: number;
  tca_utc: string;
  relative_velocity_km_s: number;
  primary_geodetic_at_tca: { lat_deg: number; lon_deg: number; alt_km: number };
  secondary_geodetic_at_tca: { lat_deg: number; lon_deg: number; alt_km: number };
  primary_eci_at_tca: { x: number; y: number; z: number };
  secondary_eci_at_tca: { x: number; y: number; z: number };
  separation_series: Array<{
    timestamp_utc: string;
    offset_hours: number;
    distance_km: number;
    relative_velocity_km_s: number;
  }>;
  report: OrbitGuardReportJSON;
  change_summary: string | null;
}

export interface WatchlistItem {
  norad_id: string;
  name: string;
  object_id: string | null;
  category: string;
  added_at: string;
  last_screened_at: string | null;
  notes: string | null;
}

export interface ScreeningPolicy {
  criteria_version: string;
  enabled: boolean;
  high_miss_km: number;
  medium_miss_km: number;
  max_tle_age_hours: number;
  warning_tle_age_hours: number;
  updated_at: string;
}

export interface EmailAlertRecord {
  alert_id: string;
  event_id: string;
  recipient_email: string;
  subject: string;
  body: string;
  approval_status: "PENDING_APPROVAL" | "APPROVED" | "REJECTED";
  delivery_status: "NOT_SENT" | "SENT" | "FAILED";
  delivery_error: string | null;
  created_at: string;
  approved_at: string | null;
  sent_at: string | null;
}

export interface SavedEventRecord {
  event_id: string;
  primary_norad_id: string;
  primary_name: string;
  secondary_norad_id: string;
  secondary_name: string;
  event_status: EventStatus;
  miss_distance_km: number | null;
  tca_utc: string | null;
  relative_velocity_km_s: number | null;
  collision_probability: number | null;
  data_quality_status: DataQualityStatus;
  screening_status: ScreeningStatus;
  criteria_version: string | null;
  screening_reason: string | null;
  ai_explanation: string | null;
  report: OrbitGuardReportJSON;
  human_review_required: boolean;
  created_at: string;
  updated_at: string;
}

export interface ToolTraceItem {
  tool: string;
  args: Record<string, unknown>;
  success: boolean;
  summary: string;
}

export interface EncounterFrame {
  timestamp_utc: string;
  offset_sec_from_tca: number;
  separation_km: number;
  relative_velocity_km_s: number;
  primary_eci_km: { x: number; y: number; z: number };
  primary_geodetic: { lat_deg: number; lon_deg: number; alt_km: number };
  secondary_eci_km: { x: number; y: number; z: number };
  secondary_geodetic: { lat_deg: number; lon_deg: number; alt_km: number };
  /** Secondary position relative to Primary in Primary's Radial-Intrack-Crosstrack (RIC) frame (km) */
  ric_offset_km: { r: number; i: number; c: number };
}

export interface ConjunctionEncounterData {
  primary_norad_id: string;
  primary_name: string;
  secondary_norad_id: string;
  secondary_name: string;
  tca_utc: string;
  tca_frame_index: number;
  miss_distance_km: number;
  relative_velocity_km_s: number;
  frames: EncounterFrame[];
}

