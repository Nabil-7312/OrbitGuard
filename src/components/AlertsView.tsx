import React, { useEffect, useState } from "react";
import { Check, Download, LogOut, Mail, Send, X } from "lucide-react";
import type { EmailAlertRecord } from "../types/orbitguard";

interface AlertsViewProps {
  alerts: EmailAlertRecord[];
  smtpConfigured: boolean;
  smtpInvalidHost?: boolean;
  gmailUserEmail: string | null;
  gmailAccessToken: string | null;
  gmailAuthLoading: boolean;
  onGmailSignIn: () => Promise<string | null>;
  onGmailSignOut: () => Promise<void>;
  onGmailTokenExpired: () => void;
  onRefreshAlerts: () => void;
}

const GoogleSignInButton: React.FC<{
  onClick: () => void;
  disabled?: boolean;
  loading?: boolean;
}> = ({ onClick, disabled, loading }) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled || loading}
    className="gsi-material-button shrink-0"
  >
    <div className="gsi-material-button-content-wrapper">
      <div className="gsi-material-button-icon">
        <svg
          version="1.1"
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 48 48"
          style={{ display: "block" }}
        >
          <path
            fill="#EA4335"
            d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
          />
          <path
            fill="#4285F4"
            d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
          />
          <path
            fill="#FBBC05"
            d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
          />
          <path
            fill="#34A853"
            d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
          />
          <path fill="none" d="M0 0h48v48H0z" />
        </svg>
      </div>
      <span className="gsi-material-button-contents">
        {loading ? "Signing in..." : "Sign in with Google"}
      </span>
    </div>
  </button>
);

