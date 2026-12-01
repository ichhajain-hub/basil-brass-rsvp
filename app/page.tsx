"use client";

import { useMemo, useState } from "react";
import type { ProcessResult, EmailOut, GuestOutcome } from "@/lib/types";

const KIND_LABEL: Record<EmailOut["kind"], string> = {
  INVITE: "Invite",
  REMINDER: "Reminder",
  CLARIFY: "Clarification",
  WAITLIST: "Waitlist",
  FINAL_HEADCOUNT: "Final headcount → host",
  ESCALATION: "Escalation → host",
  ERROR: "Error → host",
};

type Decision = "pending" | "approved" | "rejected";

type SendResult = {
  index: number;
  kind: EmailOut["kind"];
  original_to: string;
  sent_to: string;
  status: "sent" | "failed";
  id?: string;
  error?: string;
};
type SendResponse = {
  ok: boolean;
  from?: string;
  mode?: "test" | "live";
  test_recipient?: string | null;
  sent?: number;
  failed?: number;
  results?: SendResult[];
  error?: string;
};

export default function Page() {
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ProcessResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});

  // Email sending state
  const [sendMode, setSendMode] = useState<"test" | "live">("test");
  const [testRecipient, setTestRecipient] = useState<string>("");
  const [sending, setSending] = useState(false);
  const [sendResponse, setSendResponse] = useState<SendResponse | null>(null);
  const [sendErr, setSendErr] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setLoading(true);
    setErr(null);
    setResult(null);
    setDecisions({});
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/process", { method: "POST", body: fd });
      const text = await res.text();
      let data: ProcessResult;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error(`Server returned ${res.status}: ${text.slice(0, 300)}`);
      }
      setResult(data);
      setSendResponse(null);
      setSendErr(null);
      // Default every escalated VIP to pending.
      if (data.status === "ok") {
        const init: Record<string, Decision> = {};
        for (const o of data.outcomes) {
          if (o.escalated) init[o.guest_id] = "pending";
        }
        setDecisions(init);
        // Pre-fill test recipient with host email.
        if (data.event?.host_email && !testRecipient) {
          setTestRecipient(data.event.host_email);
        }
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  // Recompute totals factoring in approvals.
  const live = useMemo(() => {
    if (!result || result.status !== "ok") return null;
    const approvedIds = new Set(
      Object.entries(decisions)
        .filter(([, d]) => d === "approved")
        .map(([id]) => id)
    );

    const liveOutcomes: GuestOutcome[] = result.outcomes.map((o) =>
      approvedIds.has(o.guest_id)
        ? { ...o, final_status: "ATTENDING" as const }
        : o
    );

    const t = {
      total_headcount: 0,
      attending_guests: 0,
      plus_ones: 0,
      declined: 0,
      waitlisted: 0,
      no_reply: 0,
      dietary: { ...result.totals.dietary } as Record<string, number>,
    };
    for (const o of liveOutcomes) {
      if (o.final_status === "ATTENDING") {
        t.attending_guests += 1;
        t.plus_ones += o.plus_ones;
        t.total_headcount += 1 + o.plus_ones;
      } else if (o.final_status === "DECLINED") t.declined += 1;
      else if (o.final_status === "WAITLISTED") t.waitlisted += 1;
      else if (o.final_status === "NO_REPLY") t.no_reply += 1;
    }
    return { outcomes: liveOutcomes, totals: t };
  }, [result, decisions]);

  function setDecision(id: string, d: Decision) {
    setDecisions((prev) => ({ ...prev, [id]: d }));
  }

  async function sendEmails() {
    if (!result || result.status !== "ok") return;
    if (sendMode === "live") {
      const warn = `LIVE MODE will email ${result.emails.length} addresses from the roster.\n\nResend requires a verified domain for live sends. Without one, every message will fail.\n\nContinue?`;
      if (!window.confirm(warn)) return;
    }
    if (sendMode === "test" && !testRecipient) {
      setSendErr("Enter the email address that should receive all test messages.");
      return;
    }
    setSending(true);
    setSendErr(null);
    setSendResponse(null);
    try {
      const res = await fetch("/api/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          emails: result.emails,
          mode: sendMode,
          test_recipient: testRecipient || undefined,
        }),
      });
      const data: SendResponse = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Server returned ${res.status}`);
      }
      setSendResponse(data);
    } catch (e) {
      setSendErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  }

  function downloadFinal() {
    if (!result || !result.event || !live) return;
    const ev = result.event;
    const lines: string[] = [];
    lines.push(`BASIL & BRASS — FINAL GUEST LIST`);
    lines.push(`Event: ${ev.event_name} (${ev.event_id})`);
    lines.push(`Host: ${ev.host_email}`);
    lines.push(`Venue capacity: ${ev.venue_capacity}`);
    lines.push(
      `Generated: ${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST`
    );
    lines.push(``);
    lines.push(`─────────────────────────────`);
    lines.push(`HEADCOUNT`);
    lines.push(`─────────────────────────────`);
    lines.push(`Total headcount (guests + plus-ones): ${live.totals.total_headcount}`);
    lines.push(`  Attending guests: ${live.totals.attending_guests}`);
    lines.push(`  Plus-ones:        ${live.totals.plus_ones}`);
    lines.push(`  Waitlisted:       ${live.totals.waitlisted}`);
    lines.push(`  Declined:         ${live.totals.declined}`);
    lines.push(`  No reply:         ${live.totals.no_reply}`);
    const approvedCount = Object.values(decisions).filter((d) => d === "approved").length;
    const rejectedCount = Object.values(decisions).filter((d) => d === "rejected").length;
    if (approvedCount || rejectedCount) {
      lines.push(``);
      lines.push(`Host approvals applied: ${approvedCount} approved, ${rejectedCount} rejected`);
    }
    lines.push(``);
    lines.push(`─────────────────────────────`);
    lines.push(`DIETARY REQUIREMENTS`);
    lines.push(`─────────────────────────────`);
    const dietEntries = Object.entries(live.totals.dietary).sort((a, b) => b[1] - a[1]);
    if (dietEntries.length === 0) lines.push(`(none specified)`);
    else for (const [k, v] of dietEntries) lines.push(`  ${k.padEnd(18)} ${v}`);
    lines.push(``);
    lines.push(`─────────────────────────────`);
    lines.push(`GUEST LIST`);
    lines.push(`─────────────────────────────`);
    lines.push(
      [
        "ID".padEnd(6),
        "Name".padEnd(24),
        "Status".padEnd(12),
        "+1s".padEnd(4),
        "Dietary",
      ].join(" ")
    );
    for (const o of live.outcomes) {
      lines.push(
        [
          o.guest_id.padEnd(6),
          (o.name + (o.vip ? " ★" : "")).padEnd(24),
          o.final_status.padEnd(12),
          String(o.plus_ones).padEnd(4),
          o.dietary.join(", ") || "—",
        ].join(" ")
      );
    }
    lines.push(``);
    lines.push(`Generated by the Basil & Brass RSVP Assistant.`);

    const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${ev.event_id}_final_headcount.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // Escalated outcomes (VIP no-reply) are the approval queue.
  const approvalQueue = result?.outcomes.filter((o) => o.escalated) ?? [];

  return (
    <main>
      <header className="brand">
        <div className="brand-mark">B&amp;B</div>
        <div>
          <h1>Basil &amp; Brass</h1>
          <div className="eyebrow">RSVP Assistant · Events Operations</div>
        </div>
      </header>

      <p className="lede">
        Upload an event roster (<code>.xlsx</code> with <b>Guests</b> and{" "}
        <b>Event</b> sheets). The assistant emails every guest, chases
        non-responders, interprets replies with Gemini Flash, applies capacity
        and VIP rules, surfaces a human-review queue for VIP escalations, and
        hands the host a Final headcount. It never contacts the caterer.
      </p>

      <form className="card upload-card" onSubmit={onSubmit}>
        <div>
          <h2>Upload roster</h2>
          <div className="muted small">XLSX with Guests + Event sheets</div>
        </div>
        <div className="upload">
          <input
            type="file"
            accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => setFile(e.target.files?.[0] || null)}
          />
          <button className="btn primary" type="submit" disabled={!file || loading}>
            {loading ? "Running…" : "Run RSVP cycle"}
          </button>
        </div>
      </form>

      {err && <div className="err">Network error: {err}</div>}

      {result && result.status === "error" && (
        <div className="card">
          <h2>File rejected — nothing has been sent to guests</h2>
          <ul>
            {result.errors.map((e, i) => (
              <li key={i}>
                <span className="tag">[{e.field}]</span> {e.message}
              </li>
            ))}
          </ul>
          {result.emails[0] && <EmailView email={result.emails[0]} />}
        </div>
      )}

      {result && result.status === "ok" && result.event && live && (
        <>
          {/* EVENT */}
          <div className="card">
            <h2>Event</h2>
            <div className="event-grid">
              <div><b>{result.event.event_name}</b><span>{result.event.event_id}</span></div>
              <div><b>{result.event.venue_capacity}</b><span>Venue capacity</span></div>
              <div><b>{result.event.host_email}</b><span>Host</span></div>
              <div>
                <b>{result.classifier_mode === "gemini" ? "Gemini Flash" : "Rule-based"}</b>
                <span>Reply classifier</span>
              </div>
            </div>
          </div>

          {/* LIVE HEADCOUNT */}
          <div className="card headline">
            <div className="headline-row">
              <div>
                <h2>Final headcount</h2>
                <div className="muted small">
                  Live — recalculates when you approve or reject VIP escalations
                </div>
              </div>
              <button className="btn primary" onClick={downloadFinal}>
                ↓ Download final list
              </button>
            </div>
            <div className="totals">
              <div className="stat big">
                <b>{live.totals.total_headcount}</b>
                <span>Total headcount</span>
              </div>
              <div className="stat">
                <b>{live.totals.attending_guests}</b>
                <span>Attending guests</span>
              </div>
              <div className="stat">
                <b>{live.totals.plus_ones}</b>
                <span>Plus-ones</span>
              </div>
              <div className="stat">
                <b>{live.totals.waitlisted}</b>
                <span>Waitlisted</span>
              </div>
              <div className="stat">
                <b>{live.totals.declined}</b>
                <span>Declined</span>
              </div>
              <div className="stat">
                <b>{live.totals.no_reply}</b>
                <span>No reply</span>
              </div>
            </div>
          </div>

          {/* SEND EMAILS */}
          <div className="card send-card">
            <h2>
              Send emails to guests
              <span className="count-chip send-chip">{result.emails.length}</span>
            </h2>
            <div className="muted small" style={{ marginBottom: 14 }}>
              Dispatches every email above through Resend. In <b>test mode</b> all
              messages go to one address you control (safe for the demo). In <b>live
              mode</b> they go to the real guest and host addresses — this requires
              a verified domain in Resend.
            </div>

            <div className="send-controls">
              <div className="mode-toggle" role="radiogroup" aria-label="Send mode">
                <button
                  type="button"
                  className={`mode-opt ${sendMode === "test" ? "active" : ""}`}
                  onClick={() => setSendMode("test")}
                >
                  <b>Test mode</b>
                  <span>Redirect to one inbox</span>
                </button>
                <button
                  type="button"
                  className={`mode-opt ${sendMode === "live" ? "active" : ""}`}
                  onClick={() => setSendMode("live")}
                >
                  <b>Live mode</b>
                  <span>Real guest addresses</span>
                </button>
              </div>

              {sendMode === "test" && (
                <label className="test-recipient">
                  <span>Send every email to:</span>
                  <input
                    type="email"
                    value={testRecipient}
                    onChange={(e) => setTestRecipient(e.target.value)}
                    placeholder="you@example.com"
                  />
                </label>
              )}

              <button
                className="btn primary send-btn"
                onClick={sendEmails}
                disabled={sending}
              >
                {sending
                  ? `Sending ${result.emails.length}…`
                  : `Send ${result.emails.length} emails`}
              </button>
            </div>

            {sendErr && <div className="err" style={{ marginTop: 14 }}>{sendErr}</div>}

            {sendResponse && sendResponse.ok && (
              <div className="send-results">
                <div className="send-summary">
                  <div className="stat ok">
                    <b>{sendResponse.sent}</b>
                    <span>Sent</span>
                  </div>
                  <div className="stat fail">
                    <b>{sendResponse.failed}</b>
                    <span>Failed</span>
                  </div>
                  <div className="stat">
                    <b>{sendResponse.mode === "test" ? "TEST" : "LIVE"}</b>
                    <span>
                      {sendResponse.mode === "test"
                        ? `→ ${sendResponse.test_recipient}`
                        : "to real addresses"}
                    </span>
                  </div>
                </div>
                <details>
                  <summary className="muted small">
                    Per-email delivery log ({sendResponse.results?.length})
                  </summary>
                  <table className="send-log">
                    <thead>
                      <tr>
                        <th>Status</th>
                        <th>Kind</th>
                        <th>Original to</th>
                        <th>Sent to</th>
                        <th>ID / error</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sendResponse.results?.map((r) => (
                        <tr key={r.index}>
                          <td>
                            <span className={`pill ${r.status === "sent" ? "ATTENDING" : "NO_REPLY"}`}>
                              {r.status}
                            </span>
                          </td>
                          <td className="tag">{r.kind}</td>
                          <td className="tag">{r.original_to}</td>
                          <td className="tag">{r.sent_to}</td>
                          <td className="tag">{r.id || r.error || ""}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              </div>
            )}
          </div>

          {/* APPROVALS */}
          {approvalQueue.length > 0 && (
            <div className="card approvals">
              <h2>
                Host approvals required
                <span className="count-chip">{approvalQueue.length}</span>
              </h2>
              <div className="muted small" style={{ marginBottom: 14 }}>
                These VIPs did not reply before the RSVP window closed. The system has
                NOT seated them. You decide — Approve to hold a seat in the final
                headcount, Reject to leave them out.
              </div>
              <div className="approval-list">
                {approvalQueue.map((o) => {
                  const d = decisions[o.guest_id] ?? "pending";
                  return (
                    <div key={o.guest_id} className={`approval ${d}`}>
                      <div className="approval-who">
                        <div className="who-top">
                          <span className="pill VIP">VIP</span>
                          <b>{o.name}</b>
                          <span className="muted small">{o.guest_id}</span>
                        </div>
                        <div className="muted small">{o.email}</div>
                      </div>
                      <div className="approval-actions">
                        {d === "pending" ? (
                          <>
                            <button
                              className="btn approve"
                              onClick={() => setDecision(o.guest_id, "approved")}
                            >
                              ✓ Approve
                            </button>
                            <button
                              className="btn reject"
                              onClick={() => setDecision(o.guest_id, "rejected")}
                            >
                              ✕ Reject
                            </button>
                          </>
                        ) : (
                          <div className="decision">
                            <span className={`pill ${d}`}>
                              {d === "approved" ? "APPROVED" : "REJECTED"}
                            </span>
                            <button
                              className="btn undo"
                              onClick={() => setDecision(o.guest_id, "pending")}
                            >
                              Undo
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* DIETARY OVERVIEW */}
          <div className="card">
            <h2>Dietary overview</h2>
            {Object.keys(live.totals.dietary).length === 0 ? (
              <div className="muted small">No dietary requirements reported.</div>
            ) : (
              <>
                <div className="diet-grid">
                  {Object.entries(live.totals.dietary)
                    .sort((a, b) => b[1] - a[1])
                    .map(([k, v]) => (
                      <div key={k} className="diet-tile">
                        <div className="diet-icon">{dietIcon(k)}</div>
                        <div>
                          <b>{v}</b>
                          <span>{k}</span>
                        </div>
                      </div>
                    ))}
                </div>
                <h3 className="sub">Notes per guest</h3>
                <table className="diet-table">
                  <thead>
                    <tr>
                      <th>Guest</th>
                      <th>Dietary</th>
                      <th>Reply excerpt</th>
                    </tr>
                  </thead>
                  <tbody>
                    {live.outcomes
                      .filter((o) => o.final_status === "ATTENDING" && o.dietary.length > 0)
                      .map((o) => (
                        <tr key={o.guest_id}>
                          <td>
                            <b>{o.name}</b>
                            <div className="muted small">{o.guest_id}</div>
                          </td>
                          <td>
                            {o.dietary.map((d) => (
                              <span key={d} className="diet-pill">{d}</span>
                            ))}
                          </td>
                          <td className="tag">
                            {o.raw_reply?.slice(0, 120) || "—"}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </>
            )}
          </div>

          {/* PER-GUEST */}
          <div className="card">
            <h2>Per-guest outcome</h2>
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Name</th>
                  <th>Status</th>
                  <th>+1s</th>
                  <th>Dietary</th>
                  <th>Reply</th>
                </tr>
              </thead>
              <tbody>
                {live.outcomes.map((o) => (
                  <tr key={o.guest_id}>
                    <td>
                      {o.guest_id}
                      {o.vip && <span className="pill VIP">VIP</span>}
                      {o.escalated && (
                        <span className="pill ESC" style={{ marginLeft: 4 }}>ESC</span>
                      )}
                    </td>
                    <td>{o.name}</td>
                    <td>
                      <span className={`pill ${o.final_status}`}>
                        {o.final_status}
                      </span>
                    </td>
                    <td>{o.plus_ones}</td>
                    <td>{o.dietary.join(", ")}</td>
                    <td>
                      <span className="tag">
                        {o.raw_reply ? o.raw_reply : "(no reply)"}
                      </span>
                      {o.reminders_sent > 0 && (
                        <div className="tag">
                          {o.reminders_sent} reminder(s) sent
                        </div>
                      )}
                      {o.clarifying_sent && (
                        <div className="tag">1 clarification sent</div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* EMAILS */}
          <div className="card">
            <h2>Emails sent ({result.emails.length})</h2>
            {["FINAL_HEADCOUNT", "ESCALATION", "WAITLIST", "CLARIFY", "REMINDER", "INVITE"].map(
              (kind) => {
                const group = result.emails.filter((e) => e.kind === kind);
                if (group.length === 0) return null;
                return (
                  <details key={kind} open={kind === "FINAL_HEADCOUNT" || kind === "ESCALATION"}>
                    <summary>
                      <b>{KIND_LABEL[kind as EmailOut["kind"]]}</b> ({group.length})
                    </summary>
                    <div style={{ marginTop: 10 }}>
                      {group.map((em, i) => (
                        <EmailView key={i} email={em} />
                      ))}
                    </div>
                  </details>
                );
              }
            )}
          </div>
        </>
      )}

      <footer>
        Basil &amp; Brass · RSVP Assistant · Mesa Term 2 Mid-term Build
      </footer>
    </main>
  );
}

function dietIcon(k: string): string {
  const t = k.toLowerCase();
  if (t.includes("jain")) return "☸";
  if (t.includes("vegan")) return "🌱";
  if (t.includes("veg")) return "🥗";
  if (t.includes("gluten")) return "🌾";
  if (t.includes("halal")) return "☪";
  if (t.includes("kosher")) return "✡";
  if (t.includes("nut")) return "🥜";
  if (t.includes("dairy") || t.includes("lactose")) return "🥛";
  return "•";
}

function EmailView({ email }: { email: EmailOut }) {
  return (
    <div className="email">
      <div className="meta">To: {email.to}</div>
      <div className="subj">{email.subject}</div>
      <pre>{email.body}</pre>
    </div>
  );
}
