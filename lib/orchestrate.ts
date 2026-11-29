import type {
  EmailOut,
  EventConfig,
  Guest,
  GuestOutcome,
  ProcessResult,
  ValidationError,
} from "./types";
import { classify, type ClassifyMode } from "./classify";
import { scriptReply } from "./simulateReplies";

const subj = (ev: EventConfig, rest: string) => `[${ev.event_id}] ${rest}`;

// Error email, sent to host OR surfaced in UI when host_email itself is missing.
export function buildErrorEmail(
  errors: ValidationError[],
  ev?: EventConfig | null
): EmailOut {
  const subject = ev
    ? subj(ev, "Upload rejected — fix needed before RSVPs go out")
    : "Basil & Brass upload rejected — fix needed before RSVPs go out";
  const body =
    `The event file could not be processed. No invitations have been sent.\n\n` +
    `Please fix the issues below and upload again.\n\n` +
    errors.map((e, i) => `${i + 1}. [${e.field}] ${e.message}`).join("\n") +
    `\n\n— Basil & Brass RSVP Assistant`;
  return {
    to: ev?.host_email || "upload-screen",
    subject,
    body,
    kind: "ERROR",
  };
}

function inviteBody(ev: EventConfig, g: Guest): string {
  return [
    `Hi ${g.name},`,
    ``,
    `You're invited to "${ev.event_name}" on behalf of Basil & Brass.`,
    ``,
    `Please reply to this email and let us know:`,
    `  1. Are you able to attend?`,
    `  2. Are you bringing anyone, and if so how many?`,
    `  3. Any dietary requirements (veg, jain, vegan, gluten-free, allergies)?`,
    ``,
    `A reminder will go out in ${ev.reminder_gap_minutes} minutes if we don't hear back, and the RSVP window closes ${ev.rsvp_window_minutes} minutes after this email.`,
    ``,
    `Thanks,`,
    `Basil & Brass`,
  ].join("\n");
}

function reminderBody(ev: EventConfig, g: Guest, which: 1 | 2): string {
  return [
    `Hi ${g.name},`,
    ``,
    `Gentle reminder ${which} of 2 — we still need your RSVP for "${ev.event_name}".`,
    `Please reply with yes/no, number of plus-ones, and any dietary needs.`,
    ``,
    `Basil & Brass`,
  ].join("\n");
}

function clarifyBody(ev: EventConfig, g: Guest, raw: string): string {
  return [
    `Hi ${g.name},`,
    ``,
    `Thanks for your reply to "${ev.event_name}". We weren't able to tell for sure if you're attending.`,
    `You said: "${raw}"`,
    ``,
    `Could you confirm with a plain "yes, bringing N, dietary …" or "no"?`,
    `If we still can't tell after this reply, we'll have to list you as not attending.`,
    ``,
    `Basil & Brass`,
  ].join("\n");
}

function waitlistBody(ev: EventConfig, g: Guest): string {
  return [
    `Hi ${g.name},`,
    ``,
    `Thank you for confirming. Unfortunately "${ev.event_name}" is full, and you are on the WAITLIST.`,
    `We'll contact you if a seat opens up.`,
    ``,
    `Basil & Brass`,
  ].join("\n");
}

function escalationBody(ev: EventConfig, g: Guest): string {
  return [
    `This is an escalation for your attention.`,
    ``,
    `VIP guest ${g.guest_id} (${g.name}, ${g.email}) has not replied by the time the RSVP window closed for "${ev.event_name}".`,
    `They are NOT counted in the final headcount. The call on whether to hold a seat is yours.`,
    ``,
    `Basil & Brass`,
  ].join("\n");
}

function headcountBody(ev: EventConfig, outcomes: GuestOutcome[], totals: ProcessResult["totals"]): string {
  const lines = outcomes
    .map((o) => `${o.guest_id} | ${o.final_status} | ${o.plus_ones}`)
    .join("\n");

  const diet = Object.entries(totals.dietary)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `  ${k}: ${v}`)
    .join("\n");

  return [
    `Final headcount for "${ev.event_name}" (${ev.event_id})`,
    `Venue capacity: ${ev.venue_capacity}`,
    ``,
    lines,
    ``,
    `TOTAL HEADCOUNT (including plus-ones): ${totals.total_headcount}`,
    `  - Attending guests: ${totals.attending_guests}`,
    `  - Plus-ones: ${totals.plus_ones}`,
    `  - Declined: ${totals.declined}`,
    `  - Waitlisted: ${totals.waitlisted}`,
    `  - No reply: ${totals.no_reply}`,
    ``,
    `Dietary requirements:`,
    diet || `  (none specified)`,
    ``,
    `Basil & Brass RSVP Assistant`,
  ].join("\n");
}

type Attendee = {
  g: Guest;
  outcome: GuestOutcome;
  reply_order: number;
  seats_requested: number; // 1 + plus_ones
};

