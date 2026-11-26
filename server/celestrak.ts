import { db, logOperation } from "./db.ts";
import type { CelesTrakGP, OrbitalDataRecord } from "../src/types/orbitguard.ts";

const CELESTRAK_BASE = "https://celestrak.org/NORAD/elements/gp.php";
const CACHE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours per CelesTrak fair-use guideline

export const SUPPORTED_POOLS = {
  stations: "stations",
  visual: "visual",
  "cosmos-1408-debris": "cosmos-1408-debris",
  "fengyun-1c-debris": "fengyun-1c-debris",
  "iridium-33-debris": "iridium-33-debris",
  "cosmos-2251-debris": "cosmos-2251-debris",
  active: "active",
} as const;

export type SupportedPool = keyof typeof SUPPORTED_POOLS;

function isValidNoradId(value: string): boolean {
  return /^\d{1,9}$/.test(value.trim());
}

function sanitizeNameQuery(value: string): string {
  return value.replace(/[^A-Za-z0-9\s\-().]/g, "").trim().slice(0, 48);
}

async function fetchCelesTrakJSON(params: URLSearchParams): Promise<CelesTrakGP[]> {
  params.set("FORMAT", "JSON");
  const url = `${CELESTRAK_BASE}?${params.toString()}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "OrbitGuard-AI/1.0 (Conjunction Screening Research Assistant)",
        Accept: "application/json",
      },
    });
    if (!res.ok) {
      throw new Error(`CelesTrak HTTP ${res.status} (${res.statusText})`);
    }
    const text = await res.text();
    if (!text || text.includes("No GP data found")) {
      return [];
    }
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) {
      throw new Error("Unexpected CelesTrak response format (expected JSON array)");
    }
    return parsed as CelesTrakGP[];
  } finally {
    clearTimeout(timeout);
  }
}

function upsertGpCache(records: CelesTrakGP[], poolGroup: string | null = null): void {
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO gp_cache (norad_id, object_name, object_id, epoch, raw_json, source, pool_group, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(norad_id) DO UPDATE SET
       object_name = excluded.object_name,
       object_id = excluded.object_id,
       epoch = excluded.epoch,
       raw_json = excluded.raw_json,
       source = excluded.source,
       pool_group = COALESCE(excluded.pool_group, gp_cache.pool_group),
       fetched_at = excluded.fetched_at`
  );
  const tx = db.transaction((items: CelesTrakGP[]) => {
    for (const gp of items) {
      if (!gp.NORAD_CAT_ID || !gp.OBJECT_NAME) continue;
      stmt.run(
        String(gp.NORAD_CAT_ID),
        gp.OBJECT_NAME.trim(),
        gp.OBJECT_ID ?? "",
        gp.EPOCH ?? "",
        JSON.stringify(gp),
        "CelesTrak Public GP (OMM JSON)",
        poolGroup,
        now
      );
    }
  });
  tx(records);
}

