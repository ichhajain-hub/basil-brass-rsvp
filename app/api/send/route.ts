import { NextRequest, NextResponse } from "next/server";
import nodemailer from "nodemailer";
import type { EmailOut } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 60;

type SendBody = {
  emails: EmailOut[];
  mode: "test" | "live";
  // In test mode, every email is rerouted to this address.
  test_recipient?: string;
};

type SendResult = {
  index: number;
  kind: EmailOut["kind"];
  original_to: string;
  sent_to: string;
  status: "sent" | "failed";
  id?: string;
  error?: string;
};

export async function POST(req: NextRequest) {
  // Accept either case — Vercel's env var keys are case-sensitive and
  // locked after creation, so we read whichever the user stored.
  const user = process.env.GMAIL_USER || process.env.gmail_user;
  const pass =
    process.env.GMAIL_APP_PASSWORD || process.env.gmail_app_password;
  if (!user || !pass) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "GMAIL_USER and GMAIL_APP_PASSWORD must be set on the server. Enable 2FA on your Google account, create an App Password at https://myaccount.google.com/apppasswords, and add both to Vercel → Settings → Environment Variables.",
      },
      { status: 500 }
    );
  }

  let body: SendBody;
  try {
    body = (await req.json()) as SendBody;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const { emails, mode, test_recipient } = body;
  if (!Array.isArray(emails) || emails.length === 0) {
    return NextResponse.json({ ok: false, error: "No emails to send." }, { status: 400 });
  }
  if (mode === "test" && !test_recipient) {
    return NextResponse.json(
      { ok: false, error: "test_recipient is required in test mode." },
      { status: 400 }
    );
  }

  // Gmail SMTP with an App Password. Port 465 TLS is the simplest reliable
  // config; 587 STARTTLS also works but has more edge cases.
  const transporter = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user, pass },
  });

  const fromName = process.env.MAIL_FROM_NAME || "Basil & Brass";
  const from = `"${fromName}" <${user}>`;

  const results: SendResult[] = [];

  // Gmail's send rate is generous; a small gap keeps us well-behaved on
  // shared IPs and avoids being flagged as bulk.
  for (let i = 0; i < emails.length; i++) {
    const em = emails[i];
    const recipient = mode === "test" ? test_recipient! : em.to;
    const subject =
      mode === "test"
        ? `[TEST → was ${em.to}] ${em.subject}`
        : em.subject;

    try {
      const info = await transporter.sendMail({
        from,
        to: recipient,
        subject,
        text: em.body,
      });
      results.push({
        index: i,
        kind: em.kind,
        original_to: em.to,
        sent_to: recipient,
        status: "sent",
        id: info.messageId,
      });
    } catch (e) {
      results.push({
        index: i,
        kind: em.kind,
        original_to: em.to,
        sent_to: recipient,
        status: "failed",
        error: e instanceof Error ? e.message : String(e),
      });
    }

    if (i < emails.length - 1) await new Promise((r) => setTimeout(r, 300));
  }

  const sent = results.filter((r) => r.status === "sent").length;
  const failed = results.filter((r) => r.status === "failed").length;
  return NextResponse.json({
    ok: true,
    from,
    mode,
    test_recipient: mode === "test" ? test_recipient : null,
    sent,
    failed,
    results,
  });
}
