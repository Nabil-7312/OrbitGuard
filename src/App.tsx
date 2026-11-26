import { useCallback, useEffect, useState } from "react";
import type { User } from "firebase/auth";
import type {
  ConjunctionCandidate,
  ConjunctionEncounterData,
  EmailAlertRecord,
  OrbitalDataRecord,
  OrbitalValidationResult,
  PropagatedPoint,
  SavedEventRecord,
  ScreeningPolicy,
  WatchlistItem,
} from "./types/orbitguard";
import {
  clearAccessToken,
  googleSignIn,
  initAuth,
  logout as gmailLogout,
} from "./lib/gmailAuth";
import { ScreeningWorkspace } from "./components/ScreeningWorkspace";
import { WatchlistView } from "./components/WatchlistView";
import { EventsView } from "./components/EventsView";
import { AlertsView } from "./components/AlertsView";
import { AssistantView } from "./components/AssistantView";

type ActiveTab = "screening" | "watchlist" | "events" | "alerts" | "assistant";

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("screening");
  const [utcClock, setUtcClock] = useState<string>(() =>
    new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC"
  );

  const [watchlist, setWatchlist] = useState<WatchlistItem[]>([]);
  const [events, setEvents] = useState<SavedEventRecord[]>([]);
  const [alerts, setAlerts] = useState<EmailAlertRecord[]>([]);
  const [policy, setPolicy] = useState<ScreeningPolicy | null>(null);
  const [smtpConfigured, setSmtpConfigured] = useState(false);
  const [smtpInvalidHost, setSmtpInvalidHost] = useState(false);
  const [gmailUser, setGmailUser] = useState<User | null>(null);
  const [gmailAccessToken, setGmailAccessToken] = useState<string | null>(null);
  const [gmailAuthLoading, setGmailAuthLoading] = useState(false);

  const [selectedNoradId, setSelectedNoradId] = useState("25544");
  const [selectedPool, setSelectedPool] = useState("stations");
  const [windowHours, setWindowHours] = useState(24);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);

  const [screeningLoading, setScreeningLoading] = useState(false);
  const [screeningError, setScreeningError] = useState<string | null>(null);
  const [screeningResult, setScreeningResult] = useState<{
    primary: OrbitalDataRecord;
    primary_validation: OrbitalValidationResult;
    pool: string;
    window_hours: number;
    screened_objects_count: number;
    altitude_filtered_count: number;
    candidates: ConjunctionCandidate[];
    primary_track: PropagatedPoint[];
    secondary_track: PropagatedPoint[];
    initial_encounter?: ConjunctionEncounterData | null;
  } | null>(null);

  const [toastBanner, setToastBanner] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  // Real UTC telemetry clock
  useEffect(() => {
    const id = setInterval(() => {
      setUtcClock(new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC");
    }, 1000);
    return () => clearInterval(id);
  }, []);

  // Client-side Firebase Auth listener for Gmail OAuth (in-memory token only)
  useEffect(() => {
    return initAuth(
      (user, token) => {
        setGmailUser(user);
        setGmailAccessToken(token);
      },
      () => {
        setGmailUser(null);
        setGmailAccessToken(null);
      }
    );
  }, []);

  const handleGmailSignIn = useCallback(async (): Promise<string | null> => {
    setGmailAuthLoading(true);
    try {
      const result = await googleSignIn();
      setGmailUser(result.user);
      setGmailAccessToken(result.accessToken);
      setToastBanner({
        type: "ok",
        text: `Gmail connected (${result.user.email ?? "Google Account"}). You can now send approved conjunction alerts.`,
      });
      return result.accessToken;
    } catch (err) {
      setToastBanner({
        type: "err",
        text: err instanceof Error ? err.message : "Google sign-in failed.",
      });
      return null;
    } finally {
      setGmailAuthLoading(false);
    }
  }, []);

  const handleGmailSignOut = useCallback(async () => {
    await gmailLogout();
    setGmailUser(null);
    setGmailAccessToken(null);
    setToastBanner({
      type: "ok",
      text: "Disconnected Gmail sender session.",
    });
  }, []);

  const handleGmailTokenExpired = useCallback(() => {
    clearAccessToken();
    setGmailUser(null);
    setGmailAccessToken(null);
  }, []);

  const refreshMetadata = useCallback(async () => {
    try {
      const [hRes, pRes, wRes, eRes, aRes] = await Promise.all([
        fetch("/api/health"),
        fetch("/api/policy"),
        fetch("/api/watchlist"),
        fetch("/api/events"),
        fetch("/api/alerts"),
      ]);
      const [hData, pData, wData, eData, aData] = await Promise.all([
        hRes.json(),
        pRes.json(),
        wRes.json(),
        eRes.json(),
        aRes.json(),
      ]);
      if (hData.ok) {
        setSmtpConfigured(Boolean(hData.smtp_configured));
        setSmtpInvalidHost(Boolean(hData.smtp_invalid_host));
      }
      if (pData.success) setPolicy(pData.policy);
      if (wData.success) setWatchlist(wData.items ?? []);
      if (eData.success) setEvents(eData.events ?? []);
      if (aData.success) setAlerts(aData.alerts ?? []);
    } catch {
      // Transient fetch errors handled gracefully on individual actions
    }
  }, []);

  const runScreening = useCallback(
    async (noradOverride?: string, forceRefresh = false) => {
      const targetId = noradOverride ?? selectedNoradId;
      setScreeningLoading(true);
      setScreeningError(null);
      try {
        const res = await fetch("/api/screen", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            norad_id: targetId,
            pool: selectedPool,
            window_hours: windowHours,
            force_refresh: forceRefresh,
            threshold_search_km: 350,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          setScreeningError(data.error || "SGP4 screening could not complete.");
        } else {
          setScreeningResult(data);
          await refreshMetadata();
        }
      } catch (err) {
        setScreeningError(
          err instanceof Error ? err.message : "Network error during orbital screening."
        );
      } finally {
        setScreeningLoading(false);
      }
    },
    [selectedNoradId, selectedPool, windowHours, refreshMetadata]
  );

  useEffect(() => {
    refreshMetadata();
    runScreening("25544", false);
  }, []); // Initial load on mount

  const handleTogglePolicy = async (enabled: boolean) => {
    try {
      const res = await fetch("/api/policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      const data = await res.json();
      if (data.success) {
        setPolicy(data.policy);
        setToastBanner({
          type: "ok",
          text: enabled
            ? `Screening policy ${data.policy.criteria_version} enabled.`
            : "Screening criteria disabled — new analyses will classify as UNCLASSIFIED.",
        });
      }
    } catch {
      setToastBanner({ type: "err", text: "Failed to update policy." });
    }
  };

  const handlePrepareAlert = async (
    eventId: string,
    recipientEmail = "s.b.varmancse@gmail.com"
  ) => {
    try {
      const res = await fetch("/api/alerts/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event_id: eventId,
          recipient_email: recipientEmail,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setToastBanner({
          type: "err",
          text: data.error || "Failed to draft email alert.",
        });
      } else {
        await refreshMetadata();
        setActiveTab("alerts");
        setToastBanner({
          type: "ok",
          text:
            data.duplicate_warning ||
            `Prepared draft ${data.alert.alert_id}. Review and approve before sending.`,
        });
      }
    } catch (err) {
      setToastBanner({
        type: "err",
        text: err instanceof Error ? err.message : "Error preparing alert draft.",
      });
    }
  };

  const navItems: Array<{ id: ActiveTab; label: string }> = [
    { id: "screening", label: "Screening" },
    { id: "watchlist", label: "Watchlist" },
    { id: "events", label: "Events" },
    { id: "alerts", label: "Alerts" },
    { id: "assistant", label: "Assistant" },
  ];

  const activeTargetName =
    watchlist.find((w) => w.norad_id === selectedNoradId)?.name ??
    screeningResult?.primary.name ??
    `NORAD ${selectedNoradId}`;

  return (
    <div className="min-h-screen bg-[#07090E] text-slate-100 flex flex-col">
      {/* 3-Zone Top Bar Contract */}
      <header className="border-b border-slate-800 bg-[#07090E]">
        <div className="max-w-[1440px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-element Brand Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab("screening")}
            className="text-lg font-semibold tracking-tight text-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
          >
            OrbitGuard AI
          </button>

          {/* Zone 2: 5 concise single-line text nav links */}
          <nav className="flex items-center gap-6 overflow-x-auto">
            {navItems.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                    isActive
                      ? "text-cyan-400 border-cyan-400"
                      : "text-slate-400 border-transparent hover:text-slate-100 hover:border-slate-600"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 Primary CTA */}
          <div className="shrink-0">
            <button
              type="button"
              disabled={screeningLoading}
              onClick={() => {
                setActiveTab("screening");
                runScreening(selectedNoradId, false);
              }}
              className="px-4 py-2 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              {screeningLoading ? "Propagating..." : "Run Screening"}
            </button>
          </div>
        </div>
      </header>

      {/* Top Telemetry Ribbon (40px) */}
      <div className="border-b border-slate-800/80 bg-[#0B0E17]">
        <div className="max-w-[1440px] mx-auto px-6 h-10 flex items-center justify-between gap-4 text-xs font-mono tabular-nums text-slate-400 overflow-x-auto">
          <div className="flex items-center gap-3 whitespace-nowrap shrink-0">
            <span className="text-slate-200">{utcClock}</span>
            <span aria-hidden="true">·</span>
            <span>
              TARGET:{" "}
              <span className="text-cyan-400">
                {selectedNoradId} ({activeTargetName})
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              POLICY:{" "}
              <span className="text-slate-200">
                {policy?.enabled ? policy.criteria_version : "UNCONFIGURED"}
              </span>
            </span>
          </div>
          <div className="flex items-center gap-3 whitespace-nowrap shrink-0">
            <span>SOURCE: CelesTrak Public GP</span>
            <span aria-hidden="true">·</span>
            <span>ENGINE: SGP4/SDP4</span>
          </div>
        </div>
      </div>

      {/* Transient Operator Feedback Banner */}
      {toastBanner && (
        <div className="max-w-[1440px] w-full mx-auto px-6 pt-4">
          <div
            className={`px-4 py-2.5 rounded-md border text-xs flex items-center justify-between gap-4 ${
              toastBanner.type === "ok"
                ? "bg-emerald-950/30 border-emerald-800/70 text-emerald-200"
                : "bg-rose-950/30 border-rose-800/70 text-rose-200"
            }`}
          >
            <span>{toastBanner.text}</span>
            <button
              type="button"
              onClick={() => setToastBanner(null)}
              className="text-slate-400 hover:text-slate-100 font-mono"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main Content Container */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-6">
        {activeTab === "screening" && (
          <ScreeningWorkspace
            watchlist={watchlist}
            policy={policy}
            selectedNoradId={selectedNoradId}
            onSelectNoradId={setSelectedNoradId}
            selectedPool={selectedPool}
            onSelectPool={setSelectedPool}
            windowHours={windowHours}
            onChangeWindowHours={setWindowHours}
            screeningLoading={screeningLoading}
            screeningError={screeningError}
            screeningResult={screeningResult}
            onRunScreening={(forceRefresh) =>
              runScreening(selectedNoradId, Boolean(forceRefresh))
            }
            onTogglePolicyEnabled={handleTogglePolicy}
            onOpenEventReport={(eventId) => {
              setSelectedEventId(eventId);
              setActiveTab("events");
            }}
            onPrepareAlert={(eventId) => handlePrepareAlert(eventId)}
          />
        )}

        {activeTab === "watchlist" && (
          <WatchlistView
            watchlist={watchlist}
            onRefreshWatchlist={refreshMetadata}
            onSelectForScreening={(noradId) => {
              setSelectedNoradId(noradId);
              setActiveTab("screening");
              runScreening(noradId, false);
            }}
          />
        )}

        {activeTab === "events" && (
          <EventsView
            events={events}
            selectedEventId={selectedEventId}
            onSelectEventId={setSelectedEventId}
            onRefreshEvents={refreshMetadata}
            onPrepareAlert={handlePrepareAlert}
          />
        )}

        {activeTab === "alerts" && (
          <AlertsView
            alerts={alerts}
            smtpConfigured={smtpConfigured}
            smtpInvalidHost={smtpInvalidHost}
            gmailUserEmail={gmailUser?.email ?? null}
            gmailAccessToken={gmailAccessToken}
            gmailAuthLoading={gmailAuthLoading}
            onGmailSignIn={handleGmailSignIn}
            onGmailSignOut={handleGmailSignOut}
            onGmailTokenExpired={handleGmailTokenExpired}
            onRefreshAlerts={refreshMetadata}
          />
        )}

        {activeTab === "assistant" && (
          <AssistantView
            onDataMutated={refreshMetadata}
            gmailAccessToken={gmailAccessToken}
          />
        )}
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-800/80 py-4 px-6 text-xs text-slate-500">
        <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-4">
          <span>
            OrbitGuard AI — Preliminary orbital screening and explainability assistant. Not a certified collision prediction system or spacecraft control interface.
          </span>
          <span className="font-mono">
            Orbital Data: CelesTrak GP · Propagator: SGP4
          </span>
        </div>
      </footer>
    </div>
  );
}