export async function getSatelliteCatalogue(
  query: string
): Promise<{
  success: boolean;
  matches: Array<{
    norad_id: string;
    name: string;
    object_id: string;
    epoch: string;
    inclination_deg: number;
    mean_motion: number;
    source: string;
  }>;
  error?: string;
}> {
  const trimmed = query.trim();
  if (!trimmed) {
    return {
      success: false,
      matches: [],
      error: "Please provide a satellite name or NORAD catalogue ID.",
    };
  }

  // Check local cache first
  if (isValidNoradId(trimmed)) {
    const cached = db
      .prepare(`SELECT * FROM gp_cache WHERE norad_id = ?`)
      .get(trimmed) as {
      norad_id: string;
      object_name: string;
      object_id: string;
      epoch: string;
      raw_json: string;
      source: string;
      fetched_at: string;
    } | undefined;

    if (cached && Date.now() - Date.parse(cached.fetched_at) < CACHE_TTL_MS) {
      const gp = JSON.parse(cached.raw_json) as CelesTrakGP;
      return {
        success: true,
        matches: [
          {
            norad_id: cached.norad_id,
            name: cached.object_name,
            object_id: cached.object_id,
            epoch: cached.epoch,
            inclination_deg: gp.INCLINATION,
            mean_motion: gp.MEAN_MOTION,
            source: `${cached.source} (cached)`,
          },
        ],
      };
    }

    try {
      const params = new URLSearchParams({ CATNR: trimmed });
      const items = await fetchCelesTrakJSON(params);
      if (items.length === 0) {
        return {
          success: false,
          matches: [],
          error: `NORAD catalogue ID ${trimmed} was not found in CelesTrak public GP data.`,
        };
      }
      upsertGpCache(items);
      logOperation("get_satellite_catalogue", `Resolved NORAD ${trimmed} from CelesTrak`, "OK");
      return {
        success: true,
        matches: items.slice(0, 20).map((gp) => ({
          norad_id: String(gp.NORAD_CAT_ID),
          name: gp.OBJECT_NAME.trim(),
          object_id: gp.OBJECT_ID ?? "",
          epoch: gp.EPOCH ?? "",
          inclination_deg: gp.INCLINATION,
          mean_motion: gp.MEAN_MOTION,
          source: "CelesTrak Public GP (OMM JSON)",
        })),
      };
    } catch (err) {
      if (cached) {
        const gp = JSON.parse(cached.raw_json) as CelesTrakGP;
        return {
          success: true,
          matches: [
            {
              norad_id: cached.norad_id,
              name: cached.object_name,
              object_id: cached.object_id,
              epoch: cached.epoch,
              inclination_deg: gp.INCLINATION,
              mean_motion: gp.MEAN_MOTION,
              source: `${cached.source} (stale cache; CelesTrak unreachable)`,
            },
          ],
        };
      }
      const msg = err instanceof Error ? err.message : "Unknown network error";
      logOperation("get_satellite_catalogue", `CelesTrak lookup failed: ${msg}`, "ERROR");
      return {
        success: false,
        matches: [],
        error: `Could not reach CelesTrak catalogue: ${msg}`,
      };
    }
  }

  // Name-based search
  const cleanName = sanitizeNameQuery(trimmed);
  if (cleanName.length < 2) {
    return {
      success: false,
      matches: [],
      error: "Satellite name query must be at least 2 valid characters.",
    };
  }

  try {
    const params = new URLSearchParams({ NAME: cleanName });
    const items = await fetchCelesTrakJSON(params);
    if (items.length === 0) {
      // Fall back to local cache search in case name is slightly different
      const localRows = db
        .prepare(
          `SELECT * FROM gp_cache WHERE LOWER(object_name) LIKE LOWER(?) LIMIT 20`
        )
        .all(`%${cleanName}%`) as Array<{
        norad_id: string;
        object_name: string;
        object_id: string;
        epoch: string;
        raw_json: string;
        source: string;
      }>;
      if (localRows.length > 0) {
        return {
          success: true,
          matches: localRows.map((row) => {
            const gp = JSON.parse(row.raw_json) as CelesTrakGP;
            return {
              norad_id: row.norad_id,
              name: row.object_name,
              object_id: row.object_id,
              epoch: row.epoch,
              inclination_deg: gp.INCLINATION,
              mean_motion: gp.MEAN_MOTION,
              source: `${row.source} (local cache)`,
            };
          }),
        };
      }
      return {
        success: false,
        matches: [],
        error: `No catalogued objects matched "${cleanName}" in CelesTrak GP data.`,
      };
    }

    upsertGpCache(items.slice(0, 50));
    logOperation(
      "get_satellite_catalogue",
      `Found ${items.length} matches for "${cleanName}"`,
      "OK"
    );
    return {
      success: true,
      matches: items.slice(0, 20).map((gp) => ({
        norad_id: String(gp.NORAD_CAT_ID),
        name: gp.OBJECT_NAME.trim(),
        object_id: gp.OBJECT_ID ?? "",
        epoch: gp.EPOCH ?? "",
        inclination_deg: gp.INCLINATION,
        mean_motion: gp.MEAN_MOTION,
        source: "CelesTrak Public GP (OMM JSON)",
      })),
    };
  } catch (err) {
    const localRows = db
      .prepare(
        `SELECT * FROM gp_cache WHERE LOWER(object_name) LIKE LOWER(?) LIMIT 20`
      )
      .all(`%${cleanName}%`) as Array<{
      norad_id: string;
      object_name: string;
      object_id: string;
      epoch: string;
      raw_json: string;
      source: string;
    }>;
    if (localRows.length > 0) {
      return {
        success: true,
        matches: localRows.map((row) => {
          const gp = JSON.parse(row.raw_json) as CelesTrakGP;
          return {
            norad_id: row.norad_id,
            name: row.object_name,
            object_id: row.object_id,
            epoch: row.epoch,
            inclination_deg: gp.INCLINATION,
            mean_motion: gp.MEAN_MOTION,
            source: `${row.source} (cached; CelesTrak unreachable)`,
          };
        }),
      };
    }
    const msg = err instanceof Error ? err.message : "Unknown network error";
    logOperation("get_satellite_catalogue", `CelesTrak name search failed: ${msg}`, "ERROR");
    return {
      success: false,
      matches: [],
      error: `Orbital catalogue unavailable: ${msg}`,
    };
  }
}

