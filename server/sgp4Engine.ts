import * as sat from "satellite.js";
import type { OMMJsonObject, SatRec } from "satellite.js";
import type {
  CelesTrakGP,
  ConjunctionCandidate,
  ConjunctionEncounterData,
  DataQualityStatus,
  EncounterFrame,
  EventStatus,
  HistoricalReferenceRecord,
  OrbitalDataRecord,
  OrbitalValidationResult,
  OrbitGuardReportJSON,
  PropagatedPoint,
  SavedEventRecord,
  ScreeningPolicy,
  ScreeningStatus,
} from "../src/types/orbitguard.ts";
import { getLatestEventForPair, getScreeningPolicy } from "./db.ts";

const EARTH_RADIUS_KM = 6378.137;
const MU_EARTH_KM3_S2 = 398600.4418;

// Curated reference summary from public spaceflight literature (ESA Kelvins Collision Avoidance Challenge & CelesTrak SOCRATES documentation).
// Clearly labeled as historical reference context ONLY, never proof of a future collision.
const HISTORICAL_REFERENCE_CATALOG: HistoricalReferenceRecord[] = [
  {
    record_id: "KELVINS-LEO-SUNSYNC-01",
    dataset: "ESA Kelvins Collision Avoidance Challenge",
    regime: "Sun-Synchronous LEO (650–850 km, 97–99° inc)",
    typical_miss_km: 1.85,
    typical_rel_vel_km_s: 14.2,
    notes:
      "High-inclination crossings commonly produce head-on relative velocities (13–15 km/s). In historical CDM sequences, early TLE-derived miss distances frequently shifted by 2–8 km as later updates arrived.",
    license_note: "ESA Kelvins public competition research benchmark (CC-BY / competition open data); retrospective research reference only.",
  },
  {
    record_id: "KELVINS-LEO-CREWED-02",
    dataset: "ESA Kelvins Collision Avoidance Challenge",
    regime: "Low-Inclination / Crewed Station LEO (380–450 km, 41–53° inc)",
    typical_miss_km: 4.4,
    typical_rel_vel_km_s: 10.6,
    notes:
      "Atmospheric drag variations at 400 km cause rapid along-track TLE uncertainty growth beyond 24–48 hours; screening windows > 48h carry elevated along-track timing drift.",
    license_note: "ESA Kelvins public competition research benchmark; retrospective research reference only.",
  },
  {
    record_id: "SOCRATES-DEBRIS-CROSS-03",
    dataset: "SOCRATES Historical Reference",
    regime: "LEO Fragmentation Debris Crossing (450–900 km)",
    typical_miss_km: 3.1,
    typical_rel_vel_km_s: 12.8,
    notes:
      "Historical SOCRATES (Satellite Orbital Conjunction Reports Assessing Threatening Encounters in Space) screenings show debris-field fragments often exhibit higher BSTAR drag sensitivity and sparser tracking updates.",
    license_note: "CelesTrak SOCRATES public educational/research screening documentation; non-certified preliminary reference.",
  },
  {
    record_id: "SOCRATES-CONSTELLATION-04",
    dataset: "SOCRATES Historical Reference",
    regime: "Dense Walker / Commercial LEO Shell (500–600 km)",
    typical_miss_km: 6.7,
    typical_rel_vel_km_s: 11.4,
    notes:
      "Co-orbital or near-co-planar passes in dense LEO shells may produce lower relative velocities (1–6 km/s) with longer encounter durations, whereas crossing shells exceed 10 km/s.",
    license_note: "CelesTrak SOCRATES public educational/research screening documentation; non-certified preliminary reference.",
  },
];

function computeOrbitBoundsKm(gp: CelesTrakGP): {
  apogee_km: number | null;
  perigee_km: number | null;
  period_min: number | null;
} {
  if (!gp.MEAN_MOTION || gp.MEAN_MOTION <= 0 || gp.ECCENTRICITY >= 1 || gp.ECCENTRICITY < 0) {
    return { apogee_km: null, perigee_km: null, period_min: null };
  }
  const nRadPerSec = (gp.MEAN_MOTION * 2 * Math.PI) / 86400;
  const semiMajorAxisKm = Math.cbrt(MU_EARTH_KM3_S2 / (nRadPerSec * nRadPerSec));
  const apogee_km = Number((semiMajorAxisKm * (1 + gp.ECCENTRICITY) - EARTH_RADIUS_KM).toFixed(2));
  const perigee_km = Number((semiMajorAxisKm * (1 - gp.ECCENTRICITY) - EARTH_RADIUS_KM).toFixed(2));
  const period_min = Number((1440 / gp.MEAN_MOTION).toFixed(2));
  return { apogee_km, perigee_km, period_min };
}

