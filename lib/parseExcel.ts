import * as XLSX from "xlsx";
import type { Guest, EventConfig, ValidationError } from "./types";

export type ParseResult = {
  guests: Guest[] | null;
  event: EventConfig | null;
  errors: ValidationError[];
};

const asString = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  return String(v).trim();
};

const asBool = (v: unknown): boolean => {
  const s = asString(v).toLowerCase();
  return s === "yes" || s === "y" || s === "true" || s === "1";
};

const asInt = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.trunc(n);
};

const isValidEmail = (e: string): boolean =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

export async function parseExcel(buf: ArrayBuffer): Promise<ParseResult> {
  const errors: ValidationError[] = [];
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(buf, { type: "array" });
  } catch (e) {
    errors.push({
      field: "file",
      message: "The uploaded file could not be read as an Excel workbook.",
    });
    return { guests: null, event: null, errors };
  }

  const names = wb.SheetNames.map((n) => n.trim().toLowerCase());
  const guestsIdx = names.indexOf("guests");
  const eventIdx = names.indexOf("event");

  if (guestsIdx === -1) {
    errors.push({
      field: "sheet:Guests",
      message: 'Missing sheet "Guests".',
    });
  }
  if (eventIdx === -1) {
    errors.push({
      field: "sheet:Event",
      message: 'Missing sheet "Event".',
    });
  }

  let guests: Guest[] | null = null;
  if (guestsIdx !== -1) {
    const ws = wb.Sheets[wb.SheetNames[guestsIdx]];
    const rows: Record<string, unknown>[] = XLSX.utils.sheet_to_json(ws, {
      defval: "",
    });
    if (rows.length === 0) {
      errors.push({
        field: "sheet:Guests",
        message: "Guest list is empty.",
      });
    }
    const seen = new Set<string>();
    const g: Guest[] = [];
    rows.forEach((row, i) => {
      const guest_id = asString(row.guest_id ?? row["guest id"] ?? row.id);
      const name = asString(row.name);
      const email = asString(row.email).toLowerCase();
      const vip = asBool(row.vip);
      const rowNum = i + 2;

      if (!guest_id) {
        errors.push({
          field: `Guests!A${rowNum}`,
          message: `Row ${rowNum}: guest_id is missing.`,
        });
        return;
      }
      if (seen.has(guest_id)) {
        errors.push({
          field: `Guests!A${rowNum}`,
          message: `Row ${rowNum}: duplicate guest_id "${guest_id}".`,
        });
        return;
      }
      seen.add(guest_id);
      if (!name) {
        errors.push({
          field: `Guests!B${rowNum}`,
          message: `Row ${rowNum} (${guest_id}): name is missing.`,
        });
      }
      if (!email) {
        errors.push({
          field: `Guests!C${rowNum}`,
          message: `Row ${rowNum} (${guest_id} ${name || "?"}): email is missing.`,
        });
      } else if (!isValidEmail(email)) {
        errors.push({
          field: `Guests!C${rowNum}`,
          message: `Row ${rowNum} (${guest_id}): email "${email}" is not a valid address.`,
        });
      }
      g.push({ guest_id, name, email, vip });
    });
    guests = g;
  }

  let event: EventConfig | null = null;
  if (eventIdx !== -1) {
    const ws = wb.Sheets[wb.SheetNames[eventIdx]];
    const rows: Record<string, unknown>[] = XLSX.utils.sheet_to_json(ws, {
      defval: "",
    });
    if (rows.length === 0) {
      errors.push({
        field: "sheet:Event",
        message: "Event sheet is empty.",
      });
    } else {
      const r = rows[0];
      const event_id = asString(r.event_id ?? r["event id"]);
      const event_name = asString(r.event_name ?? r["event name"]);
      const venue_capacity = asInt(r.venue_capacity ?? r["venue capacity"]);
      const host_email = asString(r.host_email ?? r["host email"]).toLowerCase();
      const reminder_gap_minutes = asInt(
        r.reminder_gap_minutes ?? r["reminder gap minutes"]
      );
      const rsvp_window_minutes = asInt(
        r.rsvp_window_minutes ?? r["rsvp window minutes"]
      );

      if (!event_id)
        errors.push({ field: "Event.event_id", message: "event_id is missing." });
      if (!event_name)
        errors.push({
          field: "Event.event_name",
          message: "event_name is missing.",
        });
      if (venue_capacity === null || venue_capacity <= 0)
        errors.push({
          field: "Event.venue_capacity",
          message: "venue_capacity must be a positive integer.",
        });
      if (!host_email)
        errors.push({
          field: "Event.host_email",
          message: "host_email is missing.",
        });
      else if (!isValidEmail(host_email))
        errors.push({
          field: "Event.host_email",
          message: `host_email "${host_email}" is not a valid address.`,
        });
      if (reminder_gap_minutes === null || reminder_gap_minutes <= 0)
        errors.push({
          field: "Event.reminder_gap_minutes",
          message: "reminder_gap_minutes must be a positive integer.",
        });
      if (rsvp_window_minutes === null || rsvp_window_minutes <= 0)
        errors.push({
          field: "Event.rsvp_window_minutes",
          message: "rsvp_window_minutes must be a positive integer.",
        });

      if (
        event_id &&
        event_name &&
        venue_capacity !== null &&
        venue_capacity > 0 &&
        host_email &&
        isValidEmail(host_email) &&
        reminder_gap_minutes !== null &&
        reminder_gap_minutes > 0 &&
        rsvp_window_minutes !== null &&
        rsvp_window_minutes > 0
      ) {
        event = {
          event_id,
          event_name,
          venue_capacity,
          host_email,
          reminder_gap_minutes,
          rsvp_window_minutes,
        };
      }
    }
  }

  return { guests, event, errors };
}
