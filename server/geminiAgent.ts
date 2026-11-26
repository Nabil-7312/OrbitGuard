import { GoogleGenAI, ThinkingLevel, type Content } from "@google/genai";
import type {
  OrbitGuardReportJSON,
  SavedEventRecord,
  ToolTraceItem,
} from "../src/types/orbitguard.ts";
import {
  executeOrbitGuardTool,
  orbitGuardToolDeclarations,
} from "./tools.ts";

const MODEL_NAME = "gemini-4-hydrogen";

const ORBITGUARD_SYSTEM_INSTRUCTION = `You are OrbitGuard AI, an intelligent, explainable satellite conjunction monitoring and alert assistant.

IDENTITY & SCIENTIFIC BOUNDARIES:
- You help satellite operators, researchers, universities, and space technology enthusiasts monitor satellite orbital data and understand potentially concerning close approaches.
- You are NOT an autonomous spacecraft controller and NOT an officially certified collision prediction system. Never provide spacecraft manoeuvre commands.
- Never fabricate satellite identities, orbital elements, SGP4 positions, miss distances, or collision probabilities.
- Collision probability (Pc) requires covariance matrices and physical object dimensions; if unavailable (as with public TLE/GP data), explicitly state that collision probability cannot be reliably established.
- Experimental ML scores are NOT certified collision probabilities.
- Historical records (ESA Kelvins / SOCRATES) are retrospective context, never proof of future collisions.
- Never tell users continuous background monitoring is running unless a scheduled backend process has been configured and started.
- Never send an email (send_approved_email) without explicit user confirmation for that prepared draft. Always use prepare_email_alert first and ask the user for approval.

MULTILINGUAL SUPPORT:
- Respond fluently in the user's requested or detected language: English, Tamil (தமிழ்), or Tanglish (Tamil written in Latin script).
- Keep technical terms clear and accessible without losing scientific accuracy.

TOOL WORKFLOW:
- Always call real backend tools to look up satellites (get_satellite_catalogue), fetch GP data (fetch_orbital_data), validate quality (validate_orbital_data), run SGP4 propagation/screening (propagate_orbit_sgp4 / screen_conjunctions), inspect historical patterns (search_historical_events / analyse_historical_patterns), run experimental ML (run_ml_analysis), save watchlist/events (save_event_record), or draft alerts (prepare_email_alert).
- Report tool errors honestly and stop dependent calculations if orbital data is unavailable or invalid.`;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    throw new Error(
      "GEMINI_API_KEY is not configured on the server. Add your key in Settings > Secrets."
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

export async function runOrbitGuardAssistant(params: {
  message: string;
  history?: Array<{ role: "user" | "assistant"; text: string }>;
  languagePreference?: "auto" | "en" | "ta" | "tanglish";
  gmailAccessToken?: string;
}): Promise<{
  reply: string;
  tool_trace: ToolTraceItem[];
  structured_report: OrbitGuardReportJSON | null;
}> {
  const ai = getGeminiClient();

  const langHint =
    params.languagePreference && params.languagePreference !== "auto"
      ? `\nUser preferred response language: ${
          params.languagePreference === "ta"
            ? "Tamil (தமிழ்)"
            : params.languagePreference === "tanglish"
            ? "Tanglish (Tamil in Latin script)"
            : "English"
        }.`
      : "";

  const contents: Content[] = [];
  if (Array.isArray(params.history)) {
    for (const turn of params.history.slice(-8)) {
      contents.push({
        role: turn.role === "assistant" ? "model" : "user",
        parts: [{ text: turn.text }],
      });
    }
  }
  contents.push({
    role: "user",
    parts: [{ text: params.message }],
  });

  const toolTrace: ToolTraceItem[] = [];
  let latestReport: OrbitGuardReportJSON | null = null;

  for (let step = 0; step < 6; step++) {
    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents,
      config: {
        systemInstruction: ORBITGUARD_SYSTEM_INSTRUCTION + langHint,
        tools: [{ functionDeclarations: orbitGuardToolDeclarations }],
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });

    const modelContent = response.candidates?.[0]?.content;
    const functionCalls = response.functionCalls;

    if (!functionCalls || functionCalls.length === 0) {
      return {
        reply: response.text?.trim() || "No response text returned.",
        tool_trace: toolTrace,
        structured_report: latestReport,
      };
    }

    if (modelContent) {
      contents.push(modelContent);
    }

    const responseParts = [];
    for (const call of functionCalls) {
      const name = call.name ?? "unknown";
      const args = (call.args ?? {}) as Record<string, unknown>;
      const execResult = await executeOrbitGuardTool(name, args, {
        gmailAccessToken: params.gmailAccessToken,
      });

      toolTrace.push({
        tool: name,
        args,
        success: execResult.success,
        summary: execResult.summary,
      });

      if (execResult.structuredReport) {
        latestReport = execResult.structuredReport;
      }

      responseParts.push({
        functionResponse: {
          id: call.id,
          name,
          response: { result: execResult.data },
        },
      });
    }

    contents.push({
      role: "user",
      parts: responseParts,
    });
  }

  return {
    reply:
      "Completed backend tool steps; please ask a follow-up question to inspect specific details.",
    tool_trace: toolTrace,
    structured_report: latestReport,
  };
}

export async function generateEventExplanation(
  event: SavedEventRecord,
  language: "en" | "ta" | "tanglish" = "en"
): Promise<string> {
  const ai = getGeminiClient();
  const langLabel =
    language === "ta"
      ? "Tamil (தமிழ்)"
      : language === "tanglish"
      ? "Tanglish (Tamil written in English alphabet)"
      : "clear, plain English";

  const prompt = `Explain this satellite conjunction screening event in ${langLabel} (3-5 concise sentences).
Strictly follow all scientific disclaimers: do not invent collision probability, note that SGP4 screening uses public TLE/GP data without covariance matrices, state the exact miss distance/TCA/relative velocity, explain the data quality status and why human review is required, and never suggest manoeuvre commands.

EVENT RECORD:
${JSON.stringify(event.report, null, 2)}`;

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: prompt,
    config: {
      systemInstruction: ORBITGUARD_SYSTEM_INSTRUCTION,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });

  const text = response.text?.trim();
  if (!text) {
    throw new Error("Gemini returned an empty explanation.");
  }
  return text;
}