export async function fetchOrbitalData(
  noradId: string,
  forceRefresh = false
): Promise<{
  success: boolean;
  data: OrbitalDataRecord | null;
  error?: string;
}> {
  const cleanId = noradId.trim();
  if (!isValidNoradId(cleanId)) {
    return {
      success: false,
      data: null,
      error: `Invalid NORAD catalogue ID "${noradId}". Expected numeric identifier.`,
    };
  }

  const cached = db
    .prepare(`SELECT * FROM gp_cache WHERE norad_id = ?`)
    .get(cleanId) as
    | {
        norad_id: string;
        object_name: string;
        object_id: string;
        epoch: string;
        raw_json: string;
        source: string;
        fetched_at: string;
      }
    | undefined;

  if (
    !forceRefresh &&
    cached &&
    Date.now() - Date.parse(cached.fetched_at) < CACHE_TTL_MS
  ) {
    const gp = JSON.parse(cached.raw_json) as CelesTrakGP;
    return {
      success: true,
      data: {
        norad_id: cached.norad_id,
        name: cached.object_name,
        object_id: cached.object_id,
        epoch: cached.epoch,
        source: cached.source,
        fetched_at: cached.fetched_at,
        gp,
        from_cache: true,
      },
    };
  }

  try {
    const params = new URLSearchParams({ CATNR: cleanId });
    const items = await fetchCelesTrakJSON(params);
    if (items.length === 0) {
      return {
        success: false,
        data: null,
        error: `No orbital GP elements returned by CelesTrak for NORAD ID ${cleanId}.`,
      };
    }
    const gp = items[0];
    upsertGpCache([gp]);
    const now = new Date().toISOString();
    logOperation(
      "fetch_orbital_data",
      `Fetched live CelesTrak GP for NORAD ${cleanId} (${gp.OBJECT_NAME.trim()})`,
      "OK"
    );
    return {
      success: true,
      data: {
        norad_id: String(gp.NORAD_CAT_ID),
        name: gp.OBJECT_NAME.trim(),
        object_id: gp.OBJECT_ID ?? "",
        epoch: gp.EPOCH ?? "",
        source: "CelesTrak Public GP (OMM JSON)",
        fetched_at: now,
        gp,
        from_cache: false,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown network error";
    if (cached) {
      const gp = JSON.parse(cached.raw_json) as CelesTrakGP;
      logOperation(
        "fetch_orbital_data",
        `CelesTrak fetch failed for ${cleanId}, serving cached epoch ${cached.epoch}: ${msg}`,
        "WARN"
      );
      return {
        success: true,
        data: {
          norad_id: cached.norad_id,
          name: cached.object_name,
          object_id: cached.object_id,
          epoch: cached.epoch,
          source: `${cached.source} (cached fallback after live fetch error: ${msg})`,
          fetched_at: cached.fetched_at,
          gp,
          from_cache: true,
        },
      };
    }
    logOperation(
      "fetch_orbital_data",
      `Orbital data unavailable for ${cleanId}: ${msg}`,
      "ERROR"
    );
    return {
      success: false,
      data: null,
      error: `Failed to retrieve orbital data from CelesTrak for NORAD ${cleanId}: ${msg}`,
    };
  }
}

export async function fetchCataloguePool(
  poolGroup: SupportedPool = "stations",
  forceRefresh = false,
  maxRecords = 250
): Promise<{
  success: boolean;
  pool: string;
  records: OrbitalDataRecord[];
  error?: string;
}> {
  const safePool = SUPPORTED_POOLS[poolGroup] ? poolGroup : "stations";

  const syncRow = db
    .prepare(`SELECT * FROM pool_sync WHERE pool_group = ?`)
    .get(safePool) as { pool_group: string; fetched_at: string; record_count: number } | undefined;

  if (
    !forceRefresh &&
    syncRow &&
    Date.now() - Date.parse(syncRow.fetched_at) < CACHE_TTL_MS
  ) {
    const cachedRows = db
      .prepare(`SELECT * FROM gp_cache WHERE pool_group = ? LIMIT ?`)
      .all(safePool, maxRecords) as Array<{
      norad_id: string;
      object_name: string;
      object_id: string;
      epoch: string;
      raw_json: string;
      source: string;
      fetched_at: string;
    }>;
    if (cachedRows.length > 0) {
      return {
        success: true,
        pool: safePool,
        records: cachedRows.map((row) => ({
          norad_id: row.norad_id,
          name: row.object_name,
          object_id: row.object_id,
          epoch: row.epoch,
          source: row.source,
          fetched_at: row.fetched_at,
          gp: JSON.parse(row.raw_json) as CelesTrakGP,
          from_cache: true,
        })),
      };
    }
  }

  try {
    const params = new URLSearchParams({ GROUP: safePool });
    const items = await fetchCelesTrakJSON(params);
    const sliced = items.slice(0, maxRecords);
    upsertGpCache(sliced, safePool);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO pool_sync (pool_group, fetched_at, record_count)
       VALUES (?, ?, ?)
       ON CONFLICT(pool_group) DO UPDATE SET fetched_at = excluded.fetched_at, record_count = excluded.record_count`
    ).run(safePool, now, sliced.length);

    logOperation(
      "fetch_catalogue_pool",
      `Synchronized ${sliced.length} GP records from CelesTrak GROUP=${safePool}`,
      "OK"
    );

    return {
      success: true,
      pool: safePool,
      records: sliced.map((gp) => ({
        norad_id: String(gp.NORAD_CAT_ID),
        name: gp.OBJECT_NAME.trim(),
        object_id: gp.OBJECT_ID ?? "",
        epoch: gp.EPOCH ?? "",
        source: "CelesTrak Public GP (OMM JSON)",
        fetched_at: now,
        gp,
        from_cache: false,
      })),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown network error";
    const cachedRows = db
      .prepare(`SELECT * FROM gp_cache WHERE pool_group = ? LIMIT ?`)
      .all(safePool, maxRecords) as Array<{
      norad_id: string;
      object_name: string;
      object_id: string;
      epoch: string;
      raw_json: string;
      source: string;
      fetched_at: string;
    }>;
    if (cachedRows.length > 0) {
      return {
        success: true,
        pool: safePool,
        records: cachedRows.map((row) => ({
          norad_id: row.norad_id,
          name: row.object_name,
          object_id: row.object_id,
          epoch: row.epoch,
          source: `${row.source} (cached fallback)`,
          fetched_at: row.fetched_at,
          gp: JSON.parse(row.raw_json) as CelesTrakGP,
          from_cache: true,
        })),
      };
    }
    return {
      success: false,
      pool: safePool,
      records: [],
      error: `Failed to fetch CelesTrak pool "${safePool}": ${msg}`,
    };
  }
}
