import React, { useState } from "react";
import { ChevronDown, ChevronRight, Send, Terminal } from "lucide-react";
import type { OrbitGuardReportJSON, ToolTraceItem } from "../types/orbitguard";

interface AssistantMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  tool_trace?: ToolTraceItem[];
  structured_report?: OrbitGuardReportJSON | null;
  error?: boolean;
}

interface AssistantViewProps {
  onDataMutated: () => void;
  gmailAccessToken?: string | null;
}

const SAMPLE_PROMPTS = [
  {
    lang: "English",
    text: "Monitor satellite NORAD ID 25544 and screen for any close approaches in the stations pool.",
  },
  {
    lang: "Tanglish",
    text: "25544 satellite-ku CelesTrak GP data fresh-a irukka nu check panni close approach irukka nu sollu.",
  },
  {
    lang: "தமிழ்",
    text: "ISS (NORAD 25544) செயற்கைக்கோளின் சுற்றுப்பாதை தரவின் தரத்தை சரிபார்த்து விளக்கவும்.",
  },
];

export const AssistantView: React.FC<AssistantViewProps> = ({
  onDataMutated,
  gmailAccessToken,
}) => {
  const [messages, setMessages] = useState<AssistantMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      text: "Hello! I am OrbitGuard AI. Ask me in English, தமிழ் (Tamil), or Tanglish to identify satellites, retrieve CelesTrak GP data, run SGP4 propagation & conjunction screening, inspect historical context, or prepare operator-approved email drafts.",
    },
  ]);
  const [input, setInput] = useState("");
  const [language, setLanguage] = useState<"auto" | "en" | "ta" | "tanglish">("auto");
  const [loading, setLoading] = useState(false);
  const [expandedJsonId, setExpandedJsonId] = useState<string | null>(null);

  const sendMessage = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || loading) return;

    const userMsg: AssistantMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      text: trimmed,
    };

    const nextMessages = [...messages, userMsg];
    setMessages(nextMessages);
    setInput("");
    setLoading(true);

    try {
      const historyPayload = nextMessages
        .filter((m) => m.id !== "welcome" && !m.error)
        .slice(0, -1)
        .map((m) => ({ role: m.role, text: m.text }));

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (gmailAccessToken) {
        headers.Authorization = `Bearer ${gmailAccessToken}`;
      }

      const res = await fetch("/api/assistant/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({
          message: trimmed,
          history: historyPayload,
          language,
        }),
      });
      const data = await res.json();

      if (!res.ok || !data.success) {
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: "assistant",
            text: data.error || "Assistant request failed.",
            error: true,
          },
        ]);
      } else {
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: "assistant",
            text: data.reply,
            tool_trace: data.tool_trace ?? [],
            structured_report: data.structured_report ?? null,
          },
        ]);
        if (Array.isArray(data.tool_trace) && data.tool_trace.length > 0) {
          onDataMutated();
        }
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: "assistant",
          text: err instanceof Error ? err.message : "Network error communicating with OrbitGuard AI.",
          error: true,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[300px_1fr] gap-6 items-start">
      {/* Language & Quick Actions Panel */}
      <aside className="bg-[#0E131D] border border-slate-800 rounded-lg p-5 space-y-5">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">
            Assistant Configuration
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Orchestrates real CelesTrak, SGP4, SQLite, and email draft tools via Gemini.
          </p>
        </div>

        <div className="space-y-2">
          <label className="block text-xs font-medium text-slate-300">
            Response Language
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            {[
              { id: "auto", label: "Auto Detect" },
              { id: "en", label: "English" },
              { id: "ta", label: "தமிழ்" },
              { id: "tanglish", label: "Tanglish" },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() =>
                  setLanguage(opt.id as "auto" | "en" | "ta" | "tanglish")
                }
                className={`py-1.5 px-2.5 text-xs rounded border transition-colors whitespace-nowrap shrink-0 ${
                  language === opt.id
                    ? "bg-cyan-500/15 text-cyan-300 border-cyan-500/40 font-semibold"
                    : "bg-[#07090E] text-slate-400 border-slate-800 hover:text-slate-200"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2 pt-3 border-t border-slate-800">
          <div className="text-xs font-medium text-slate-300">
            Sample Queries
          </div>
          <div className="space-y-2">
            {SAMPLE_PROMPTS.map((sp) => (
              <button
                key={sp.lang}
                type="button"
                disabled={loading}
                onClick={() => sendMessage(sp.text)}
                className="w-full text-left p-2.5 rounded border border-slate-800 bg-[#07090E] hover:border-slate-700 text-xs transition-colors"
              >
                <div className="font-mono text-cyan-400 mb-1">{sp.lang}</div>
                <div className="text-slate-300 leading-relaxed">{sp.text}</div>
              </button>
            ))}
          </div>
        </div>
      </aside>

      {/* Conversation Stage */}
      <div className="bg-[#0E131D] border border-slate-800 rounded-lg flex flex-col h-[680px]">
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${
                msg.role === "user" ? "items-end" : "items-start"
              }`}
            >
              <div
                className={`max-w-[85%] rounded-lg px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                  msg.role === "user"
                    ? "bg-cyan-500/15 border border-cyan-500/30 text-slate-100"
                    : msg.error
                    ? "bg-rose-950/30 border border-rose-800/70 text-rose-200"
                    : "bg-[#07090E] border border-slate-800 text-slate-200"
                }`}
              >
                {msg.text}
              </div>

              {msg.tool_trace && msg.tool_trace.length > 0 && (
                <div className="mt-2 max-w-[85%] w-full bg-[#07090E] border border-slate-800 rounded p-3 space-y-1.5 text-xs font-mono">
                  <div className="text-slate-400 flex items-center gap-1.5">
                    <Terminal className="w-3.5 h-3.5 text-cyan-400" />
                    Backend Tool Execution Trace ({msg.tool_trace.length})
                  </div>
                  {msg.tool_trace.map((t, idx) => (
                    <div key={idx} className="text-slate-300 flex items-start gap-2">
                      <span
                        className={
                          t.success ? "text-emerald-400 shrink-0" : "text-rose-400 shrink-0"
                        }
                      >
                        {t.success ? "●" : "✖"}
                      </span>
                      <span>
                        <span className="text-cyan-300">{t.tool}</span> — {t.summary}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {msg.structured_report && (
                <div className="mt-2 max-w-[85%] w-full">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedJsonId((prev) =>
                        prev === msg.id ? null : msg.id
                      )
                    }
                    className="inline-flex items-center gap-1.5 text-xs font-mono text-cyan-400 hover:text-cyan-300"
                  >
                    {expandedJsonId === msg.id ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                    Section 11 Structured JSON Report ({msg.structured_report.event_id})
                  </button>
                  {expandedJsonId === msg.id && (
                    <pre className="mt-2 bg-[#07090E] border border-slate-800 rounded p-3 text-xs font-mono text-cyan-200 overflow-x-auto max-h-72">
                      {JSON.stringify(msg.structured_report, null, 2)}
                    </pre>
                  )}
                </div>
              )}
            </div>
          ))}
          {loading && (
            <div className="text-xs font-mono text-cyan-400">
              OrbitGuard AI is orchestrating backend orbital tools...
            </div>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendMessage(input);
          }}
          className="p-4 border-t border-slate-800 flex gap-3"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask in English, தமிழ், or Tanglish (e.g., Monitor NORAD 25544)..."
            className="flex-1 bg-[#07090E] border border-slate-700 rounded-md px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="px-4 py-2.5 bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-semibold text-sm rounded-md inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Send className="w-4 h-4" />
            Send
          </button>
        </form>
      </div>
    </div>
  );
};
