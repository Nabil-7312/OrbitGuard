import { isIP } from "node:net";
import nodemailer from "nodemailer";
import type { EmailAlertRecord, SavedEventRecord } from "../src/types/orbitguard.ts";
import {
  db,
  findRecentIdenticalAlert,
  getEmailAlertById,
  getEventById,
  logOperation,
  updateEventNotificationStatus,
} from "./db.ts";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidRecipientEmail(email: string): boolean {
  return EMAIL_REGEX.test(email.trim());
}

export function buildSection6EmailDraft(event: SavedEventRecord): {
  subject: string;
  body: string;
} {
  const report = event.report;
  const satA = report.satellites[0] ?? { name: event.primary_name, norad_id: event.primary_norad_id };
  const satB = report.satellites[1] ?? { name: event.secondary_name, norad_id: event.secondary_norad_id };
  const appUrl = process.env.APP_URL && process.env.APP_URL !== "MY_APP_URL"
    ? process.env.APP_URL
    : "OrbitGuard AI Console";

  const explanationText =
    event.ai_explanation ||
    report.screening.reason ||
    `SGP4 preliminary screening detected a closest approach of ${report.conjunction.miss_distance_km ?? "N/A"} km between ${satA.name} and ${satB.name}.`;

  const warningsText =
    report.data_quality.warnings.length > 0
      ? report.data_quality.warnings.join(" ")
      : "No critical data-age warnings flagged, though standard TLE limitations apply.";

  const uncertaintyText = report.uncertainty_and_limitations.join(" ");

  const subject = `OrbitGuard AI - Satellite Conjunction Review Required (${satA.name} / ${satB.name})`;

  const body = `Hello,

OrbitGuard AI has identified a satellite conjunction screening event that requires review.

EVENT DETAILS:

Satellite A: ${satA.name}
Satellite B: ${satB.name}

NORAD ID A: ${satA.norad_id}
NORAD ID B: ${satB.norad_id}

Estimated Miss Distance: ${report.conjunction.miss_distance_km !== null ? `${report.conjunction.miss_distance_km.toFixed(3)} km` : "Unavailable"}
Time of Closest Approach: ${report.conjunction.tca_utc ?? "Unavailable"}
Relative Velocity: ${report.conjunction.relative_velocity_km_s !== null ? `${report.conjunction.relative_velocity_km_s.toFixed(3)} km/s` : "Unavailable"}

Data Source: ${report.data_quality.source ?? "Unavailable"}
Data Epoch: ${report.data_quality.epoch ?? "Unavailable"}
Screening Status: ${report.screening.status} (${report.screening.criteria_version ?? "UNCLASSIFIED"})
Dashboard Reference: ${appUrl}

AI EXPLANATION:

${explanationText}

DATA QUALITY:

Status: ${report.data_quality.status}. ${warningsText}

UNCERTAINTY:

Collision Probability: Not established (requires covariance & physical dimensions). ${uncertaintyText}

RECOMMENDED NEXT STEP:

Request review by a qualified satellite operations or orbital analysis professional.

IMPORTANT NOTICE:

This notification is based on preliminary orbital screening. It is not a certified collision prediction or an instruction to perform an orbital manoeuvre.

Regards,
OrbitGuard AI`;

  return { subject, body };
}

export function prepareEmailAlert(params: {
  event_id: string;
  recipient_email: string;
}): {
  success: boolean;
  alert?: EmailAlertRecord;
  duplicate_warning?: string;
  error?: string;
} {
  const recipient = params.recipient_email.trim();
  if (!isValidRecipientEmail(recipient)) {
    return {
      success: false,
      error: "Please provide a valid recipient email address.",
    };
  }

  const event = getEventById(params.event_id);
  if (!event) {
    return {
      success: false,
      error: `Event ${params.event_id} was not found in the database.`,
    };
  }

  const recentSent = findRecentIdenticalAlert(event.event_id, recipient);
  let duplicateWarning: string | undefined;
  if (recentSent && event.event_status === "UNCHANGED_EVENT") {
    duplicateWarning = `An alert for unchanged event ${event.event_id} was already sent to ${recipient} at ${recentSent.sent_at}. Draft created for operator override check.`;
  }

  const { subject, body } = buildSection6EmailDraft(event);
  const alertId = `ALT-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO email_alerts (
      alert_id, event_id, recipient_email, subject, body,
      approval_status, delivery_status, created_at
    ) VALUES (?, ?, ?, ?, ?, 'PENDING_APPROVAL', 'NOT_SENT', ?)`
  ).run(alertId, event.event_id, recipient, subject, body, now);

  updateEventNotificationStatus(event.event_id, "PENDING_APPROVAL");
  logOperation("prepare_email_alert", `Prepared alert draft ${alertId} for event ${event.event_id}`, "OK");

  return {
    success: true,
    alert: getEmailAlertById(alertId)!,
    duplicate_warning: duplicateWarning,
  };
}

