import "dotenv/config";
import express from "express";
import fs from "fs";
import path from "path";
import { createServer as createViteServer } from "vite";
import {
  fetchCataloguePool,
  fetchOrbitalData,
  getSatelliteCatalogue,
  SUPPORTED_POOLS,
  type SupportedPool,
} from "./server/celestrak.ts";
import {
  getEventById,
  getEventSnapshots,
  getScreeningPolicy,
  getWatchlist,
  listEmailAlerts,
  listSavedEvents,
  markWatchlistScreened,
  removeWatchlistItem,
  saveConjunctionEvent,
  updateEventExplanation,
  updateScreeningPolicy,
  upsertWatchlistItem,
} from "./server/db.ts";
import {
  generateEventExplanation,
  runOrbitGuardAssistant,
} from "./server/geminiAgent.ts";
import {
  getSmtpConfigStatus,
  prepareEmailAlert,
  rejectEmailAlert,
  sendApprovedEmail,
} from "./server/mailer.ts";
import {
  propagateConjunctionEncounter,
  propagateOrbitSGP4,
  screenConjunctions,
  validateOrbitalData,
} from "./server/sgp4Engine.ts";

const PORT = 3000;

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  // Health & policy endpoints
  app.get("/api/health", (_req, res) => {
    const smtpStatus = getSmtpConfigStatus();
    res.json({
      ok: true,
      utc_now: new Date().toISOString(),
      gmail_oauth_configured: fs.existsSync(
        path.resolve(process.cwd(), "firebase-applet-config.json")
      ),
      smtp_configured: smtpStatus.configured,
      smtp_invalid_host: smtpStatus.invalidHost,
      gemini_configured: Boolean(
        process.env.GEMINI_API_KEY?.trim() &&
          process.env.GEMINI_API_KEY !== "MY_GEMINI_API_KEY"
      ),
    });
  });

  app.get("/api/policy", (_req, res) => {
    res.json({ success: true, policy: getScreeningPolicy() });
  });

  app.put("/api/policy", (req, res) => {
    try {
      const updated = updateScreeningPolicy({
        enabled:
          typeof req.body?.enabled === "boolean" ? req.body.enabled : undefined,
        high_miss_km:
          typeof req.body?.high_miss_km === "number"
            ? req.body.high_miss_km
            : undefined,
        medium_miss_km:
          typeof req.body?.medium_miss_km === "number"
            ? req.body.medium_miss_km
            : undefined,
        max_tle_age_hours:
          typeof req.body?.max_tle_age_hours === "number"
            ? req.body.max_tle_age_hours
            : undefined,
        warning_tle_age_hours:
          typeof req.body?.warning_tle_age_hours === "number"
            ? req.body.warning_tle_age_hours
            : undefined,
      });
      res.json({ success: true, policy: updated });
    } catch (err) {
      res.status(400).json({
        success: false,
        error: err instanceof Error ? err.message : "Invalid policy payload",
      });
    }
  });

  // Watchlist routes
  app.get("/api/watchlist", (_req, res) => {
    res.json({ success: true, items: getWatchlist() });
  });

  app.post("/api/watchlist", async (req, res) => {
    const noradId = String(req.body?.norad_id ?? "").trim();
    const category = String(req.body?.category ?? "Monitored").trim().slice(0, 40);
    const notes = req.body?.notes ? String(req.body.notes).slice(0, 240) : null;

    if (!/^\d{1,9}$/.test(noradId)) {
      res.status(400).json({
        success: false,
        error: "Valid numeric NORAD catalogue ID is required.",
      });
      return;
    }

    const fetched = await fetchOrbitalData(noradId, false);
    if (!fetched.success || !fetched.data) {
      res.status(404).json({
        success: false,
        error:
          fetched.error ||
          `Could not verify NORAD ID ${noradId} in CelesTrak catalogue.`,
      });
      return;
    }

    const item = upsertWatchlistItem({
      norad_id: fetched.data.norad_id,
      name: fetched.data.name,
      object_id: fetched.data.object_id,
      category,
      notes,
    });

    res.json({ success: true, item, orbital_data: fetched.data });
  });

  app.delete("/api/watchlist/:noradId", (req, res) => {
    const noradId = String(req.params.noradId ?? "").trim();
    if (!/^\d{1,9}$/.test(noradId)) {
      res.status(400).json({ success: false, error: "Invalid NORAD ID" });
      return;
    }
    const removed = removeWatchlistItem(noradId);
    res.json({ success: removed });
  });

  // CelesTrak Catalogue & Orbital Data routes
  app.get("/api/catalogue/search", async (req, res) => {
    const q = String(req.query.q ?? "");
    const result = await getSatelliteCatalogue(q);
    res.status(result.success ? 200 : 404).json(result);
  });

  app.get("/api/orbital/:noradId", async (req, res) => {
    const noradId = String(req.params.noradId ?? "").trim();
    const force = req.query.refresh === "1";
    const result = await fetchOrbitalData(noradId, force);
    if (!result.success || !result.data) {
      res.status(404).json({
        success: false,
        error: result.error ?? "Orbital data unavailable",
      });
      return;
    }
    const validation = validateOrbitalData(result.data);
    const propagation = propagateOrbitSGP4(result.data, new Date(), 100, 2);
    res.json({
      success: true,
      orbital_data: result.data,
      validation,
      propagation,
    });
  });

  // Main Conjunction Screening endpoint
  app.post("/api/screen", async (req, res) => {
    const noradId = String(req.body?.norad_id ?? "").trim();
    const poolRaw = String(req.body?.pool ?? "stations");
    const pool = (
      poolRaw in SUPPORTED_POOLS ? poolRaw : "stations"
    ) as SupportedPool;
    const windowHours = Math.min(
      72,
      Math.max(2, Number(req.body?.window_hours ?? 24))
    );
    const forceRefresh = Boolean(req.body?.force_refresh);
    const thresholdSearchKm = Math.min(
      1000,
      Math.max(20, Number(req.body?.threshold_search_km ?? 350))
    );

    if (!/^\d{1,9}$/.test(noradId)) {
      res.status(400).json({
        success: false,
        error: "Valid numeric NORAD ID is required for screening.",
      });
      return;
    }

    const primaryRes = await fetchOrbitalData(noradId, forceRefresh);
    if (!primaryRes.success || !primaryRes.data) {
      res.status(502).json({
        success: false,
        error:
          primaryRes.error ??
          `Orbital data unavailable for NORAD ${noradId}. Screening halted.`,
      });
      return;
    }

    const poolRes = await fetchCataloguePool(pool, forceRefresh, 250);
    if (!poolRes.success || poolRes.records.length === 0) {
      res.status(502).json({
        success: false,
        error:
          poolRes.error ??
          `Catalogue comparison pool "${pool}" could not be retrieved.`,
      });
      return;
    }

    const screening = screenConjunctions({
      primary: primaryRes.data,
      pool: poolRes.records,
      windowHours,
      maxResults: 10,
      thresholdSearchKm,
    });

    if (!screening.success) {
      res.status(422).json({
        success: false,
        error: screening.error ?? "Screening engine returned an error.",
        primary_validation: screening.primary_validation,
      });
      return;
    }

    // Persist screened events & propagate primary/secondary 100-min trajectory arcs for the orbital viewport
    const savedEvents = screening.candidates.map((c) =>
      saveConjunctionEvent(c.report)
    );
    markWatchlistScreened(noradId);

    const primaryTrack = propagateOrbitSGP4(primaryRes.data, new Date(), 100, 2);
    let secondaryTrack = null;
    let initialEncounter = null;
    if (screening.candidates[0]) {
      const secData = poolRes.records.find(
        (r) => r.norad_id === screening.candidates[0].secondary_norad_id
      );
      if (secData) {
        secondaryTrack = propagateOrbitSGP4(secData, new Date(), 100, 2);
        const enc = propagateConjunctionEncounter({
          primary: primaryRes.data,
          secondary: secData,
          tcaUtc: screening.candidates[0].tca_utc,
          spanMinutes: 90,
        });
        if (enc.success && enc.encounter) {
          initialEncounter = enc.encounter;
        }
      }
    }

    res.json({
      success: true,
      primary: primaryRes.data,
      primary_validation: screening.primary_validation,
      pool,
      window_hours: windowHours,
      screened_objects_count: screening.screened_objects_count,
      altitude_filtered_count: screening.altitude_filtered_count,
      candidates: screening.candidates,
      saved_events: savedEvents,
      primary_track: primaryTrack.success ? primaryTrack.points : [],
      secondary_track:
        secondaryTrack && secondaryTrack.success ? secondaryTrack.points : [],
      initial_encounter: initialEncounter,
    });
  });

  // High-resolution SGP4 conjunction encounter trajectory centered on TCA
  app.get("/api/conjunction/encounter", async (req, res) => {
    const primaryId = String(req.query.primary ?? "").trim();
    const secondaryId = String(req.query.secondary ?? "").trim();
    const tcaUtc = String(req.query.tca ?? "").trim();
    const spanMinutes = Math.min(180, Math.max(20, Number(req.query.span ?? 90)));

    if (!/^\d{1,9}$/.test(primaryId) || !/^\d{1,9}$/.test(secondaryId) || !tcaUtc) {
      res.status(400).json({
        success: false,
        error: "primary, secondary NORAD IDs and tca UTC timestamp are required.",
      });
      return;
    }

    const [pRes, sRes] = await Promise.all([
      fetchOrbitalData(primaryId, false),
      fetchOrbitalData(secondaryId, false),
    ]);

    if (!pRes.success || !pRes.data || !sRes.success || !sRes.data) {
      res.status(404).json({
        success: false,
        error: pRes.error || sRes.error || "Orbital GP data unavailable for encounter pair.",
      });
      return;
    }

    const enc = propagateConjunctionEncounter({
      primary: pRes.data,
      secondary: sRes.data,
      tcaUtc,
      spanMinutes,
    });

    if (!enc.success || !enc.encounter) {
      res.status(422).json({
        success: false,
        error: enc.error || "Could not propagate encounter trajectory.",
      });
      return;
    }

    res.json({ success: true, encounter: enc.encounter });
  });

  // Saved Events & Reports routes
  app.get("/api/events", (_req, res) => {
    res.json({ success: true, events: listSavedEvents(50) });
  });

  app.get("/api/events/:eventId", (req, res) => {
    const ev = getEventById(req.params.eventId);
    if (!ev) {
      res.status(404).json({ success: false, error: "Event not found." });
      return;
    }
    const snapshots = getEventSnapshots(ev.event_id);
    res.json({ success: true, event: ev, snapshots });
  });

  app.post("/api/events/:eventId/explain", async (req, res) => {
    const ev = getEventById(req.params.eventId);
    if (!ev) {
      res.status(404).json({ success: false, error: "Event not found." });
      return;
    }
    const lang =
      req.body?.language === "ta" || req.body?.language === "tanglish"
        ? req.body.language
        : "en";

    try {
      const explanation = await generateEventExplanation(ev, lang);
      const updated = updateEventExplanation(ev.event_id, explanation);
      res.json({ success: true, explanation, event: updated });
    } catch (err) {
      res.status(500).json({
        success: false,
        error:
          err instanceof Error
            ? err.message
            : "Failed to generate AI explanation.",
      });
    }
  });

  // Email Alerts routes (Human-in-the-loop approval required)
  app.get("/api/alerts", (_req, res) => {
    res.json({ success: true, alerts: listEmailAlerts(50) });
  });

  app.post("/api/alerts/prepare", (req, res) => {
    const eventId = String(req.body?.event_id ?? "").trim();
    const recipient = String(req.body?.recipient_email ?? "").trim();
    const result = prepareEmailAlert({
      event_id: eventId,
      recipient_email: recipient,
    });
    res.status(result.success ? 200 : 400).json(result);
  });

  app.post("/api/alerts/:alertId/send", async (req, res) => {
    const authHeader = req.headers.authorization;
    const gmailAccessToken =
      typeof authHeader === "string" && authHeader.startsWith("Bearer ")
        ? authHeader.slice(7).trim()
        : undefined;

    const result = await sendApprovedEmail({
      alert_id: req.params.alertId,
      explicit_approval: Boolean(req.body?.explicit_approval),
      edited_subject:
        typeof req.body?.subject === "string" ? req.body.subject : undefined,
      edited_body:
        typeof req.body?.body === "string" ? req.body.body : undefined,
      edited_recipient:
        typeof req.body?.recipient_email === "string"
          ? req.body.recipient_email
          : undefined,
      gmail_access_token: gmailAccessToken || undefined,
    });
    const statusCode = result.success ? 200 : result.needs_reauth ? 401 : 400;
    res.status(statusCode).json(result);
  });

  app.post("/api/alerts/:alertId/reject", (req, res) => {
    const result = rejectEmailAlert(req.params.alertId);
    res.status(result.success ? 200 : 404).json(result);
  });

  // OrbitGuard AI Assistant Chat route (Gemini 4 Hydrogen + Backend Tool Orchestration)
  app.post("/api/assistant/chat", async (req, res) => {
    const message = String(req.body?.message ?? "").trim();
    if (!message) {
      res.status(400).json({ success: false, error: "Message cannot be empty." });
      return;
    }

    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    const languagePreference =
      req.body?.language === "en" ||
      req.body?.language === "ta" ||
      req.body?.language === "tanglish"
        ? req.body.language
        : "auto";

    const authHeader = req.headers.authorization;
    const gmailAccessToken =
      typeof authHeader === "string" && authHeader.startsWith("Bearer ")
        ? authHeader.slice(7).trim()
        : undefined;

    try {
      const result = await runOrbitGuardAssistant({
        message,
        history,
        languagePreference,
        gmailAccessToken: gmailAccessToken || undefined,
      });
      res.json({ success: true, ...result });
    } catch (err) {
      res.status(500).json({
        success: false,
        error:
          err instanceof Error
            ? err.message
            : "OrbitGuard AI Assistant encountered an error.",
      });
    }
  });

  // Vite middleware in development, static assets in production
  const isProd = process.env.NODE_ENV === "production";
  const distPath = path.resolve(process.cwd(), "dist");

  if (!isProd || !fs.existsSync(distPath)) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`OrbitGuard AI server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start OrbitGuard AI server:", err);
  process.exit(1);
});