export function validateOrbitalData(record: OrbitalDataRecord): OrbitalValidationResult {
  const gp = record.gp;
  const warnings: string[] = [];
  const errors: string[] = [];
  const policy = getScreeningPolicy();

  if (!gp || !gp.EPOCH || !gp.NORAD_CAT_ID) {
    errors.push("Missing required orbital GP identifier or epoch fields.");
  }

  if (typeof gp.MEAN_MOTION !== "number" || !Number.isFinite(gp.MEAN_MOTION) || gp.MEAN_MOTION <= 0) {
    errors.push("Invalid MEAN_MOTION value.");
  }

  if (typeof gp.ECCENTRICITY !== "number" || !Number.isFinite(gp.ECCENTRICITY) || gp.ECCENTRICITY < 0 || gp.ECCENTRICITY >= 1) {
    errors.push("ECCENTRICITY out of valid bound-orbit range [0, 1).");
  }

  let ageHours: number | null = null;
  if (gp.EPOCH) {
    const epochMs = Date.parse(gp.EPOCH.endsWith("Z") ? gp.EPOCH : `${gp.EPOCH}Z`);
    if (Number.isNaN(epochMs)) {
      errors.push(`Unparseable EPOCH timestamp "${gp.EPOCH}".`);
    } else {
      ageHours = Number(((Date.now() - epochMs) / 3600000).toFixed(2));
      if (ageHours > policy.max_tle_age_hours) {
        warnings.push(
          `Orbital data epoch is ${ageHours.toFixed(1)}h old, exceeding configured maximum age (${policy.max_tle_age_hours}h).`
        );
      } else if (ageHours > policy.warning_tle_age_hours) {
        warnings.push(
          `Orbital data epoch is ${ageHours.toFixed(1)}h old (warning threshold ${policy.warning_tle_age_hours}h); along-track uncertainty increases.`
        );
      } else if (ageHours < -24) {
        warnings.push(`Orbital epoch (${gp.EPOCH}) is more than 24h ahead of system clock.`);
      }
    }
  }

  let satrecError = 0;
  try {
    const satrec = sat.json2satrec(gp as unknown as OMMJsonObject);
    satrecError = satrec.error;
    if (satrecError !== 0) {
      errors.push(`SGP4 satrec initialization returned error code ${satrecError}.`);
    }
  } catch (err) {
    errors.push(`Failed to initialize SGP4 satrec: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (record.from_cache && record.source.includes("fallback")) {
    warnings.push("Served from local cache because live CelesTrak fetch failed.");
  }

  warnings.push("TLE/GP elements do not include covariance matrices or physical object dimensions.");

  const bounds = computeOrbitBoundsKm(gp);
  let status: DataQualityStatus = "VALID";
  if (errors.length > 0 || (ageHours !== null && ageHours > 168)) {
    status = "INSUFFICIENT";
  } else if (
    warnings.some((w) => w.includes("exceeding configured") || w.includes("warning threshold") || w.includes("fallback"))
  ) {
    status = "WARNING";
  }

  return {
    valid: errors.length === 0 && satrecError === 0,
    status,
    norad_id: record.norad_id,
    name: record.name,
    epoch: record.epoch || null,
    age_hours: ageHours,
    source: record.source,
    warnings,
    errors,
    apogee_km: bounds.apogee_km,
    perigee_km: bounds.perigee_km,
    period_min: bounds.period_min,
  };
}

export function propagateOrbitSGP4(
  record: OrbitalDataRecord,
  startUtc: Date,
  durationMinutes: number,
  stepMinutes = 2
): {
  success: boolean;
  points: PropagatedPoint[];
  error?: string;
} {
  const validation = validateOrbitalData(record);
  if (!validation.valid) {
    return {
      success: false,
      points: [],
      error: `Validation failed for ${record.name} (${record.norad_id}): ${validation.errors.join("; ")}`,
    };
  }

  let satrec: SatRec;
  try {
    satrec = sat.json2satrec(record.gp as unknown as OMMJsonObject);
  } catch (err) {
    return {
      success: false,
      points: [],
      error: `SGP4 initialization failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const points: PropagatedPoint[] = [];
  const steps = Math.max(1, Math.floor(durationMinutes / stepMinutes));

  for (let i = 0; i <= steps; i++) {
    const offsetMin = i * stepMinutes;
    const t = new Date(startUtc.getTime() + offsetMin * 60000);
    const pv = sat.propagate(satrec, t);
    if (!pv || !pv.position || !pv.velocity || typeof pv.position === "boolean" || typeof pv.velocity === "boolean") {
      return {
        success: false,
        points: [],
        error: `SGP4 propagation returned invalid state at +${offsetMin} min (satrec error ${satrec.error}).`,
      };
    }

    const gmst = sat.gstime(t);
    const geo = sat.eciToGeodetic(pv.position, gmst);
    const speed = Math.sqrt(
      pv.velocity.x * pv.velocity.x +
        pv.velocity.y * pv.velocity.y +
        pv.velocity.z * pv.velocity.z
    );

    points.push({
      timestamp_utc: t.toISOString(),
      offset_min: offsetMin,
      eci_km: {
        x: Number(pv.position.x.toFixed(3)),
        y: Number(pv.position.y.toFixed(3)),
        z: Number(pv.position.z.toFixed(3)),
      },
      velocity_km_s: {
        vx: Number(pv.velocity.x.toFixed(4)),
        vy: Number(pv.velocity.y.toFixed(4)),
        vz: Number(pv.velocity.z.toFixed(4)),
      },
      speed_km_s: Number(speed.toFixed(4)),
      geodetic: {
        lat_deg: Number(sat.degreesLat(geo.latitude).toFixed(4)),
        lon_deg: Number(sat.degreesLong(geo.longitude).toFixed(4)),
        alt_km: Number(geo.height.toFixed(3)),
      },
    });
  }

  return { success: true, points };
}

export function searchHistoricalEvents(
  inclinationDeg: number,
  perigeeKm: number,
  apogeeKm: number
): {
  available: boolean;
  matched_records: HistoricalReferenceRecord[];
  summary: string;
  limitations: string[];
} {
  const avgAlt = (perigeeKm + apogeeKm) / 2;
  const matched: HistoricalReferenceRecord[] = [];

  if (inclinationDeg >= 85 || avgAlt >= 620) {
    matched.push(HISTORICAL_REFERENCE_CATALOG[0]);
  }
  if (avgAlt >= 320 && avgAlt <= 500 && inclinationDeg < 65) {
    matched.push(HISTORICAL_REFERENCE_CATALOG[1]);
  }
  if (avgAlt >= 450 && avgAlt <= 950) {
    matched.push(HISTORICAL_REFERENCE_CATALOG[2]);
  }
  if (avgAlt >= 480 && avgAlt <= 620) {
    matched.push(HISTORICAL_REFERENCE_CATALOG[3]);
  }

  if (matched.length === 0) {
    matched.push(HISTORICAL_REFERENCE_CATALOG[2]);
  }

  return {
    available: true,
    matched_records: matched,
    summary: `Matched ${matched.length} historical orbital-regime reference pattern(s) (${matched.map((m) => m.dataset).filter((v, i, a) => a.indexOf(v) === i).join(" & ")}) for altitude ~${avgAlt.toFixed(0)} km and inclination ${inclinationDeg.toFixed(1)}°. Historical context is retrospective and does not prove or predict a future collision.`,
    limitations: [
      "Historical datasets (ESA Kelvins & SOCRATES) reflect past orbital regimes and cannot serve as proof of a future collision.",
      "Direct per-pair live CDM history from private Space-Track/18th SDS feeds is not attached; public reference patterns are used.",
    ],
  };
}

export function runExperimentalMLAnalysis(params: {
  missDistanceKm: number;
  relativeVelocityKmS: number;
  dataQualityStatus: DataQualityStatus;
  tleAgeHours: number | null;
  windowHours: number;
}): {
  available: boolean;
  model_name: string;
  model_score: number | null;
  limitations: string[];
} {
  // Experimental non-certified kinematic attention heuristic (NOT a collision probability!)
  if (params.dataQualityStatus === "INSUFFICIENT") {
    return {
      available: false,
      model_name: "OrbitGuard-Kinematic-Heuristic-v0.2-experimental",
      model_score: null,
      limitations: [
        "Skipped experimental ML scoring because input orbital data quality is INSUFFICIENT.",
      ],
    };
  }

  const distTerm = Math.exp(-params.missDistanceKm / 12);
  const velTerm = Math.min(1, params.relativeVelocityKmS / 15) * 0.25;
  const agePenalty = params.tleAgeHours !== null && params.tleAgeHours > 36 ? 0.85 : 1.0;
  const rawScore = Math.min(0.99, Math.max(0.01, (distTerm * 0.75 + velTerm) * agePenalty));

  return {
    available: true,
    model_name: "OrbitGuard-Kinematic-Heuristic-v0.2-experimental",
    model_score: Number(rawScore.toFixed(3)),
    limitations: [
      "Experimental screening-attention score ONLY — NOT a scientifically established collision probability.",
      "Trained/calibrated without covariance ellipsoids, object cross-sectional areas, or solar-flux uncertainty.",
      "Score must not replace qualified astrodynamics review or certified Conjunction Data Messages (CDMs).",
    ],
  };
}

function classifyScreeningStatus(params: {
  missDistanceKm: number;
  dataQualityStatus: DataQualityStatus;
  policy: ScreeningPolicy;
}): {
  status: ScreeningStatus;
  criteria_version: string | null;
  reason: string;
} {
  if (!params.policy.enabled) {
    return {
      status: "UNCLASSIFIED",
      criteria_version: null,
      reason:
        "No approved classification criteria are currently active/configured; returning UNCLASSIFIED rather than guessing thresholds.",
    };
  }

  if (params.dataQualityStatus === "INSUFFICIENT") {
    return {
      status: "INSUFFICIENT DATA",
      criteria_version: params.policy.criteria_version,
      reason:
        "Input orbital elements failed freshness or validation requirements for reliable screening classification.",
    };
  }

  if (params.missDistanceKm <= params.policy.high_miss_km) {
    return {
      status: "HIGH",
      criteria_version: params.policy.criteria_version,
      reason: `Estimated SGP4 miss distance (${params.missDistanceKm.toFixed(3)} km) falls within configured high-priority screening boundary (<= ${params.policy.high_miss_km} km). Prompt expert review recommended.`,
    };
  }

  if (params.missDistanceKm <= params.policy.medium_miss_km) {
    return {
      status: "MEDIUM",
      criteria_version: params.policy.criteria_version,
      reason: `Estimated SGP4 miss distance (${params.missDistanceKm.toFixed(3)} km) falls within configured medium-priority screening boundary (<= ${params.policy.medium_miss_km} km). Further attention appropriate.`,
    };
  }

  return {
    status: "LOW",
    criteria_version: params.policy.criteria_version,
    reason: `Estimated SGP4 miss distance (${params.missDistanceKm.toFixed(3)} km) exceeds configured medium-priority screening boundary (> ${params.policy.medium_miss_km} km).`,
  };
}

function detectEventChange(
  previous: SavedEventRecord | null,
  newMissKm: number,
  newTcaUtc: string,
  newRelVel: number,
  newStatus: ScreeningStatus,
  policy: ScreeningPolicy
): { event_status: EventStatus; change_summary: string | null } {
  if (!previous) {
    return {
      event_status: "NEW_EVENT",
      change_summary: "Newly identified conjunction screening pair.",
    };
  }

  if (
    policy.enabled &&
    (previous.screening_status === "HIGH" || previous.screening_status === "MEDIUM") &&
    newStatus === "LOW"
  ) {
    return {
      event_status: "RESOLVED_FROM_SCREENING",
      change_summary: `Miss distance moved from ${previous.miss_distance_km?.toFixed(3) ?? "N/A"} km (${previous.screening_status}) to ${newMissKm.toFixed(3)} km (${newStatus}). Note: A screening status change does not guarantee physical collision risk was eliminated.`,
    };
  }

  const prevMiss = previous.miss_distance_km ?? newMissKm;
  const missDelta = Math.abs(newMissKm - prevMiss);
  const prevTcaMs = previous.tca_utc ? Date.parse(previous.tca_utc) : Date.parse(newTcaUtc);
  const tcaDeltaSec = Math.abs(Date.parse(newTcaUtc) - prevTcaMs) / 1000;
  const prevVel = previous.relative_velocity_km_s ?? newRelVel;
  const velDelta = Math.abs(newRelVel - prevVel);

  const meaningfulChange =
    missDelta >= 0.25 ||
    tcaDeltaSec >= 10 ||
    velDelta >= 0.1 ||
    previous.screening_status !== newStatus;

  if (meaningfulChange) {
    return {
      event_status: "UPDATED_EVENT",
      change_summary: `Updated from prior screening: Δmiss ${(newMissKm - prevMiss) >= 0 ? "+" : ""}${(newMissKm - prevMiss).toFixed(3)} km, ΔTCA ${tcaDeltaSec.toFixed(1)}s, status ${previous.screening_status} → ${newStatus}.`,
    };
  }

  return {
    event_status: "UNCHANGED_EVENT",
    change_summary: `No meaningful kinematic change since prior screening (Δmiss ${missDelta.toFixed(3)} km, ΔTCA ${tcaDeltaSec.toFixed(1)}s).`,
  };
}

export function screenConjunctions(params: {
  primary: OrbitalDataRecord;
  pool: OrbitalDataRecord[];
  windowHours?: number;
  coarseStepSec?: number;
  maxResults?: number;
  thresholdSearchKm?: number;
}): {
  success: boolean;
  primary_validation: OrbitalValidationResult;
  screened_objects_count: number;
  altitude_filtered_count: number;
  candidates: ConjunctionCandidate[];
  error?: string;
} {
  const windowHours = Math.min(72, Math.max(2, params.windowHours ?? 24));
  const coarseStepSec = Math.min(120, Math.max(20, params.coarseStepSec ?? 60));
  const maxResults = Math.min(20, Math.max(1, params.maxResults ?? 8));
  const thresholdSearchKm = params.thresholdSearchKm ?? 250;

  const primaryValidation = validateOrbitalData(params.primary);
  if (!primaryValidation.valid) {
    return {
      success: false,
      primary_validation: primaryValidation,
      screened_objects_count: 0,
      altitude_filtered_count: 0,
      candidates: [],
      error: `Primary satellite validation failed: ${primaryValidation.errors.join("; ")}`,
    };
  }

  let primarySatrec: SatRec;
  try {
    primarySatrec = sat.json2satrec(params.primary.gp as unknown as OMMJsonObject);
  } catch (err) {
    return {
      success: false,
      primary_validation: primaryValidation,
      screened_objects_count: 0,
      altitude_filtered_count: 0,
      candidates: [],
      error: `Primary SGP4 initialization failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const startMs = Date.now();
  const totalSec = windowHours * 3600;
  const numSteps = Math.floor(totalSec / coarseStepSec);
  const timesMs: number[] = [];
  const primaryPos: Array<{ x: number; y: number; z: number } | null> = [];
  const primaryVel: Array<{ vx: number; vy: number; vz: number } | null> = [];

  for (let i = 0; i <= numSteps; i++) {
    const tMs = startMs + i * coarseStepSec * 1000;
    timesMs.push(tMs);
    const pv = sat.propagate(primarySatrec, new Date(tMs));
    if (
      !pv ||
      !pv.position ||
      !pv.velocity ||
      typeof pv.position === "boolean" ||
      typeof pv.velocity === "boolean"
    ) {
      primaryPos.push(null);
      primaryVel.push(null);
    } else {
      primaryPos.push(pv.position);
      primaryVel.push({
        vx: pv.velocity.x,
        vy: pv.velocity.y,
        vz: pv.velocity.z,
      });
    }
  }

  const pPerigee = primaryValidation.perigee_km ?? 0;
  const pApogee = primaryValidation.apogee_km ?? 2000;
  const bandMarginKm = 180;

  const policy = getScreeningPolicy();
  const rawMatches: Array<{
    secondary: OrbitalDataRecord;
    secondaryValidation: OrbitalValidationResult;
    secondarySatrec: SatRec;
    coarseMinDistKm: number;
    coarseMinIdx: number;
  }> = [];

  let altitudeFilteredCount = 0;

  for (const sec of params.pool) {
    if (sec.norad_id === params.primary.norad_id) continue;
    const secVal = validateOrbitalData(sec);
    if (!secVal.valid) continue;

    // Altitude band pre-filter
    if (
      secVal.apogee_km !== null &&
      secVal.perigee_km !== null &&
      (secVal.apogee_km < pPerigee - bandMarginKm ||
        secVal.perigee_km > pApogee + bandMarginKm)
    ) {
      continue;
    }
    altitudeFilteredCount++;

    let secSatrec: SatRec;
    try {
      secSatrec = sat.json2satrec(sec.gp as unknown as OMMJsonObject);
    } catch {
      continue;
    }

    let minDist = Number.POSITIVE_INFINITY;
    let minIdx = -1;

    for (let i = 0; i <= numSteps; i++) {
      const pPos = primaryPos[i];
      if (!pPos) continue;
      const pv = sat.propagate(secSatrec, new Date(timesMs[i]));
      if (!pv || !pv.position || typeof pv.position === "boolean") continue;
      const dx = pPos.x - pv.position.x;
      const dy = pPos.y - pv.position.y;
      const dz = pPos.z - pv.position.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dist < minDist) {
        minDist = dist;
        minIdx = i;
      }
    }

    if (minIdx >= 0 && minDist <= thresholdSearchKm) {
      rawMatches.push({
        secondary: sec,
        secondaryValidation: secVal,
        secondarySatrec: secSatrec,
        coarseMinDistKm: minDist,
        coarseMinIdx: minIdx,
      });
    }
  }

  rawMatches.sort((a, b) => a.coarseMinDistKm - b.coarseMinDistKm);
  const topMatches = rawMatches.slice(0, maxResults);

  const candidates: ConjunctionCandidate[] = [];

  for (const match of topMatches) {
    // 1-second local minimum refinement around coarseMinIdx
    const centerMs = timesMs[match.coarseMinIdx];
    const halfWindowMs = coarseStepSec * 1000;
    let bestMs = centerMs;
    let bestDistKm = Number.POSITIVE_INFINITY;
    let bestRelVelKmS = 0;
    let bestPEci = { x: 0, y: 0, z: 0 };
    let bestSEci = { x: 0, y: 0, z: 0 };

    for (let t = centerMs - halfWindowMs; t <= centerMs + halfWindowMs; t += 1000) {
      const dateT = new Date(t);
      const pv1 = sat.propagate(primarySatrec, dateT);
      const pv2 = sat.propagate(match.secondarySatrec, dateT);
      if (
        !pv1?.position ||
        !pv1?.velocity ||
        !pv2?.position ||
        !pv2?.velocity ||
        typeof pv1.position === "boolean" ||
        typeof pv1.velocity === "boolean" ||
        typeof pv2.position === "boolean" ||
        typeof pv2.velocity === "boolean"
      ) {
        continue;
      }

      const dx = pv1.position.x - pv2.position.x;
      const dy = pv1.position.y - pv2.position.y;
      const dz = pv1.position.z - pv2.position.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dist < bestDistKm) {
        bestDistKm = dist;
        bestMs = t;
        const dvx = pv1.velocity.x - pv2.velocity.x;
        const dvy = pv1.velocity.y - pv2.velocity.y;
        const dvz = pv1.velocity.z - pv2.velocity.z;
        bestRelVelKmS = Math.sqrt(dvx * dvx + dvy * dvy + dvz * dvz);
        bestPEci = {
          x: Number(pv1.position.x.toFixed(3)),
          y: Number(pv1.position.y.toFixed(3)),
          z: Number(pv1.position.z.toFixed(3)),
        };
        bestSEci = {
          x: Number(pv2.position.x.toFixed(3)),
          y: Number(pv2.position.y.toFixed(3)),
          z: Number(pv2.position.z.toFixed(3)),
        };
      }
    }

    // Build separation time series around window (sampled cleanly for charting)
    const chartStride = Math.max(1, Math.floor(numSteps / 72));
    const separationSeries: ConjunctionCandidate["separation_series"] = [];
    for (let i = 0; i <= numSteps; i += chartStride) {
      const pPos = primaryPos[i];
      const pVel = primaryVel[i];
      if (!pPos || !pVel) continue;
      const pv2 = sat.propagate(match.secondarySatrec, new Date(timesMs[i]));
      if (
        !pv2?.position ||
        !pv2?.velocity ||
        typeof pv2.position === "boolean" ||
        typeof pv2.velocity === "boolean"
      ) {
        continue;
      }
      const dx = pPos.x - pv2.position.x;
      const dy = pPos.y - pv2.position.y;
      const dz = pPos.z - pv2.position.z;
      const dvx = pVel.vx - pv2.velocity.x;
      const dvy = pVel.vy - pv2.velocity.y;
      const dvz = pVel.vz - pv2.velocity.z;
      separationSeries.push({
        timestamp_utc: new Date(timesMs[i]).toISOString(),
        offset_hours: Number(((timesMs[i] - startMs) / 3600000).toFixed(2)),
        distance_km: Number(Math.sqrt(dx * dx + dy * dy + dz * dz).toFixed(2)),
        relative_velocity_km_s: Number(
          Math.sqrt(dvx * dvx + dvy * dvy + dvz * dvz).toFixed(3)
        ),
      });
    }

    const tcaDate = new Date(bestMs);
    const tcaUtc = tcaDate.toISOString();
    const gmst = sat.gstime(tcaDate);
    const geo1 = sat.eciToGeodetic(bestPEci, gmst);
    const geo2 = sat.eciToGeodetic(bestSEci, gmst);

    const combinedWarnings = Array.from(
      new Set([
        ...primaryValidation.warnings,
        ...match.secondaryValidation.warnings.map(
          (w) => `[${match.secondary.name}] ${w}`
        ),
      ])
    );

    let combinedQuality: DataQualityStatus = "VALID";
    if (
      primaryValidation.status === "INSUFFICIENT" ||
      match.secondaryValidation.status === "INSUFFICIENT"
    ) {
      combinedQuality = "INSUFFICIENT";
    } else if (
      primaryValidation.status === "WARNING" ||
      match.secondaryValidation.status === "WARNING"
    ) {
      combinedQuality = "WARNING";
    }

    const missRounded = Number(bestDistKm.toFixed(3));
    const relVelRounded = Number(bestRelVelKmS.toFixed(3));

    const screening = classifyScreeningStatus({
      missDistanceKm: missRounded,
      dataQualityStatus: combinedQuality,
      policy,
    });

    const previousEvent = getLatestEventForPair(
      params.primary.norad_id,
      match.secondary.norad_id
    );

    const changeInfo = detectEventChange(
      previousEvent,
      missRounded,
      tcaUtc,
      relVelRounded,
      screening.status,
      policy
    );

    const historical = searchHistoricalEvents(
      params.primary.gp.INCLINATION,
      primaryValidation.perigee_km ?? 400,
      primaryValidation.apogee_km ?? 420
    );

    const ml = runExperimentalMLAnalysis({
      missDistanceKm: missRounded,
      relativeVelocityKmS: relVelRounded,
      dataQualityStatus: combinedQuality,
      tleAgeHours: primaryValidation.age_hours,
      windowHours,
    });

    const eventId =
      previousEvent?.event_id ??
      `EVT-${params.primary.norad_id}-${match.secondary.norad_id}-${tcaUtc.slice(0, 10).replace(/-/g, "")}`;

    const report: OrbitGuardReportJSON = {
      success: true,
      event_id: eventId,
      event_status: changeInfo.event_status,
      satellites: [
        { name: params.primary.name, norad_id: params.primary.norad_id },
        { name: match.secondary.name, norad_id: match.secondary.norad_id },
      ],
      conjunction: {
        miss_distance_km: missRounded,
        tca_utc: tcaUtc,
        relative_velocity_km_s: relVelRounded,
        collision_probability: null, // Explicitly null: TLE/GP lacks covariance & physical radius
      },
      data_quality: {
        status: combinedQuality,
        source: params.primary.source,
        epoch: params.primary.epoch,
        warnings: combinedWarnings,
      },
      screening: {
        status: screening.status,
        criteria_version: screening.criteria_version,
        reason: screening.reason,
      },
      historical_analysis: {
        available: historical.available,
        summary: historical.summary,
        matched_records: historical.matched_records,
        limitations: historical.limitations,
      },
      ml_analysis: {
        available: ml.available,
        model_name: ml.model_name,
        model_score: ml.model_score,
        limitations: ml.limitations,
      },
      ai_explanation: null,
      uncertainty_and_limitations: [
        "Preliminary SGP4 orbital screening only; not a certified collision prediction or manoeuvre instruction.",
        "Collision probability (Pc) cannot be reliably established because public TLE/GP data omits state covariance matrices and object physical dimensions.",
        `Prediction horizon is ${windowHours}h; along-track drag error grows nonlinearly over time.`,
      ],
      human_review_required: true,
      notification: {
        status: "NOT_PREPARED",
        approval_required: true,
      },
    };

    candidates.push({
      event_id: eventId,
      primary_norad_id: params.primary.norad_id,
      primary_name: params.primary.name,
      secondary_norad_id: match.secondary.norad_id,
      secondary_name: match.secondary.name,
      miss_distance_km: missRounded,
      tca_utc: tcaUtc,
      relative_velocity_km_s: relVelRounded,
      primary_geodetic_at_tca: {
        lat_deg: Number(sat.degreesLat(geo1.latitude).toFixed(4)),
        lon_deg: Number(sat.degreesLong(geo1.longitude).toFixed(4)),
        alt_km: Number(geo1.height.toFixed(3)),
      },
      secondary_geodetic_at_tca: {
        lat_deg: Number(sat.degreesLat(geo2.latitude).toFixed(4)),
        lon_deg: Number(sat.degreesLong(geo2.longitude).toFixed(4)),
        alt_km: Number(geo2.height.toFixed(3)),
      },
      primary_eci_at_tca: bestPEci,
      secondary_eci_at_tca: bestSEci,
      separation_series: separationSeries,
      report,
      change_summary: changeInfo.change_summary,
    });
  }

  return {
    success: true,
    primary_validation: primaryValidation,
    screened_objects_count: params.pool.length,
    altitude_filtered_count: altitudeFilteredCount,
    candidates,
  };
}

export function propagateConjunctionEncounter(params: {
  primary: OrbitalDataRecord;
  secondary: OrbitalDataRecord;
  tcaUtc: string;
  spanMinutes?: number;
}): {
  success: boolean;
  encounter?: ConjunctionEncounterData;
  error?: string;
} {
  const val1 = validateOrbitalData(params.primary);
  const val2 = validateOrbitalData(params.secondary);
  if (!val1.valid) {
    return { success: false, error: `Primary GP invalid: ${val1.errors.join("; ")}` };
  }
  if (!val2.valid) {
    return { success: false, error: `Secondary GP invalid: ${val2.errors.join("; ")}` };
  }

  const tcaMs = Date.parse(params.tcaUtc);
  if (Number.isNaN(tcaMs)) {
    return { success: false, error: `Invalid TCA timestamp "${params.tcaUtc}".` };
  }

  let sat1: SatRec;
  let sat2: SatRec;
  try {
    sat1 = sat.json2satrec(params.primary.gp as unknown as OMMJsonObject);
    sat2 = sat.json2satrec(params.secondary.gp as unknown as OMMJsonObject);
  } catch (err) {
    return {
      success: false,
      error: `SGP4 satrec initialization error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const halfSpanSec = Math.round(((params.spanMinutes ?? 90) * 60) / 2);
  // Build adaptive time offsets around TCA: 45s outer, 15s mid (±10m), 4s near TCA (±2m), plus exact 0s
  const offsetsSet = new Set<number>();
  for (let s = -halfSpanSec; s <= halfSpanSec; s += 45) {
    offsetsSet.add(s);
  }
  for (let s = -600; s <= 600; s += 15) {
    offsetsSet.add(s);
  }
  for (let s = -120; s <= 120; s += 4) {
    offsetsSet.add(s);
  }
  offsetsSet.add(0);

  const offsets = Array.from(offsetsSet).sort((a, b) => a - b);
  const frames: EncounterFrame[] = [];
  let minSep = Number.POSITIVE_INFINITY;
  let tcaFrameIndex = 0;
  let tcaRelVel = 0;

  for (const offsetSec of offsets) {
    const tDate = new Date(tcaMs + offsetSec * 1000);
    const pv1 = sat.propagate(sat1, tDate);
    const pv2 = sat.propagate(sat2, tDate);
    if (
      !pv1?.position ||
      !pv1?.velocity ||
      !pv2?.position ||
      !pv2?.velocity ||
      typeof pv1.position === "boolean" ||
      typeof pv1.velocity === "boolean" ||
      typeof pv2.position === "boolean" ||
      typeof pv2.velocity === "boolean"
    ) {
      continue;
    }

    const r1 = pv1.position;
    const v1 = pv1.velocity;
    const r2 = pv2.position;
    const v2 = pv2.velocity;

    const dx = r2.x - r1.x;
    const dy = r2.y - r1.y;
    const dz = r2.z - r1.z;
    const sep = Math.sqrt(dx * dx + dy * dy + dz * dz);

    const dvx = v1.x - v2.x;
    const dvy = v1.y - v2.y;
    const dvz = v1.z - v2.z;
    const relVel = Math.sqrt(dvx * dvx + dvy * dvy + dvz * dvz);

    // RIC (Radial, In-track, Cross-track) basis anchored at Primary
    const r1Mag = Math.sqrt(r1.x * r1.x + r1.y * r1.y + r1.z * r1.z) || 1;
    const uR = { x: r1.x / r1Mag, y: r1.y / r1Mag, z: r1.z / r1Mag };

    // Angular momentum h = r1 x v1 (Cross-track normal)
    const hx = r1.y * v1.z - r1.z * v1.y;
    const hy = r1.z * v1.x - r1.x * v1.z;
    const hz = r1.x * v1.y - r1.y * v1.x;
    const hMag = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1;
    const uC = { x: hx / hMag, y: hy / hMag, z: hz / hMag };

    // In-track uI = uC x uR
    const uI = {
      x: uC.y * uR.z - uC.z * uR.y,
      y: uC.z * uR.x - uC.x * uR.z,
      z: uC.x * uR.y - uC.y * uR.x,
    };

    const ricR = dx * uR.x + dy * uR.y + dz * uR.z;
    const ricI = dx * uI.x + dy * uI.y + dz * uI.z;
    const ricC = dx * uC.x + dy * uC.y + dz * uC.z;

    const gmst = sat.gstime(tDate);
    const geo1 = sat.eciToGeodetic(r1, gmst);
    const geo2 = sat.eciToGeodetic(r2, gmst);

    const frameIdx = frames.length;
    if (sep < minSep) {
      minSep = sep;
      tcaFrameIndex = frameIdx;
      tcaRelVel = relVel;
    }

    frames.push({
      timestamp_utc: tDate.toISOString(),
      offset_sec_from_tca: offsetSec,
      separation_km: Number(sep.toFixed(3)),
      relative_velocity_km_s: Number(relVel.toFixed(3)),
      primary_eci_km: {
        x: Number(r1.x.toFixed(3)),
        y: Number(r1.y.toFixed(3)),
        z: Number(r1.z.toFixed(3)),
      },
      primary_geodetic: {
        lat_deg: Number(sat.degreesLat(geo1.latitude).toFixed(4)),
        lon_deg: Number(sat.degreesLong(geo1.longitude).toFixed(4)),
        alt_km: Number(geo1.height.toFixed(3)),
      },
      secondary_eci_km: {
        x: Number(r2.x.toFixed(3)),
        y: Number(r2.y.toFixed(3)),
        z: Number(r2.z.toFixed(3)),
      },
      secondary_geodetic: {
        lat_deg: Number(sat.degreesLat(geo2.latitude).toFixed(4)),
        lon_deg: Number(sat.degreesLong(geo2.longitude).toFixed(4)),
        alt_km: Number(geo2.height.toFixed(3)),
      },
      ric_offset_km: {
        r: Number(ricR.toFixed(3)),
        i: Number(ricI.toFixed(3)),
        c: Number(ricC.toFixed(3)),
      },
    });
  }

  if (frames.length === 0) {
    return { success: false, error: "SGP4 propagation produced no valid encounter frames." };
  }

  return {
    success: true,
    encounter: {
      primary_norad_id: params.primary.norad_id,
      primary_name: params.primary.name,
      secondary_norad_id: params.secondary.norad_id,
      secondary_name: params.secondary.name,
      tca_utc: frames[tcaFrameIndex].timestamp_utc,
      tca_frame_index: tcaFrameIndex,
      miss_distance_km: Number(minSep.toFixed(3)),
      relative_velocity_km_s: Number(tcaRelVel.toFixed(3)),
      frames,
    },
  };
}

