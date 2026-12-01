"use client";

import { useState } from "react";
import type { ProcessResult, EmailOut } from "@/lib/types";

const KIND_LABEL: Record<EmailOut["kind"], string> = {
  INVITE: "Invite",
  REMINDER: "Reminder",
  CLARIFY: "Clarification",
  WAITLIST: "Waitlist",
  FINAL_HEADCOUNT: "Final headcount → host",
  ESCALATION: "Escalation → host",
  ERROR: "Error → host",
};

export default function Page() {
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ProcessResult | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setLoading(true);
    setErr(null);
    setResult(null);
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
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <main>
      <header>
        <h1>Basil &amp; Brass — RSVP Assistant</h1>
        <p>
          Upload an event roster (<code>.xlsx</code> with <b>Guests</b> and{" "}
          <b>Event</b> sheets). The system emails every guest, chases
          non-responders, interprets replies with Gemini Flash, applies capacity +
          VIP rules, and hands the host a Final headcount. It never contacts
          the caterer.
        </p>
      </header>

      <form className="card" onSubmit={onSubmit}>
        <h2>Upload roster</h2>
        <div className="upload">
          <input
            type="file"
            accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => setFile(e.target.files?.[0] || null)}
          />
          <button className="btn" type="submit" disabled={!file || loading}>
            {loading ? "Running…" : "Run RSVP cycle"}
          </button>
        </div>
      </form>

      {err && <div className="err">Network error: {err}</div>}

      {result && (
        <>
          {result.status === "error" && (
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

          {result.status === "ok" && result.event && (
            <>
              <div className="card">
                <h2>Event</h2>
                <table>
                  <tbody>
                    <tr>
                      <th>Event ID</th>
                      <td>{result.event.event_id}</td>
                    </tr>
                    <tr>
                      <th>Name</th>
                      <td>{result.event.event_name}</td>
                    </tr>
                    <tr>
                      <th>Venue capacity</th>
                      <td>{result.event.venue_capacity}</td>
                    </tr>
                    <tr>
                      <th>Host</th>
                      <td>{result.event.host_email}</td>
                    </tr>
                    <tr>
                      <th>Reminder gap</th>
                      <td>{result.event.reminder_gap_minutes} min</td>
                    </tr>
                    <tr>
                      <th>RSVP window</th>
                      <td>{result.event.rsvp_window_minutes} min</td>
                    </tr>
                    <tr>
                      <th>Classifier</th>
                      <td>
                        {result.classifier_mode === "gemini"
                          ? "Gemini API"
                          : "Rule-based fallback"}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="card">
                <h2>Totals</h2>
                <div className="totals">
                  <div className="stat">
                    <b>{result.totals.total_headcount}</b>
                    <span>Total headcount</span>
                  </div>
                  <div className="stat">
                    <b>{result.totals.attending_guests}</b>
                    <span>Attending guests</span>
                  </div>
                  <div className="stat">
                    <b>{result.totals.plus_ones}</b>
                    <span>Plus-ones</span>
                  </div>
                  <div className="stat">
                    <b>{result.totals.waitlisted}</b>
                    <span>Waitlisted</span>
                  </div>
                  <div className="stat">
                    <b>{result.totals.declined}</b>
                    <span>Declined</span>
                  </div>
                  <div className="stat">
                    <b>{result.totals.no_reply}</b>
                    <span>No reply</span>
                  </div>
                </div>
                <div style={{ marginTop: 14 }}>
                  <b>Dietary:</b>{" "}
                  {Object.keys(result.totals.dietary).length === 0
                    ? "(none specified)"
                    : Object.entries(result.totals.dietary)
                        .sort((a, b) => b[1] - a[1])
                        .map(([k, v]) => `${k} × ${v}`)
                        .join(", ")}
                </div>
              </div>

              <div className="card">
                <h2>Per-guest outcome</h2>
                <table>
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>Name</th>
                      <th>Status</th>
                      <th>Plus-ones</th>
                      <th>Dietary</th>
                      <th>Reply</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.outcomes.map((o) => (
                      <tr key={o.guest_id}>
                        <td>
                          {o.guest_id}
                          {o.vip && <span className="pill VIP">VIP</span>}
                          {o.escalated && (
                            <span className="pill NO_REPLY" style={{ marginLeft: 4 }}>
                              ESC
                            </span>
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
        </>
      )}

      <footer>
        Basil &amp; Brass RSVP Assistant · Mesa Term 2 Mid-term Build
      </footer>
    </main>
  );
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
