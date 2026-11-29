import { NextRequest, NextResponse } from "next/server";
import { parseExcel } from "@/lib/parseExcel";
import { runSimulation, buildErrorEmail } from "@/lib/orchestrate";
import type { ProcessResult } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function readBody(req: NextRequest): Promise<ArrayBuffer | null> {
  const ct = req.headers.get("content-type") || "";
  if (ct.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    if (file && typeof (file as Blob).arrayBuffer === "function") {
      return (file as Blob).arrayBuffer();
    }
    return null;
  }
  // Allow raw Excel bytes for automated test harnesses.
  if (
    ct.includes("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") ||
    ct.includes("application/octet-stream") ||
    ct.includes("application/vnd.ms-excel")
  ) {
    return req.arrayBuffer();
  }
  return null;
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  let buf: ArrayBuffer | null = null;
  try {
    buf = await readBody(req);
  } catch (e) {
    return NextResponse.json(
      {
        status: "error",
        errors: [
          {
            field: "file",
            message:
              "Could not read the uploaded file. Send a .xlsx under multipart/form-data as 'file'.",
          },
        ],
        emails: [],
        outcomes: [],
        totals: emptyTotals(),
        classifier_mode: "rules",
      } satisfies ProcessResult,
      { status: 400 }
    );
  }
  if (!buf) {
    return NextResponse.json(
      {
        status: "error",
        errors: [
          {
            field: "file",
            message:
              "No file was provided. POST a .xlsx as multipart/form-data under the 'file' field.",
          },
        ],
        emails: [],
        outcomes: [],
        totals: emptyTotals(),
        classifier_mode: "rules",
      } satisfies ProcessResult,
      { status: 400 }
    );
  }

  const { guests, event, errors } = await parseExcel(buf);

  if (errors.length > 0 || !guests || !event) {
    const errEmail = buildErrorEmail(
      errors.length > 0
        ? errors
        : [{ field: "file", message: "The uploaded file could not be parsed." }],
      event || null
    );
    return NextResponse.json(
      {
        status: "error",
        event: event || undefined,
        errors:
          errors.length > 0
            ? errors
            : [{ field: "file", message: "The uploaded file could not be parsed." }],
        emails: [errEmail],
        outcomes: [],
        totals: emptyTotals(),
        classifier_mode: "rules",
      } satisfies ProcessResult,
      { status: 200 }
    );
  }

  try {
    const sim = await runSimulation(guests, event);
    return NextResponse.json(
      {
        status: "ok",
        errors: [],
        ...sim,
      } satisfies ProcessResult,
      { status: 200 }
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json(
      {
        status: "error",
        event,
        errors: [{ field: "simulation", message: msg }],
        emails: [
          buildErrorEmail(
            [{ field: "simulation", message: msg }],
            event
          ),
        ],
        outcomes: [],
        totals: emptyTotals(),
        classifier_mode: "rules",
      } satisfies ProcessResult,
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({
    ok: true,
    name: "Basil & Brass RSVP Assistant",
    endpoints: {
      "POST /api/process":
        "multipart/form-data with field 'file' = .xlsx matching the template",
    },
  });
}

function emptyTotals(): ProcessResult["totals"] {
  return {
    total_headcount: 0,
    attending_guests: 0,
    plus_ones: 0,
    declined: 0,
    waitlisted: 0,
    no_reply: 0,
    dietary: {},
  };
}
