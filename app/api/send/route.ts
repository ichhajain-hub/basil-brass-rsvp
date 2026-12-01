import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import type { EmailOut } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 60;

// Resend's free tier without a verified domain can ONLY send from
// onboarding@resend.dev AND can ONLY deliver to the account owner's email.
// So in "test" mode (the default) we rewrite every recipient to a single
// address chosen by the user — great for the demo and safe for fake rosters.
const DEFAULT_FROM = "Basil & Brass <onboarding@resend.dev>";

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
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "RESEND_API_KEY is not set on the server. Add it in Vercel → Settings → Environment Variables, then redeploy.",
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

  const from = process.env.RESEND_FROM || DEFAULT_FROM;
  const resend = new Resend(key);
  const results: SendResult[] = [];

  // Resend free tier is 2 rps — send sequentially with a tiny gap.
  for (let i = 0; i < emails.length; i++) {
    const em = emails[i];
    const recipient = mode === "test" ? test_recipient! : em.to;
    // In test mode, tag the subject so you can tell which original guest it was for.
    const subject =
      mode === "test"
        ? `[TEST → was ${em.to}] ${em.subject}`
        : em.subject;

    try {
      const r = await resend.emails.send({
        from,
        to: recipient,
        subject,
        text: em.body,
      });
      if (r.error) {
        results.push({
          index: i,
          kind: em.kind,
          original_to: em.to,
          sent_to: recipient,
          status: "failed",
          error: r.error.message || String(r.error),
        });
      } else {
        results.push({
          index: i,
          kind: em.kind,
          original_to: em.to,
          sent_to: recipient,
          status: "sent",
          id: r.data?.id,
        });
      }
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

    // 600 ms gap keeps us comfortably under 2 rps.
    if (i < emails.length - 1) await new Promise((r) => setTimeout(r, 600));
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
