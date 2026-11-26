import { Type, type FunctionDeclaration } from "@google/genai";
import {
  fetchCataloguePool,
  fetchOrbitalData,
  getSatelliteCatalogue,
  SUPPORTED_POOLS,
  type SupportedPool,
} from "./celestrak.ts";
import {
  getEventById,
  listEmailAlerts,
  listSavedEvents,
  logOperation,
  markWatchlistScreened,
  saveConjunctionEvent,
  upsertWatchlistItem,
} from "./db.ts";
import { prepareEmailAlert, sendApprovedEmail } from "./mailer.ts";
import {
  propagateOrbitSGP4,
  runExperimentalMLAnalysis,
  screenConjunctions,
  searchHistoricalEvents,
  validateOrbitalData,
} from "./sgp4Engine.ts";
import type { OrbitGuardReportJSON } from "../src/types/orbitguard.ts";

// Tool declarations exposed to Gemini for real backend orchestration (Section 3 A-N)
export const orbitGuardToolDeclarations: FunctionDeclaration[] = [
  {
    name: "get_satellite_catalogue",
    description: "Find satellite catalogue information in CelesTrak using satellite name or NORAD ID.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: "Satellite name (e.g. 'ISS', 'SENTINEL-2A') or numeric NORAD catalogue ID (e.g. '25544').",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "fetch_orbital_data",
    description: "Retrieve latest GP/OMM orbital elements from CelesTrak for a validated NORAD ID.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        norad_id: { type: Type.STRING, description: "Numeric NORAD catalogue ID." },
        force_refresh: { type: Type.BOOLEAN, description: "Optional force refresh bypassing local cache." },
      },
      required: ["norad_id"],
    },
  },
  {
    name: "validate_orbital_data",
    description: "Validate completeness, SGP4 initialization, and epoch freshness for a NORAD ID.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        norad_id: { type: Type.STRING, description: "Numeric NORAD catalogue ID." },
      },
      required: ["norad_id"],
    },
  },
  {
    name: "propagate_orbit_sgp4",
    description: "Propagate satellite ECI position, velocity, and geodetic coordinates using SGP4.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        norad_id: { type: Type.STRING, description: "Numeric NORAD catalogue ID." },
        duration_minutes: { type: Type.NUMBER, description: "Propagation horizon in minutes (default 90)." },
      },
      required: ["norad_id"],
    },
  },
  {
    name: "screen_conjunctions",
    description: "Run SGP4 conjunction screening against a CelesTrak catalogue pool to detect close approaches, miss distance, TCA, and relative velocity.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        norad_id: { type: Type.STRING, description: "Target satellite NORAD ID." },
        pool: {
          type: Type.STRING,
          description: "Catalogue comparison pool: 'stations', 'visual', 'cosmos-1408-debris', 'fengyun-1c-debris', 'iridium-33-debris', 'cosmos-2251-debris', or 'active'.",
        },
        window_hours: { type: Type.NUMBER, description: "Lookahead screening window in hours (2 to 72, default 24)." },
      },
      required: ["norad_id"],
    },
  },
  {
    name: "assess_data_quality",
    description: "Evaluate reliability, epoch freshness, and uncertainty warnings for a target satellite's orbital data.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        norad_id: { type: Type.STRING, description: "Numeric NORAD ID." },
      },
      required: ["norad_id"],
    },
  },
  {
    name: "search_historical_events",
    description: "Search documented ESA Kelvins and SOCRATES historical orbital-regime reference patterns.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        inclination_deg: { type: Type.NUMBER, description: "Orbital inclination in degrees." },
        perigee_km: { type: Type.NUMBER, description: "Perigee altitude in km." },
        apogee_km: { type: Type.NUMBER, description: "Apogee altitude in km." },
      },
      required: ["inclination_deg", "perigee_km", "apogee_km"],
    },
  },
  {
    name: "analyse_historical_patterns",
    description: "Compare a saved conjunction event against previous snapshots and historical regime observations.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        event_id: { type: Type.STRING, description: "Saved event ID." },
      },
      required: ["event_id"],
    },
  },
  {
    name: "run_ml_analysis",
    description: "Execute experimental kinematic heuristic model (distinct from certified collision probability).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        miss_distance_km: { type: Type.NUMBER },
        relative_velocity_km_s: { type: Type.NUMBER },
        data_quality_status: { type: Type.STRING },
        tle_age_hours: { type: Type.NUMBER },
      },
      required: ["miss_distance_km", "relative_velocity_km_s", "data_quality_status"],
    },
  },
  {
    name: "generate_event_report",
    description: "Retrieve or assemble the structured Section 10/11 event report JSON for an event ID.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        event_id: { type: Type.STRING, description: "Event ID." },
      },
      required: ["event_id"],
    },
  },
  {
    name: "save_event_record",
    description: "Persist a satellite to the watchlist or confirm a conjunction event record in the SQLite database.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        norad_id: { type: Type.STRING, description: "Optional NORAD ID to add to monitored watchlist." },
        event_id: { type: Type.STRING, description: "Optional existing event ID to verify persistence." },
      },
    },
  },
  {
    name: "prepare_email_alert",
    description: "Prepare an email alert draft for a saved conjunction event (requires explicit user approval before sending).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        event_id: { type: Type.STRING, description: "Saved conjunction event ID." },
        recipient_email: { type: Type.STRING, description: "Recipient email address." },
      },
      required: ["event_id", "recipient_email"],
    },
  },
  {
    name: "send_approved_email",
    description: "Send a previously prepared email draft ONLY if the user has explicitly approved sending it.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        alert_id: { type: Type.STRING, description: "Prepared alert ID." },
        explicit_approval: { type: Type.BOOLEAN, description: "Must be true only after explicit user confirmation." },
      },
      required: ["alert_id", "explicit_approval"],
    },
  },
  {
    name: "get_alert_history",
    description: "Retrieve previous email alert drafts, approval statuses, and delivery results.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        limit: { type: Type.NUMBER, description: "Maximum number of alerts to retrieve." },
      },
    },
  },
];

