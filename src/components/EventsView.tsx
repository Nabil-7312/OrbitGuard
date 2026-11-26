import React, { useEffect, useState } from "react";
import { Box, Download, Mail, Sparkles } from "lucide-react";
import type {
  ConjunctionEncounterData,
  SavedEventRecord,
} from "../types/orbitguard";
import { Orbital3DViewport } from "./Orbital3DViewport";
import { formatQualityLabel, formatScreeningLabel } from "./ScreeningWorkspace";

interface EventsViewProps {
  events: SavedEventRecord[];
  selectedEventId: string | null;
  onSelectEventId: (id: string) => void;
  onRefreshEvents: () => void;
  onPrepareAlert: (eventId: string, recipientEmail: string) => Promise<void>;
}

export const EventsView: React.FC<EventsViewProps> = ({
  events,
  selectedEventId,
  onSelectEventId,
  onRefreshEvents,
  onPrepareAlert,
}) => {
  const [snapshots, setSnapshots] = useState<
    Array<{
      id: number;
      miss_distance_km: number | null;
      tca_utc: string | null;
      relative_velocity_km_s: number | null;
      screening_status: string;
      data_epoch: string | null;
      recorded_at: string;
    }>
  >([]);
  const [showJson, setShowJson] = useState(false);
  const [explaining, setExplaining] = useState(false);
  const [explainLang, setExplainLang] = useState<"en" | "ta" | "tanglish">("en");
  const [explainError, setExplainError] = useState<string | null>(null);
  const [recipientEmail, setRecipientEmail] = useState("s.b.varmancse@gmail.com");
  const [preparingAlert, setPreparingAlert] = useState(false);
  const [show3D, setShow3D] = useState(false);
  const [eventEncounter, setEventEncounter] =
    useState<ConjunctionEncounterData | null>(null);
  const [loading3D, setLoading3D] = useState(false);
  const [error3D, setError3D] = useState<string | null>(null);

  const activeEvent =
    events.find((e) => e.event_id === selectedEventId) ?? events[0] ?? null;

  useEffect(() => {
    setShow3D(false);
    setEventEncounter(null);
    setError3D(null);
    if (!activeEvent) {
      setSnapshots([]);
      return;
    }
    fetch(`/api/events/${encodeURIComponent(activeEvent.event_id)}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.success && Array.isArray(d.snapshots)) {
          setSnapshots(d.snapshots);
        }
      })
      .catch(() => {});
  }, [activeEvent?.event_id, activeEvent?.updated_at]);

  const handleToggle3D = async () => {
    if (!activeEvent) return;
    if (show3D) {
      setShow3D(false);
      return;
    }
    setShow3D(true);
    if (eventEncounter || !activeEvent.tca_utc) return;
    setLoading3D(true);
    setError3D(null);
    try {
      const res = await fetch(
        `/api/conjunction/encounter?primary=${encodeURIComponent(
          activeEvent.primary_norad_id
        )}&secondary=${encodeURIComponent(
          activeEvent.secondary_norad_id
        )}&tca=${encodeURIComponent(activeEvent.tca_utc)}`
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError3D(data.error || "Unable to propagate 3D encounter trajectories.");
      } else {
        setEventEncounter(data.encounter);
      }
    } catch (err) {
      setError3D(err instanceof Error ? err.message : "Failed to load 3D encounter.");
    } finally {
      setLoading3D(false);
    }
  };

  const handleExplain = async () => {
    if (!activeEvent) return;
    setExplaining(true);
    setExplainError(null);
    try {
      const res = await fetch(
        `/api/events/${encodeURIComponent(activeEvent.event_id)}/explain`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ language: explainLang }),
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        setExplainError(data.error || "Failed to generate AI explanation.");
      } else {
        onRefreshEvents();
      }
    } catch (err) {
      setExplainError(err instanceof Error ? err.message : "Request failed.");
    } finally {
      setExplaining(false);
    }
  };

  const handleDownloadJson = () => {
    if (!activeEvent) return;
    const blob = new Blob([JSON.stringify(activeEvent.report, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeEvent.event_id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] gap-6 items-start">
      {/* Saved Events List */}
      <div className="bg-[#0E131D] border border-slate-800 rounded-lg overflow-hidden">
        <div className="px-4 py-3.5 border-b border-slate-800">
          <h2 className="text-sm font-semibold text-slate-100">
            Recorded Conjunction Events ({events.length})
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Persisted SGP4 screenings and event-change records.
          </p>
        </div>

        {events.length === 0 ? (
          <div className="p-6 text-xs text-slate-400 text-center">
            No conjunction events recorded yet. Run SGP4 screening to analyze and store events.
          </div>
        ) : (
          <div className="divide-y divide-slate-800 max-h-[680px] overflow-y-auto">
            {events.map((ev) => {
              const st = formatScreeningLabel(ev.screening_status);
              const isSelected = activeEvent?.event_id === ev.event_id;
              return (
                <button
                  key={ev.event_id}
                  type="button"
                  onClick={() => onSelectEventId(ev.event_id)}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    isSelected ? "bg-cyan-500/10" : "hover:bg-slate-800/40"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-100 truncate">
                      {ev.primary_name} / {ev.secondary_name}
                    </span>
                    <span className={`font-mono font-semibold shrink-0 ${st.cls}`}>
                      {st.glyph} {ev.screening_status}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-xs font-mono tabular-nums text-slate-400">
                    <span>
                      {ev.miss_distance_km !== null
                        ? `${ev.miss_distance_km.toFixed(3)} km`
                        : "N/A"}
                    </span>
                    <span>·</span>
                    <span>{ev.event_status}</span>
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono text-slate-500 truncate">
                    {ev.tca_utc ?? ev.updated_at}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Structured Event Report & JSON Viewer */}
      <div className="space-y-6 min-w-0">
        {!activeEvent ? (
          <div className="bg-[#0E131D] border border-slate-800 rounded-lg p-12 text-center text-sm text-slate-400">
            Select a recorded conjunction event to inspect its structured analysis report, historical context, and machine-readable JSON output.
          </div>
        ) : (
          <>
            <div className="bg-[#0E131D] border border-slate-800 rounded-lg p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <div className="text-xs font-mono text-slate-400">
                    {activeEvent.event_id} · {activeEvent.event_status} · Human Review Required
                  </div>
                  <h2 className="text-xl font-semibold text-slate-100 mt-1">
                    {activeEvent.primary_name} ({activeEvent.primary_norad_id}) vs{" "}
                    {activeEvent.secondary_name} ({activeEvent.secondary_norad_id})
                  </h2>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowJson((v) => !v)}
                    className="px-3 py-1.5 text-xs font-mono bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded whitespace-nowrap shrink-0"
                  >
                    {showJson ? "Hide Section 11 JSON" : "View Section 11 JSON"}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadJson}
                    className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export JSON
                  </button>
                </div>
              </div>

              {/* Kinematics & Quality Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 font-mono tabular-nums text-xs">
                <div>
                  <div className="text-slate-400 uppercase">Miss Distance</div>
                  <div className="text-lg font-semibold text-slate-100 mt-1">
                    {activeEvent.miss_distance_km !== null
                      ? `${activeEvent.miss_distance_km.toFixed(3)} km`
                      : "Unavailable"}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400 uppercase">TCA (UTC)</div>
                  <div className="text-sm font-semibold text-slate-100 mt-1">
                    {activeEvent.tca_utc ?? "Unavailable"}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400 uppercase">Relative Velocity</div>
                  <div className="text-lg font-semibold text-slate-100 mt-1">
                    {activeEvent.relative_velocity_km_s !== null
                      ? `${activeEvent.relative_velocity_km_s.toFixed(3)} km/s`
                      : "Unavailable"}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400 uppercase">Collision Prob (Pc)</div>
                  <div className="text-sm font-semibold text-amber-300 mt-1">
                    {activeEvent.collision_probability ?? "Not Established"}
                  </div>
                </div>
              </div>

              {/* Interactive 3D SGP4 Encounter Viewer Toggle */}
              <div className="pt-3 border-t border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <div className="text-xs font-mono uppercase text-slate-400">
                    3D SGP4 Conjunction Geometry
                  </div>
                  <button
                    type="button"
                    onClick={handleToggle3D}
                    className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700 rounded inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Box className="w-3.5 h-3.5" />
                    {show3D ? "Hide 3D Visualization" : "Launch 3D Encounter View"}
                  </button>
                </div>
                {error3D && (
                  <p className="text-xs text-rose-400">{error3D}</p>
                )}
                {show3D && (
                  <Orbital3DViewport
                    primaryName={activeEvent.primary_name}
                    primaryNoradId={activeEvent.primary_norad_id}
                    primaryTrack={[]}
                    encounter={eventEncounter}
                    encounterLoading={loading3D}
                  />
                )}
              </div>

              {/* Screening & Data Quality */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-slate-800 text-xs">
                <div className="space-y-2">
                  <div className="font-mono uppercase text-slate-400">
                    Screening Classification
                  </div>
                  <div
                    className={`font-mono font-semibold text-sm ${
                      formatScreeningLabel(activeEvent.screening_status).cls
                    }`}
                  >
                    {formatScreeningLabel(activeEvent.screening_status).glyph}{" "}
                    {activeEvent.screening_status} (
                    {activeEvent.criteria_version ?? "UNCLASSIFIED"})
                  </div>
                  <p className="text-slate-300 leading-relaxed">
                    {activeEvent.screening_reason}
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="font-mono uppercase text-slate-400">
                    Data Quality Assessment
                  </div>
                  <div
                    className={`font-mono font-semibold text-sm ${
                      formatQualityLabel(activeEvent.data_quality_status).cls
                    }`}
                  >
                    {formatQualityLabel(activeEvent.data_quality_status).glyph}{" "}
                    {activeEvent.data_quality_status}
                  </div>
                  <div className="font-mono text-slate-400">
                    Source: {activeEvent.report.data_quality.source} · Epoch:{" "}
                    {activeEvent.report.data_quality.epoch}
                  </div>
                  <ul className="text-amber-300/90 space-y-1">
                    {activeEvent.report.data_quality.warnings.map((w, i) => (
                      <li key={i}>· {w}</li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* AI Explanation Section */}
              <div className="pt-4 border-t border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs font-mono uppercase text-slate-400">
                    Explainable AI Assessment
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={explainLang}
                      onChange={(e) =>
                        setExplainLang(
                          e.target.value as "en" | "ta" | "tanglish"
                        )
                      }
                      className="bg-[#07090E] border border-slate-700 rounded px-2.5 py-1 text-xs text-slate-200"
                    >
                      <option value="en">English</option>
                      <option value="ta">தமிழ் (Tamil)</option>
                      <option value="tanglish">Tanglish</option>
                    </select>
                    <button
                      type="button"
                      disabled={explaining}
                      onClick={handleExplain}
                      className="px-3 py-1.5 text-xs font-medium bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 rounded inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {explaining
                        ? "Generating..."
                        : activeEvent.ai_explanation
                        ? "Regenerate Explanation"
                        : "Generate AI Explanation"}
                    </button>
                  </div>
                </div>

                {explainError && (
                  <p className="text-xs text-rose-400">{explainError}</p>
                )}

                {activeEvent.ai_explanation ? (
                  <p className="text-sm text-slate-200 leading-relaxed bg-[#07090E] border border-slate-800 rounded p-4">
                    {activeEvent.ai_explanation}
                  </p>
                ) : (
                  <p className="text-xs text-slate-400">
                    Click "Generate AI Explanation" to produce a plain-language summary in English, Tamil, or Tanglish grounded strictly on SGP4 telemetry.
                  </p>
                )}
              </div>

              {/* Historical & Experimental ML */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-slate-800 text-xs">
                <div className="space-y-2">
                  <div className="font-mono uppercase text-slate-400">
                    Historical Context (ESA Kelvins / SOCRATES)
                  </div>
                  <p className="text-slate-300 leading-relaxed">
                    {activeEvent.report.historical_analysis.summary}
                  </p>
                  {activeEvent.report.historical_analysis.limitations?.map(
                    (lim, idx) => (
                      <div key={idx} className="text-slate-400">
                        · {lim}
                      </div>
                    )
                  )}
                </div>

                <div className="space-y-2">
                  <div className="font-mono uppercase text-slate-400">
                    Experimental ML Attention Score
                  </div>
                  <div className="font-mono text-slate-200">
                    Model: {activeEvent.report.ml_analysis.model_name} · Score:{" "}
                    <span className="text-cyan-400 font-semibold">
                      {activeEvent.report.ml_analysis.model_score ?? "N/A"}
                    </span>
                  </div>
                  {activeEvent.report.ml_analysis.limitations.map((lim, idx) => (
                    <div key={idx} className="text-amber-300/80">
                      · {lim}
                    </div>
                  ))}
                </div>
              </div>

              {/* Prepare Notification Action */}
              <div className="pt-4 border-t border-slate-800 flex flex-wrap items-center justify-between gap-4">
                <div className="text-xs text-slate-400">
                  Notification status:{" "}
                  <span className="font-mono text-slate-200">
                    {activeEvent.report.notification.status}
                  </span>{" "}
                  (Operator approval required before sending)
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="email"
                    value={recipientEmail}
                    onChange={(e) => setRecipientEmail(e.target.value)}
                    placeholder="operator@domain.org"
                    className="bg-[#07090E] border border-slate-700 rounded px-3 py-1.5 text-xs text-slate-100 font-mono w-56 focus:outline-none focus:border-cyan-500"
                  />
                  <button
                    type="button"
                    disabled={preparingAlert}
                    onClick={async () => {
                      setPreparingAlert(true);
                      try {
                        await onPrepareAlert(activeEvent.event_id, recipientEmail);
                      } finally {
                        setPreparingAlert(false);
                      }
                    }}
                    className="px-3.5 py-1.5 text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 rounded inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Mail className="w-3.5 h-3.5" />
                    {preparingAlert ? "Drafting..." : "Prepare Email Draft"}
                  </button>
                </div>
              </div>

              {/* Optional Machine-Readable JSON Viewer */}
              {showJson && (
                <div className="pt-4 border-t border-slate-800">
                  <pre className="bg-[#07090E] border border-slate-800 rounded p-4 text-xs font-mono text-cyan-200 overflow-x-auto max-h-96">
                    {JSON.stringify(activeEvent.report, null, 2)}
                  </pre>
                </div>
              )}
            </div>

            {/* Event Snapshot Change Detection History */}
            <div className="bg-[#0E131D] border border-slate-800 rounded-lg overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-800">
                <h3 className="text-sm font-semibold text-slate-100">
                  Prediction Change History ({snapshots.length} snapshots)
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono tabular-nums">
                  <thead className="bg-[#07090E] text-slate-400 uppercase border-b border-slate-800">
                    <tr>
                      <th className="px-4 py-2">Recorded (UTC)</th>
                      <th className="px-4 py-2 text-right">Miss Distance</th>
                      <th className="px-4 py-2 text-right">Rel. Velocity</th>
                      <th className="px-4 py-2">TCA (UTC)</th>
                      <th className="px-4 py-2">Screening</th>
                      <th className="px-4 py-2">Data Epoch</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {snapshots.map((snap) => (
                      <tr key={snap.id}>
                        <td className="px-4 py-2 text-slate-300">
                          {snap.recorded_at}
                        </td>
                        <td className="px-4 py-2 text-right text-slate-100">
                          {snap.miss_distance_km !== null
                            ? `${snap.miss_distance_km.toFixed(3)} km`
                            : "—"}
                        </td>
                        <td className="px-4 py-2 text-right text-slate-300">
                          {snap.relative_velocity_km_s !== null
                            ? `${snap.relative_velocity_km_s.toFixed(3)} km/s`
                            : "—"}
                        </td>
                        <td className="px-4 py-2 text-slate-300">
                          {snap.tca_utc ?? "—"}
                        </td>
                        <td className="px-4 py-2 text-slate-200">
                          {snap.screening_status}
                        </td>
                        <td className="px-4 py-2 text-slate-400">
                          {snap.data_epoch ?? "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