export function rejectEmailAlert(alertId: string): {
  success: boolean;
  alert?: EmailAlertRecord;
  error?: string;
} {
  const alert = getEmailAlertById(alertId);
  if (!alert) {
    return { success: false, error: `Alert ${alertId} not found.` };
  }
  db.prepare(
    `UPDATE email_alerts SET approval_status = 'REJECTED' WHERE alert_id = ?`
  ).run(alertId);
  updateEventNotificationStatus(alert.event_id, "REJECTED");
  logOperation("reject_email_alert", `Operator rejected email draft ${alertId}`, "OK");
  return { success: true, alert: getEmailAlertById(alertId)! };
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function buildRawMimeBase64Url(params: {
  to: string;
  subject: string;
  body: string;
}): string {
  const safeTo = sanitizeHeaderValue(params.to);
  const safeSubject = sanitizeHeaderValue(params.subject);
  const encodedSubject = `=?UTF-8?B?${Buffer.from(safeSubject, "utf-8").toString("base64")}?=`;
  const normalizedBody = params.body.replace(/\r?\n/g, "\r\n");

  const mimeMessage = [
    `To: ${safeTo}`,
    `Subject: ${encodedSubject}`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset="UTF-8"`,
    `Content-Transfer-Encoding: 8bit`,
    "",
    normalizedBody,
  ].join("\r\n");

  return Buffer.from(mimeMessage, "utf-8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function sendViaGmailApi(params: {
  accessToken: string;
  to: string;
  subject: string;
  body: string;
}): Promise<{
  ok: boolean;
  messageId?: string;
  needsReauth?: boolean;
  error?: string;
}> {
  const raw = buildRawMimeBase64Url({
    to: params.to,
    subject: params.subject,
    body: params.body,
  });

  const response = await fetch(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ raw }),
    }
  );

  const payload = (await response.json().catch(() => ({}))) as {
    id?: string;
    error?: { code?: number; message?: string; status?: string };
  };

  if (!response.ok) {
    const needsReauth = response.status === 401 || response.status === 403;
    const rawMsg = payload?.error?.message || `Gmail API returned HTTP ${response.status}`;
    return {
      ok: false,
      needsReauth,
      error: needsReauth
        ? `Gmail permission expired or declined (${rawMsg}). Please sign in with Google again and retry.`
        : `Gmail delivery failed: ${rawMsg}`,
    };
  }

  return { ok: true, messageId: payload.id };
}

const STRICT_DOMAIN_REGEX =
  /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;
const STRICT_IPV4_REGEX =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const STRICT_IPV6_REGEX = /^[\da-fA-F:]+$/;

export class SmtpHostValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SmtpHostValidationError";
  }
}

export function isValidSmtpHostname(host: string): boolean {
  return validateSmtpHost(host).valid;
}

export function validateSmtpHost(rawHost = process.env.SMTP_HOST ?? ""): {
  valid: boolean;
  host: string;
  reason?: string;
} {
  const host = rawHost.trim();
  if (!host) {
    return { valid: false, host: "", reason: "SMTP_HOST environment variable is empty." };
  }
  if (
    host.includes("@") ||
    /\s/.test(host) ||
    host.includes("://") ||
    host.includes("/")
  ) {
    return {
      valid: false,
      host,
      reason:
        "SMTP_HOST contains invalid characters (such as '@', spaces, or a URL scheme) and is not a valid mail server host.",
    };
  }

  if (host.toLowerCase() === "localhost" || STRICT_IPV4_REGEX.test(host)) {
    return { valid: true, host };
  }

  const unbracketed =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (STRICT_IPV6_REGEX.test(unbracketed) && isIP(unbracketed) === 6) {
    return { valid: true, host: unbracketed };
  }

  if (!STRICT_DOMAIN_REGEX.test(host)) {
    return {
      valid: false,
      host,
      reason: "SMTP_HOST does not match a strict domain name or IP address regex pattern.",
    };
  }

  return { valid: true, host };
}

export function assertValidSmtpHost(rawHost = process.env.SMTP_HOST ?? ""): string {
  const check = validateSmtpHost(rawHost);
  if (!check.valid) {
    throw new SmtpHostValidationError(
      `Invalid SMTP_HOST configuration: ${check.reason} Expected a valid mail server domain (e.g., smtp.gmail.com) or IP address.`
    );
  }
  return check.host;
}

export function getSmtpConfigStatus(): {
  configured: boolean;
  invalidHost: boolean;
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
} {
  const hostCheck = validateSmtpHost(process.env.SMTP_HOST ?? "");
  const rawPort = Number(process.env.SMTP_PORT || "587");
  const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 587;
  const user = process.env.SMTP_USER?.trim() ?? "";
  const pass = process.env.SMTP_PASS?.trim() ?? "";
  const from = process.env.SMTP_FROM?.trim() || user;
  const invalidHost = hostCheck.host.length > 0 && !hostCheck.valid;
  const configured = Boolean(hostCheck.valid && user && pass);
  return { configured, invalidHost, host: hostCheck.host, port, user, pass, from };
}

export async function sendApprovedEmail(params: {
  alert_id: string;
  explicit_approval: boolean;
  edited_subject?: string;
  edited_body?: string;
  edited_recipient?: string;
  gmail_access_token?: string;
}): Promise<{
  success: boolean;
  alert?: EmailAlertRecord;
  transport?: "gmail" | "smtp";
  needs_reauth?: boolean;
  error?: string;
}> {
  if (!params.explicit_approval) {
    return {
      success: false,
      error: "Explicit operator approval is required before sending any email notification.",
    };
  }

  const existing = getEmailAlertById(params.alert_id);
  if (!existing) {
    return { success: false, error: `Alert ${params.alert_id} not found.` };
  }

  if (existing.delivery_status === "SENT") {
    return {
      success: false,
      error: `Alert ${params.alert_id} was already delivered at ${existing.sent_at}. Duplicate delivery blocked.`,
    };
  }

  const recipient = sanitizeHeaderValue(params.edited_recipient ?? existing.recipient_email);
  if (!isValidRecipientEmail(recipient)) {
    return { success: false, error: "Invalid recipient email address." };
  }

  const subject = sanitizeHeaderValue(params.edited_subject ?? existing.subject);
  const body = (params.edited_body ?? existing.body).trim();
  const now = new Date().toISOString();

  // Record explicit approval first
  db.prepare(
    `UPDATE email_alerts
     SET approval_status = 'APPROVED', approved_at = ?, recipient_email = ?, subject = ?, body = ?
     WHERE alert_id = ?`
  ).run(now, recipient, subject, body, existing.alert_id);

  // Primary path when client provides a Gmail OAuth Bearer token
  const gmailToken = params.gmail_access_token?.trim();
  if (gmailToken) {
    try {
      const gmailResult = await sendViaGmailApi({
        accessToken: gmailToken,
        to: recipient,
        subject,
        body,
      });

      if (gmailResult.ok) {
        const sentAt = new Date().toISOString();
        db.prepare(
          `UPDATE email_alerts SET delivery_status = 'SENT', delivery_error = NULL, sent_at = ? WHERE alert_id = ?`
        ).run(sentAt, existing.alert_id);
        updateEventNotificationStatus(existing.event_id, "SENT");
        logOperation(
          "send_approved_email",
          `Sent approved alert ${existing.alert_id} to ${recipient} via Gmail API (msg ${gmailResult.messageId ?? "ok"})`,
          "OK"
        );
        return {
          success: true,
          transport: "gmail",
          alert: getEmailAlertById(existing.alert_id)!,
        };
      }

      const errMsg = gmailResult.error || "Gmail API rejected message send.";
      db.prepare(
        `UPDATE email_alerts SET delivery_status = 'FAILED', delivery_error = ? WHERE alert_id = ?`
      ).run(errMsg, existing.alert_id);
      updateEventNotificationStatus(existing.event_id, "FAILED");
      logOperation(
        "send_approved_email",
        `Gmail delivery failed for ${existing.alert_id}: ${errMsg}`,
        "ERROR"
      );
      return {
        success: false,
        needs_reauth: gmailResult.needsReauth,
        alert: getEmailAlertById(existing.alert_id)!,
        error: errMsg,
      };
    } catch (err) {
      const errMsg =
        err instanceof Error ? `Gmail request error: ${err.message}` : "Unknown Gmail API error";
      db.prepare(
        `UPDATE email_alerts SET delivery_status = 'FAILED', delivery_error = ? WHERE alert_id = ?`
      ).run(errMsg, existing.alert_id);
      updateEventNotificationStatus(existing.event_id, "FAILED");
      logOperation("send_approved_email", `Gmail exception for ${existing.alert_id}: ${errMsg}`, "ERROR");
      return {
        success: false,
        alert: getEmailAlertById(existing.alert_id)!,
        error: errMsg,
      };
    }
  }

  // Fallback path: optional server SMTP transport (only if SMTP_HOST is a valid mail server hostname)
  const smtp = getSmtpConfigStatus();

  if (!smtp.configured) {
    const errMsg = smtp.invalidHost
      ? "Server SMTP_HOST is not a valid mail server hostname (expected a host like smtp.gmail.com, not a password or email address). Click 'Sign in with Google' on the Alerts tab to send emails directly via Gmail."
      : "No active email transport: Click 'Sign in with Google' on the Alerts tab to send via Gmail, or configure valid SMTP_HOST, SMTP_USER, and SMTP_PASS on the server. Email was NOT sent.";
    db.prepare(
      `UPDATE email_alerts SET delivery_status = 'FAILED', delivery_error = ? WHERE alert_id = ?`
    ).run(errMsg, existing.alert_id);
    updateEventNotificationStatus(existing.event_id, "FAILED");
    logOperation(
      "send_approved_email",
      `Delivery blocked for ${existing.alert_id}: ${smtp.invalidHost ? "invalid SMTP_HOST" : "no active Gmail/SMTP transport"}`,
      "WARN"
    );
    return {
      success: false,
      needs_reauth: true,
      alert: getEmailAlertById(existing.alert_id)!,
      error: errMsg,
    };
  }

  try {
    const validatedHost = assertValidSmtpHost(smtp.host);
    const transporter = nodemailer.createTransport({
      host: validatedHost,
      port: smtp.port,
      secure: smtp.port === 465,
      auth: {
        user: smtp.user,
        pass: smtp.pass,
      },
    });

    await transporter.sendMail({
      from: smtp.from,
      to: recipient,
      subject,
      text: body,
    });

    const sentAt = new Date().toISOString();
    db.prepare(
      `UPDATE email_alerts SET delivery_status = 'SENT', delivery_error = NULL, sent_at = ? WHERE alert_id = ?`
    ).run(sentAt, existing.alert_id);
    updateEventNotificationStatus(existing.event_id, "SENT");
    logOperation("send_approved_email", `Sent approved alert ${existing.alert_id} to ${recipient} via SMTP`, "OK");

    return {
      success: true,
      transport: "smtp",
      alert: getEmailAlertById(existing.alert_id)!,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : "Unknown SMTP transport error";
    const errMsg = rawMsg.includes("ENOTFOUND")
      ? `Mail server hostname could not be resolved (${rawMsg}). Check SMTP_HOST in Secrets or click 'Sign in with Google' to deliver via Gmail instead.`
      : `Email could not be delivered: ${rawMsg}`;
    db.prepare(
      `UPDATE email_alerts SET delivery_status = 'FAILED', delivery_error = ? WHERE alert_id = ?`
    ).run(errMsg, existing.alert_id);
    updateEventNotificationStatus(existing.event_id, "FAILED");
    logOperation("send_approved_email", `SMTP failure for ${existing.alert_id}: ${rawMsg}`, "ERROR");
    return {
      success: false,
      needs_reauth: true,
      alert: getEmailAlertById(existing.alert_id)!,
      error: errMsg,
    };
  }
}