export async function executeOrbitGuardTool(
  toolName: string,
  args: Record<string, unknown>,
  context?: { gmailAccessToken?: string }
): Promise<{ success: boolean; summary: string; data: unknown; structuredReport?: OrbitGuardReportJSON }> {
  try {
    switch (toolName) {
      case "get_satellite_catalogue": {
        const res = await getSatelliteCatalogue(String(args.query ?? ""));
        return {
          success: res.success,
          summary: res.success
            ? `Found ${res.matches.length} object(s) matching "${String(args.query)}"`
            : res.error ?? "No matches found",
          data: res,
        };
      }

      case "fetch_orbital_data": {
        const res = await fetchOrbitalData(
          String(args.norad_id ?? ""),
          Boolean(args.force_refresh)
        );
        return {
          success: res.success,
          summary: res.success && res.data
            ? `Retrieved GP epoch ${res.data.epoch} for ${res.data.name} (${res.data.norad_id})`
            : res.error ?? "Failed to fetch orbital data",
          data: res,
        };
      }

      case "validate_orbital_data":
      case "assess_data_quality": {
        const fetched = await fetchOrbitalData(String(args.norad_id ?? ""));
        if (!fetched.success || !fetched.data) {
          return {
            success: false,
            summary: fetched.error ?? "Orbital data unavailable for validation",
            data: fetched,
          };
        }
        const validation = validateOrbitalData(fetched.data);
        return {
          success: validation.valid,
          summary: `Quality ${validation.status} for ${validation.name} (${validation.norad_id}), epoch age ${validation.age_hours ?? "N/A"}h`,
          data: validation,
        };
      }

      case "propagate_orbit_sgp4": {
        const fetched = await fetchOrbitalData(String(args.norad_id ?? ""));
        if (!fetched.success || !fetched.data) {
          return {
            success: false,
            summary: fetched.error ?? "Orbital data unavailable for SGP4 propagation",
            data: fetched,
          };
        }
        const durationMin = Number(args.duration_minutes ?? 90);
        const prop = propagateOrbitSGP4(fetched.data, new Date(), durationMin, 5);
        return {
          success: prop.success,
          summary: prop.success
            ? `Propagated ${prop.points.length} ECI/geodetic states over ${durationMin} min for ${fetched.data.name}`
            : prop.error ?? "SGP4 propagation failed",
          data: {
            satellite: fetched.data.name,
            norad_id: fetched.data.norad_id,
            epoch: fetched.data.epoch,
            sample_points: prop.points.slice(0, 6),
            total_points: prop.points.length,
            error: prop.error,
          },
        };
      }

      case "screen_conjunctions": {
        const noradId = String(args.norad_id ?? "").trim();
        const poolNameRaw = String(args.pool ?? "stations");
        const poolName = (
          poolNameRaw in SUPPORTED_POOLS ? poolNameRaw : "stations"
        ) as SupportedPool;
        const windowHours = Number(args.window_hours ?? 24);

        const primaryRes = await fetchOrbitalData(noradId);
        if (!primaryRes.success || !primaryRes.data) {
          return {
            success: false,
            summary: primaryRes.error ?? "Primary orbital data unavailable",
            data: primaryRes,
          };
        }

        const poolRes = await fetchCataloguePool(poolName, false, 200);
        if (!poolRes.success || poolRes.records.length === 0) {
          return {
            success: false,
            summary: poolRes.error ?? "Comparison catalogue pool unavailable",
            data: poolRes,
          };
        }

        const result = screenConjunctions({
          primary: primaryRes.data,
          pool: poolRes.records,
          windowHours,
          maxResults: 5,
          thresholdSearchKm: 300,
        });

        markWatchlistScreened(noradId);

        if (!result.success) {
          return {
            success: false,
            summary: result.error ?? "Screening engine error",
            data: result,
          };
        }

        const savedReports = result.candidates.map((c) => saveConjunctionEvent(c.report));
        const top = result.candidates[0];

        return {
          success: true,
          summary: top
            ? `Screened ${result.screened_objects_count} objects (${result.altitude_filtered_count} in altitude band). Closest: ${top.secondary_name} at ${top.miss_distance_km} km (${top.report.screening.status})`
            : `Screened ${result.screened_objects_count} objects over ${windowHours}h; no conjunctions within 300 km search radius.`,
          data: {
            primary: {
              name: primaryRes.data.name,
              norad_id: primaryRes.data.norad_id,
              epoch: primaryRes.data.epoch,
            },
            pool: poolName,
            screened_objects_count: result.screened_objects_count,
            altitude_filtered_count: result.altitude_filtered_count,
            candidates: result.candidates.map((c) => ({
              event_id: c.event_id,
              secondary_name: c.secondary_name,
              secondary_norad_id: c.secondary_norad_id,
              miss_distance_km: c.miss_distance_km,
              tca_utc: c.tca_utc,
              relative_velocity_km_s: c.relative_velocity_km_s,
              screening_status: c.report.screening.status,
              event_status: c.report.event_status,
            })),
            saved_event_ids: savedReports.map((r) => r.event_id),
          },
          structuredReport: top?.report,
        };
      }

      case "search_historical_events": {
        const res = searchHistoricalEvents(
          Number(args.inclination_deg ?? 51.6),
          Number(args.perigee_km ?? 410),
          Number(args.apogee_km ?? 420)
        );
        return {
          success: true,
          summary: res.summary,
          data: res,
        };
      }

      case "analyse_historical_patterns": {
        const eventId = String(args.event_id ?? "");
        const ev = getEventById(eventId);
        if (!ev) {
          return {
            success: false,
            summary: `Event ${eventId} not found`,
            data: { error: `Event ${eventId} not found` },
          };
        }
        return {
          success: true,
          summary: `Retrieved historical analysis for ${eventId}`,
          data: ev.report.historical_analysis,
        };
      }

      case "run_ml_analysis": {
        const ml = runExperimentalMLAnalysis({
          missDistanceKm: Number(args.miss_distance_km ?? 10),
          relativeVelocityKmS: Number(args.relative_velocity_km_s ?? 10),
          dataQualityStatus: (String(args.data_quality_status ?? "VALID") as "VALID" | "WARNING" | "INSUFFICIENT"),
          tleAgeHours: args.tle_age_hours !== undefined ? Number(args.tle_age_hours) : null,
          windowHours: 24,
        });
        return {
          success: ml.available,
          summary: ml.available
            ? `Experimental heuristic score ${ml.model_score} (${ml.model_name})`
            : "Experimental ML skipped due to insufficient data",
          data: ml,
        };
      }

      case "generate_event_report": {
        const eventId = String(args.event_id ?? "");
        const ev = getEventById(eventId);
        if (!ev) {
          return {
            success: false,
            summary: `Event ${eventId} not found`,
            data: { error: `Event ${eventId} not found` },
          };
        }
        return {
          success: true,
          summary: `Generated structured report for ${eventId}`,
          data: ev.report,
          structuredReport: ev.report,
        };
      }

      case "save_event_record": {
        if (args.norad_id) {
          const fetched = await fetchOrbitalData(String(args.norad_id));
          if (!fetched.success || !fetched.data) {
            return {
              success: false,
              summary: fetched.error ?? "Could not identify satellite to add to watchlist",
              data: fetched,
            };
          }
          const saved = upsertWatchlistItem({
            norad_id: fetched.data.norad_id,
            name: fetched.data.name,
            object_id: fetched.data.object_id,
            category: "Monitored",
          });
          logOperation("save_event_record", `Added ${saved.name} (${saved.norad_id}) to watchlist`, "OK");
          return {
            success: true,
            summary: `Saved ${saved.name} (NORAD ${saved.norad_id}) to monitored watchlist`,
            data: saved,
          };
        }
        if (args.event_id) {
          const ev = getEventById(String(args.event_id));
          return {
            success: Boolean(ev),
            summary: ev ? `Verified event ${ev.event_id} saved in database` : "Event not found",
            data: ev,
          };
        }
        const recent = listSavedEvents(5);
        return {
          success: true,
          summary: `${recent.length} recent saved events in database`,
          data: recent,
        };
      }

      case "prepare_email_alert": {
        const res = prepareEmailAlert({
          event_id: String(args.event_id ?? ""),
          recipient_email: String(args.recipient_email ?? ""),
        });
        return {
          success: res.success,
          summary: res.success && res.alert
            ? `Prepared email draft ${res.alert.alert_id} (status: PENDING_APPROVAL). Operator approval required before sending.`
            : res.error ?? "Failed to prepare email alert",
          data: res,
        };
      }

      case "send_approved_email": {
        const res = await sendApprovedEmail({
          alert_id: String(args.alert_id ?? ""),
          explicit_approval: Boolean(args.explicit_approval),
          gmail_access_token: context?.gmailAccessToken,
        });
        return {
          success: res.success,
          summary: res.success
            ? `Approved email ${res.alert?.alert_id} delivered`
            : res.error ?? "Email delivery failed",
          data: res,
        };
      }

      case "get_alert_history": {
        const alerts = listEmailAlerts(Number(args.limit ?? 20));
        return {
          success: true,
          summary: `Retrieved ${alerts.length} alert record(s)`,
          data: alerts,
        };
      }

      default:
        return {
          success: false,
          summary: `Unknown tool "${toolName}"`,
          data: { error: `Unknown tool "${toolName}"` },
        };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logOperation(toolName, msg, "ERROR");
    return {
      success: false,
      summary: `Tool execution error: ${msg}`,
      data: { error: msg },
    };
  }
}