export async function runSimulation(
  guests: Guest[],
  event: EventConfig
): Promise<Omit<ProcessResult, "status" | "errors">> {
  const emails: EmailOut[] = [];
  const outcomes: GuestOutcome[] = [];
  let classifierMode: ClassifyMode = "rules";

  // 1) Send one invite to every guest.
  for (const g of guests) {
    emails.push({
      to: g.email,
      subject: subj(event, `Please RSVP for ${event.event_name}`),
      body: inviteBody(event, g),
      kind: "INVITE",
    });
  }

  // 2) Walk each guest through replies / reminders / clarification.
  // Since we're simulating the whole lifecycle in one request, time is virtual:
  // scriptReply tells us whether a guest replies at all, and what their reply is.
  const attendees: Attendee[] = [];
  let replyCounter = 0;

  for (const g of guests) {
    const scripted = scriptReply(event.event_id, g);
    let outcome: GuestOutcome = {
      guest_id: g.guest_id,
      name: g.name,
      email: g.email,
      vip: g.vip,
      final_status: "NO_REPLY",
      plus_ones: 0,
      dietary: [],
      raw_reply: null,
      reminders_sent: 0,
      clarifying_sent: false,
      escalated: false,
    };

    if (scripted.text === "") {
      // Guest never replies — 2 reminders, then NO_REPLY.
      emails.push({
        to: g.email,
        subject: subj(event, `Reminder 1 — please RSVP`),
        body: reminderBody(event, g, 1),
        kind: "REMINDER",
      });
      emails.push({
        to: g.email,
        subject: subj(event, `Reminder 2 — please RSVP`),
        body: reminderBody(event, g, 2),
        kind: "REMINDER",
      });
      outcome.reminders_sent = 2;
      outcomes.push(outcome);
      continue;
    }

    outcome.raw_reply = scripted.text;
    const first = await classify(scripted.text);
    classifierMode = first.mode;
    const initial = first.result;

    if (initial.class === "ATTENDING") {
      outcome.final_status = "ATTENDING";
      outcome.plus_ones = initial.plus_ones;
      outcome.dietary = initial.dietary;
      attendees.push({
        g,
        outcome,
        reply_order: ++replyCounter,
        seats_requested: 1 + initial.plus_ones,
      });
      outcomes.push(outcome);
      continue;
    }

    if (initial.class === "DECLINED" || initial.class === "OPT_OUT") {
      outcome.final_status = "DECLINED";
      outcomes.push(outcome);
      continue;
    }

    // UNCLEAR — one clarifying email, then re-classify.
    outcome.clarifying_sent = true;
    emails.push({
      to: g.email,
      subject: subj(event, `Quick clarification on your RSVP`),
      body: clarifyBody(event, g, scripted.text),
      kind: "CLARIFY",
    });

    const clarText = scripted.clarification_text || "";
    if (!clarText) {
      outcome.final_status = "NO_REPLY";
      outcomes.push(outcome);
      continue;
    }
    outcome.raw_reply = `${scripted.text}  ||  ${clarText}`;
    const second = await classify(clarText);
    classifierMode = second.mode;
    const after = second.result;
    if (after.class === "ATTENDING") {
      outcome.final_status = "ATTENDING";
      outcome.plus_ones = after.plus_ones;
      outcome.dietary = after.dietary;
      attendees.push({
        g,
        outcome,
        reply_order: ++replyCounter,
        seats_requested: 1 + after.plus_ones,
      });
      outcomes.push(outcome);
      continue;
    }
    if (after.class === "DECLINED" || after.class === "OPT_OUT") {
      outcome.final_status = "DECLINED";
      outcomes.push(outcome);
      continue;
    }
    // Still unclear → counted as not attending (brief's rule).
    outcome.final_status = "NO_REPLY";
    outcomes.push(outcome);
  }

  // 3) Apply capacity + VIP priority.
  attendees.sort((a, b) => {
    if (a.g.vip !== b.g.vip) return a.g.vip ? -1 : 1; // VIPs first
    return a.reply_order - b.reply_order; // then reply order
  });
  let seated = 0;
  for (const a of attendees) {
    if (seated + a.seats_requested <= event.venue_capacity) {
      seated += a.seats_requested;
      // already ATTENDING
    } else {
      a.outcome.final_status = "WAITLISTED";
      a.outcome.plus_ones = 0;
      a.outcome.dietary = [];
      emails.push({
        to: a.g.email,
        subject: subj(event, `You're on the WAITLIST for ${event.event_name}`),
        body: waitlistBody(event, a.g),
        kind: "WAITLIST",
      });
    }
  }

  // 4) VIP escalations for NO_REPLY VIPs (not opt-outs or declines).
  for (const o of outcomes) {
    if (o.vip && o.final_status === "NO_REPLY") {
      o.escalated = true;
      emails.push({
        to: event.host_email,
        subject: subj(event, `ESCALATION [${o.guest_id}]`),
        body: escalationBody(event, { ...o }),
        kind: "ESCALATION",
      });
    }
  }

  // 5) Totals.
  const totals = {
    total_headcount: 0,
    attending_guests: 0,
    plus_ones: 0,
    declined: 0,
    waitlisted: 0,
    no_reply: 0,
    dietary: {} as Record<string, number>,
  };
  for (const o of outcomes) {
    if (o.final_status === "ATTENDING") {
      totals.attending_guests += 1;
      totals.plus_ones += o.plus_ones;
      totals.total_headcount += 1 + o.plus_ones;
      for (const d of o.dietary) totals.dietary[d] = (totals.dietary[d] || 0) + 1;
    } else if (o.final_status === "DECLINED") {
      totals.declined += 1;
    } else if (o.final_status === "WAITLISTED") {
      totals.waitlisted += 1;
    } else if (o.final_status === "NO_REPLY") {
      totals.no_reply += 1;
    }
  }

  // 6) Final headcount email to host.
  emails.push({
    to: event.host_email,
    subject: subj(event, `Final headcount`),
    body: headcountBody(event, outcomes, totals),
    kind: "FINAL_HEADCOUNT",
  });

  return {
    event,
    emails,
    outcomes,
    totals,
    classifier_mode: classifierMode,
  };
}
