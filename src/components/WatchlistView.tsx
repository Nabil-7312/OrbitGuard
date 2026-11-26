import React, { useState } from "react";
import { Play, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import type {
  OrbitalDataRecord,
  OrbitalValidationResult,
  WatchlistItem,
} from "../types/orbitguard";
import { formatQualityLabel } from "./ScreeningWorkspace";

interface WatchlistViewProps {
  watchlist: WatchlistItem[];
  onRefreshWatchlist: () => void;
  onSelectForScreening: (noradId: string) => void;
}

export const WatchlistView: React.FC<WatchlistViewProps> = ({
  watchlist,
  onRefreshWatchlist,
  onSelectForScreening,
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<
    Array<{
      norad_id: string;
      name: string;
      object_id: string;
      epoch: string;
      inclination_deg: number;
      mean_motion: number;
      source: string;
    }>
  >([]);
  const [addingId, setAddingId] = useState<string | null>(null);
  const [inspectingId, setInspectingId] = useState<string | null>(null);
  const [inspectedData, setInspectedData] = useState<{
    orbital_data: OrbitalDataRecord;
    validation: OrbitalValidationResult;
  } | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;
    setSearchLoading(true);
    setSearchError(null);
    try {
      const res = await fetch(`/api/catalogue/search?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      if (!res.ok || !data.success) {
        setSearchError(data.error || "Satellite could not be identified in CelesTrak.");
        setSearchResults([]);
      } else {
        setSearchResults(data.matches ?? []);
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : "Catalogue query failed.");
    } finally {
      setSearchLoading(false);
    }
  };

  const handleAddToWatchlist = async (noradId: string) => {
    setAddingId(noradId);
    try {
      const res = await fetch("/api/watchlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ norad_id: noradId }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setSearchError(data.error || "Could not add satellite to watchlist.");
      } else {
        onRefreshWatchlist();
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : "Failed to save watchlist entry.");
    } finally {
      setAddingId(null);
    }
  };

  const handleRemove = async (noradId: string) => {
    await fetch(`/api/watchlist/${encodeURIComponent(noradId)}`, {
      method: "DELETE",
    });
    if (inspectedData?.orbital_data.norad_id === noradId) {
      setInspectedData(null);
    }
    onRefreshWatchlist();
  };

  const handleInspect = async (noradId: string, refresh = false) => {
    setInspectingId(noradId);
    setInspectError(null);
    try {
      const res = await fetch(
        `/api/orbital/${encodeURIComponent(noradId)}${refresh ? "?refresh=1" : ""}`
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        setInspectError(data.error || "Orbital GP data unavailable.");
        setInspectedData(null);
      } else {
        setInspectedData({
          orbital_data: data.orbital_data,
          validation: data.validation,
        });
      }
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : "Failed to inspect orbital data.");
    } finally {
      setInspectingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Live CelesTrak Catalogue Search */}
      <div className="bg-[#0E131D] border border-slate-800 rounded-lg p-5 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-100">
            CelesTrak Satellite Catalogue Lookup
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Search live CelesTrak GP records by satellite name or NORAD ID to verify identities before adding to your monitored watchlist.
          </p>
        </div>

        <form onSubmit={handleSearch} className="flex flex-col sm:flex-row gap-3">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Enter NORAD ID (e.g. 25544, 43013) or satellite name (e.g. STARLINK-1007, AQUA)"
            className="flex-1 bg-[#07090E] border border-slate-700 rounded-md px-3.5 py-2 text-sm text-slate-100 placeholder:text-slate-500 font-mono focus:outline-none focus:border-cyan-500"
          />
          <button
            type="submit"
            disabled={searchLoading}
            className="px-4 py-2 bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-semibold text-sm rounded-md flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
          >
            <Search className="w-4 h-4" />
            {searchLoading ? "Searching CelesTrak..." : "Search Catalogue"}
          </button>
        </form>

        {searchError && <p className="text-xs text-rose-400">{searchError}</p>}

        {searchResults.length > 0 && (
          <div className="overflow-x-auto border border-slate-800 rounded-md">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#07090E] text-slate-400 font-mono uppercase border-b border-slate-800">
                <tr>
                  <th className="px-4 py-2.5">Object Name</th>
                  <th className="px-4 py-2.5">NORAD ID</th>
                  <th className="px-4 py-2.5">COSPAR ID</th>
                  <th className="px-4 py-2.5 text-right">Inclination</th>
                  <th className="px-4 py-2.5 text-right">Mean Motion</th>
                  <th className="px-4 py-2.5">Epoch</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800 font-mono tabular-nums">
                {searchResults.map((sat) => {
                  const inWatchlist = watchlist.some(
                    (w) => w.norad_id === sat.norad_id
                  );
                  return (
                    <tr key={sat.norad_id} className="hover:bg-slate-800/40">
                      <td className="px-4 py-2.5 font-sans font-medium text-slate-100">
                        {sat.name}
                      </td>
                      <td className="px-4 py-2.5 text-cyan-400">{sat.norad_id}</td>
                      <td className="px-4 py-2.5 text-slate-300">{sat.object_id || "—"}</td>
                      <td className="px-4 py-2.5 text-right text-slate-300">
                        {sat.inclination_deg.toFixed(2)}°
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-300">
                        {sat.mean_motion.toFixed(4)} rev/d
                      </td>
                      <td className="px-4 py-2.5 text-slate-400">{sat.epoch}</td>
                      <td className="px-4 py-2.5 text-right">
                        {inWatchlist ? (
                          <span className="text-emerald-400 font-sans">On Watchlist</span>
                        ) : (
                          <button
                            type="button"
                            disabled={addingId === sat.norad_id}
                            onClick={() => handleAddToWatchlist(sat.norad_id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 rounded text-xs font-sans whitespace-nowrap shrink-0"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            {addingId === sat.norad_id ? "Adding..." : "Add"}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Active Watchlist & GP Inspector Split */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.3fr_1fr] gap-6 items-start">
        <div className="bg-[#0E131D] border border-slate-800 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800">
            <h3 className="text-sm font-semibold text-slate-100">
              Monitored Satellite Watchlist ({watchlist.length})
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              On-demand monitoring list stored in local SQLite. Screening runs when triggered by the operator.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#07090E] text-slate-400 font-mono uppercase border-b border-slate-800">
                <tr>
                  <th className="px-4 py-2.5">Satellite</th>
                  <th className="px-4 py-2.5">NORAD ID</th>
                  <th className="px-4 py-2.5">Category</th>
                  <th className="px-4 py-2.5">Last Screened</th>
                  <th className="px-4 py-2.5 text-right">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800 font-mono tabular-nums">
                {watchlist.map((item) => (
                  <tr key={item.norad_id} className="hover:bg-slate-800/40">
                    <td className="px-4 py-3 font-sans">
                      <div className="font-medium text-slate-100">{item.name}</div>
                      {item.object_id && (
                        <div className="text-xs text-slate-400 font-mono">
                          {item.object_id}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-cyan-400">{item.norad_id}</td>
                    <td className="px-4 py-3 font-sans text-slate-300">
                      {item.category}
                    </td>
                    <td className="px-4 py-3 text-slate-400">
                      {item.last_screened_at
                        ? item.last_screened_at.slice(0, 19).replace("T", " ") + "Z"
                        : "Never"}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleInspect(item.norad_id, false)}
                          className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded border border-slate-700 font-sans whitespace-nowrap shrink-0"
                        >
                          {inspectingId === item.norad_id ? "..." : "Inspect GP"}
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectForScreening(item.norad_id)}
                          className="px-2.5 py-1 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 rounded border border-cyan-500/30 font-sans inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                        >
                          <Play className="w-3 h-3" />
                          Screen
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemove(item.norad_id)}
                          title="Remove from watchlist"
                          className="p-1.5 text-slate-400 hover:text-rose-400 rounded hover:bg-slate-800"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Live GP & SGP4 Validation Inspector */}
        <div className="bg-[#0E131D] border border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">
              Orbital Element & Validation Inspector
            </h3>
            {inspectedData && (
              <button
                type="button"
                onClick={() =>
                  handleInspect(inspectedData.orbital_data.norad_id, true)
                }
                className="text-xs text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <RefreshCw className="w-3 h-3" />
                Refresh Live
              </button>
            )}
          </div>

          {inspectError && (
            <div className="text-xs text-rose-400 bg-rose-950/30 border border-rose-800/60 rounded p-3">
              {inspectError}
            </div>
          )}

          {!inspectedData ? (
            <p className="text-xs text-slate-400 py-8 text-center">
              Select "Inspect GP" on any watchlist satellite to retrieve live CelesTrak OMM orbital elements and validate SGP4 propagation readiness.
            </p>
          ) : (
            <div className="space-y-4 text-xs">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div>
                  <div className="text-sm font-semibold text-slate-100">
                    {inspectedData.orbital_data.name}
                  </div>
                  <div className="text-slate-400 font-mono">
                    NORAD {inspectedData.orbital_data.norad_id} ·{" "}
                    {inspectedData.orbital_data.source}
                  </div>
                </div>
                <span
                  className={`font-mono font-semibold ${
                    formatQualityLabel(inspectedData.validation.status).cls
                  }`}
                >
                  {formatQualityLabel(inspectedData.validation.status).glyph}{" "}
                  {inspectedData.validation.status}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 font-mono tabular-nums">
                <div>
                  <span className="text-slate-400 block">Epoch</span>
                  <span className="text-slate-100">
                    {inspectedData.orbital_data.epoch}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 block">Data Age</span>
                  <span className="text-slate-100">
                    {inspectedData.validation.age_hours ?? "N/A"} h
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 block">Apogee / Perigee</span>
                  <span className="text-slate-100">
                    {inspectedData.validation.apogee_km} /{" "}
                    {inspectedData.validation.perigee_km} km
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 block">Orbital Period</span>
                  <span className="text-slate-100">
                    {inspectedData.validation.period_min} min
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 block">Inclination</span>
                  <span className="text-slate-100">
                    {inspectedData.orbital_data.gp.INCLINATION.toFixed(4)}°
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 block">Eccentricity</span>
                  <span className="text-slate-100">
                    {inspectedData.orbital_data.gp.ECCENTRICITY.toFixed(7)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 block">Mean Motion</span>
                  <span className="text-slate-100">
                    {inspectedData.orbital_data.gp.MEAN_MOTION.toFixed(6)} rev/d
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 block">BSTAR Drag</span>
                  <span className="text-slate-100">
                    {inspectedData.orbital_data.gp.BSTAR.toExponential(3)}
                  </span>
                </div>
              </div>

              {inspectedData.validation.warnings.length > 0 && (
                <div className="border-t border-slate-800 pt-3 space-y-1 text-amber-300/90">
                  {inspectedData.validation.warnings.map((w, idx) => (
                    <div key={idx}>· {w}</div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