export const AlertsView: React.FC<AlertsViewProps> = ({
  alerts,
  smtpConfigured,
  smtpInvalidHost = false,
  gmailUserEmail,
  gmailAccessToken,
  gmailAuthLoading,
  onGmailSignIn,
  onGmailSignOut,
  onGmailTokenExpired,
  onRefreshAlerts,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(
    alerts[0]?.alert_id ?? null
  );
  const [recipient, setRecipient] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [actionMsg, setActionMsg] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  const activeAlert =
    alerts.find((a) => a.alert_id === selectedId) ?? alerts[0] ?? null;

  useEffect(() => {
    if (activeAlert) {
      setSelectedId(activeAlert.alert_id);
      setRecipient(activeAlert.recipient_email);
      setSubject(activeAlert.subject);
      setBody(activeAlert.body);
      setActionMsg(null);
      setConfirmOpen(false);
    }
  }, [activeAlert?.alert_id]);

  const activeTransportLabel = gmailAccessToken
    ? `Gmail (${gmailUserEmail ?? "Signed-in Google Account"})`
    : smtpConfigured
    ? "Server SMTP Relay"
    : "Not Connected";

  const handleRequestApproveAndSend = () => {
    if (!activeAlert) return;
    if (!recipient.trim() || !subject.trim() || !body.trim()) {
      setActionMsg({
        type: "err",
        text: "Recipient email, subject, and message body are all required before dispatching an alert.",
      });
      return;
    }
    setActionMsg(null);
    setConfirmOpen(true);
  };

  const handleConfirmSend = async () => {
    if (!activeAlert) return;

    const tokenToUse = gmailAccessToken;
    if (!tokenToUse && !smtpConfigured) {
      setActionMsg({
        type: "err",
        text: "Please sign in with Google first so OrbitGuard AI can send via Gmail.",
      });
      return;
    }

    setSending(true);
    setActionMsg(null);
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (tokenToUse) {
        headers.Authorization = `Bearer ${tokenToUse}`;
      }

      const res = await fetch(
        `/api/alerts/${encodeURIComponent(activeAlert.alert_id)}/send`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            explicit_approval: true,
            recipient_email: recipient.trim(),
            subject: subject.trim(),
            body,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        if (data.needs_reauth) {
          onGmailTokenExpired();
        }
        setActionMsg({
          type: "err",
          text:
            data.error ||
            "Email delivery failed. No delivery was falsely recorded.",
        });
      } else {
        const via = data.transport === "gmail" ? "via Gmail" : "via SMTP";
        setActionMsg({
          type: "ok",
          text: `Approved alert ${activeAlert.alert_id} sent to ${recipient.trim()} ${via}.`,
        });
      }
      setConfirmOpen(false);
      onRefreshAlerts();
    } catch (err) {
      setActionMsg({
        type: "err",
        text: err instanceof Error ? err.message : "Delivery request failed.",
      });
      setConfirmOpen(false);
    } finally {
      setSending(false);
    }
  };

  const handleReject = async () => {
    if (!activeAlert) return;
    await fetch(
      `/api/alerts/${encodeURIComponent(activeAlert.alert_id)}/reject`,
      { method: "POST" }
    );
    setConfirmOpen(false);
    setActionMsg({
      type: "ok",
      text: `Draft ${activeAlert.alert_id} marked REJECTED and will not be sent.`,
    });
    onRefreshAlerts();
  };

  const handleDownloadEml = () => {
    if (!activeAlert) return;
    const eml = `To: ${recipient}\nSubject: ${subject}\nContent-Type: text/plain; charset=utf-8\n\n${body}`;
    const blob = new Blob([eml], { type: "message/rfc822" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeAlert.alert_id}.eml`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Delivery Transport Bar (Gmail Integration / Optional SMTP) */}
      <div
        className={`rounded-lg border p-4 flex flex-wrap items-center justify-between gap-4 ${
          gmailAccessToken || smtpConfigured
            ? "bg-[#0E131D] border-slate-800"
            : "bg-amber-950/25 border-amber-800/70"
        }`}
      >
        <div className="space-y-1 min-w-[240px]">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
            <Mail className="w-4 h-4 text-cyan-400" />
            <span>
              Email Delivery Transport:{" "}
              <span
                className={
                  gmailAccessToken || smtpConfigured
                    ? "text-emerald-400 font-mono"
                    : "text-amber-300 font-mono"
                }
              >
                {activeTransportLabel}
              </span>
            </span>
          </div>
          <p className="text-xs text-slate-300">
            {gmailAccessToken
              ? "Approved alerts will be dispatched directly from your signed-in Gmail account after your explicit confirmation."
              : smtpConfigured
              ? "Server SMTP relay is active. You can also sign in with Google to send alerts from your personal Gmail account."
              : smtpInvalidHost
              ? "Server SMTP_HOST is not a valid mail server hostname (expected a host like smtp.gmail.com, not a password or email). Sign in with Google to deliver alerts immediately via Gmail."
              : "Server SMTP is unconfigured. Sign in with Google below to deliver approved conjunction alerts directly via Gmail."}
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {gmailAccessToken ? (
            <button
              type="button"
              onClick={onGmailSignOut}
              className="px-3.5 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              Disconnect Gmail
            </button>
          ) : (
            <GoogleSignInButton
              onClick={() => void onGmailSignIn()}
              loading={gmailAuthLoading}
            />
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] gap-6 items-start">
        {/* Alert Draft & History Queue */}
        <div className="bg-[#0E131D] border border-slate-800 rounded-lg overflow-hidden">
          <div className="px-4 py-3.5 border-b border-slate-800">
            <h2 className="text-sm font-semibold text-slate-100">
              Notification Queue & History ({alerts.length})
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Zero automated dispatch. Operator approval is mandatory.
            </p>
          </div>
          {alerts.length === 0 ? (
            <div className="p-6 text-xs text-slate-400 text-center">
              No email drafts prepared yet. Open an event in Screening or Events and click "Prepare Email Alert".
            </div>
          ) : (
            <div className="divide-y divide-slate-800 max-h-[600px] overflow-y-auto">
              {alerts.map((al) => (
                <button
                  key={al.alert_id}
                  type="button"
                  onClick={() => setSelectedId(al.alert_id)}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    activeAlert?.alert_id === al.alert_id
                      ? "bg-cyan-500/10"
                      : "hover:bg-slate-800/40"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono font-semibold text-slate-200">
                      {al.alert_id}
                    </span>
                    <span
                      className={`font-mono font-semibold ${
                        al.delivery_status === "SENT"
                          ? "text-emerald-400"
                          : al.delivery_status === "FAILED"
                          ? "text-rose-400"
                          : al.approval_status === "REJECTED"
                          ? "text-slate-500"
                          : "text-amber-400"
                      }`}
                    >
                      {al.delivery_status === "NOT_SENT"
                        ? al.approval_status
                        : al.delivery_status}
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-slate-300 truncate">
                    To: {al.recipient_email}
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono text-slate-500">
                    Event {al.event_id} · {al.created_at.slice(0, 19)}Z
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Review & Approval Editor */}
        <div className="bg-[#0E131D] border border-slate-800 rounded-lg p-6 space-y-4">
          {!activeAlert ? (
            <div className="py-12 text-center text-sm text-slate-400">
              Select a prepared alert draft to review, edit, approve, or reject.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <div className="text-xs font-mono text-slate-400">
                    {activeAlert.alert_id} · Event {activeAlert.event_id}
                  </div>
                  <h3 className="text-base font-semibold text-slate-100 mt-0.5">
                    Operator Alert Review & Approval
                  </h3>
                </div>
                <div className="text-xs font-mono text-slate-300">
                  Approval: {activeAlert.approval_status} · Delivery:{" "}
                  {activeAlert.delivery_status}
                </div>
              </div>

              {actionMsg && (
                <div
                  className={`rounded p-3 text-xs border ${
                    actionMsg.type === "ok"
                      ? "bg-emerald-950/30 border-emerald-800 text-emerald-200"
                      : "bg-rose-950/30 border-rose-800 text-rose-200"
                  }`}
                >
                  {actionMsg.text}
                </div>
              )}

              {activeAlert.delivery_error && (
                <div className="rounded p-3 text-xs bg-rose-950/30 border border-rose-800/70 text-rose-200">
                  Previous Delivery Error: {activeAlert.delivery_error}
                </div>
              )}

              <div className="space-y-3 text-xs">
                <div>
                  <label className="block font-medium text-slate-300 mb-1">
                    Recipient Email
                  </label>
                  <input
                    type="email"
                    value={recipient}
                    onChange={(e) => setRecipient(e.target.value)}
                    disabled={activeAlert.delivery_status === "SENT"}
                    className="w-full bg-[#07090E] border border-slate-700 rounded px-3 py-2 text-slate-100 font-mono focus:outline-none focus:border-cyan-500"
                  />
                </div>

                <div>
                  <label className="block font-medium text-slate-300 mb-1">
                    Email Subject
                  </label>
                  <input
                    type="text"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    disabled={activeAlert.delivery_status === "SENT"}
                    className="w-full bg-[#07090E] border border-slate-700 rounded px-3 py-2 text-slate-100 focus:outline-none focus:border-cyan-500"
                  />
                </div>

                <div>
                  <label className="block font-medium text-slate-300 mb-1">
                    Notification Body (Section 6 Standard Format)
                  </label>
                  <textarea
                    rows={16}
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    disabled={activeAlert.delivery_status === "SENT"}
                    className="w-full bg-[#07090E] border border-slate-700 rounded p-3 text-slate-200 font-mono text-xs leading-relaxed focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={handleDownloadEml}
                  className="px-3 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export .EML Draft
                </button>

                <div className="flex items-center gap-2">
                  {activeAlert.delivery_status !== "SENT" &&
                    activeAlert.approval_status !== "REJECTED" && (
                      <>
                        <button
                          type="button"
                          onClick={handleReject}
                          className="px-3.5 py-2 text-xs font-medium bg-[#07090E] hover:bg-slate-800 text-rose-300 border border-rose-800/60 rounded inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                          Reject Draft
                        </button>
                        <button
                          type="button"
                          disabled={sending}
                          onClick={handleRequestApproveAndSend}
                          className="px-4 py-2 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 rounded inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                        >
                          {sending ? (
                            "Sending..."
                          ) : (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              <Send className="w-3.5 h-3.5" />
                              {activeAlert.delivery_status === "FAILED"
                                ? "Retry Approved Send"
                                : "Approve & Send Email"}
                            </>
                          )}
                        </button>
                      </>
                    )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Explicit Confirmation Modal before Dispatching Email */}
      {confirmOpen && activeAlert && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-email-title"
        >
          <div className="w-full max-w-lg bg-[#0E131D] border border-slate-700 rounded-lg shadow-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-4 border-b border-slate-800 pb-3">
              <div>
                <h4
                  id="confirm-email-title"
                  className="text-base font-semibold text-slate-100"
                >
                  Confirm Alert Email Dispatch
                </h4>
                <p className="text-xs text-slate-400 mt-0.5 font-mono">
                  {activeAlert.alert_id} · Event {activeAlert.event_id}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="text-slate-400 hover:text-slate-200 p-1"
                aria-label="Close confirmation dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5 text-xs bg-[#07090E] border border-slate-800 rounded p-3.5">
              <div>
                <span className="text-slate-400">Sender Transport: </span>
                <span className="font-mono text-slate-100">
                  {activeTransportLabel}
                </span>
              </div>
              <div>
                <span className="text-slate-400">Recipient: </span>
                <span className="font-mono text-cyan-300">{recipient}</span>
              </div>
              <div>
                <span className="text-slate-400">Subject: </span>
                <span className="text-slate-200">{subject}</span>
              </div>
            </div>

            {!gmailAccessToken && !smtpConfigured ? (
              <div className="space-y-3 bg-amber-950/30 border border-amber-800/70 rounded p-3.5 text-xs text-amber-200">
                <p>
                  Connect your Gmail account below to send this conjunction alert directly to{" "}
                  <span className="font-mono font-semibold">{recipient}</span>.
                </p>
                <GoogleSignInButton
                  onClick={() => void onGmailSignIn()}
                  loading={gmailAuthLoading}
                />
              </div>
            ) : (
              <p className="text-xs text-slate-300 leading-relaxed">
                Are you sure you want to send this conjunction alert email{" "}
                {gmailAccessToken ? "from your Gmail account " : "via server SMTP "}
                to <span className="font-mono text-slate-100">{recipient}</span>? Preliminary screening caveats and uncertainty notices remain included in the message.
              </p>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-800">
              <button
                type="button"
                disabled={sending}
                onClick={() => setConfirmOpen(false)}
                className="px-3.5 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={sending || (!gmailAccessToken && !smtpConfigured)}
                onClick={handleConfirmSend}
                className="px-4 py-2 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-45 text-slate-950 rounded inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                {sending ? "Sending Email..." : "Confirm & Send Email"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
