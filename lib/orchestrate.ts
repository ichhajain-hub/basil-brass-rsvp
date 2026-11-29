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
  // Script all replies up front (sync, deterministic), then classify them in
  // PARALLEL — serverless functions have a short budget and 15–120 guests
  // × sequential LLM round-trips would blow the window.
  const attendees: Attendee[] = [];
  const scripts = guests.map((g) => ({ g, scripted: scriptReply(event.event_id, g) }));

  const initialOutcomes: GuestOutcome[] = scripts.map(({ g }) => ({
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
  }));

  // Silent guests get 2 reminders and we're done with them.
  scripts.forEach(({ g, scripted }, i) => {
    if (scripted.text === "") {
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
      initialOutcomes[i].reminders_sent = 2;
    } else {
      initialOutcomes[i].raw_reply = scripted.text;
    }
  });

  // Parallel-classify every non-silent initial reply.
  const toClassifyFirst = scripts
    .map((s, i) => ({ i, text: s.scripted.text }))
    .filter((x) => x.text !== "");
  const firstResults = await Promise.all(
    toClassifyFirst.map((x) => classify(x.text))
  );
  firstResults.forEach((r) => {
    classifierMode = r.mode;
  });
  const firstByIndex = new Map<number, (typeof firstResults)[number]>();
  toClassifyFirst.forEach((x, k) => firstByIndex.set(x.i, firstResults[k]));

  // Queue clarifying emails for UNCLEAR cases (synchronous, no LLM).
  const needsClarification: number[] = [];
  scripts.forEach(({ g, scripted }, i) => {
    const r = firstByIndex.get(i);
    if (!r) return;
    if (r.result.class === "UNCLEAR") {
      initialOutcomes[i].clarifying_sent = true;
      emails.push({
        to: g.email,
        subject: subj(event, `Quick clarification on your RSVP`),
        body: clarifyBody(event, g, scripted.text),
        kind: "CLARIFY",
      });
      if (scripted.clarification_text) needsClarification.push(i);
    }
  });

  // Parallel-classify clarifications.
  const clarResults = await Promise.all(
    needsClarification.map((i) =>
      classify(scripts[i].scripted.clarification_text || "")
    )
  );
  clarResults.forEach((r) => {
    classifierMode = r.mode;
  });
  const clarByIndex = new Map<number, (typeof clarResults)[number]>();
  needsClarification.forEach((i, k) => clarByIndex.set(i, clarResults[k]));

  // Reduce to final status per guest + collect attendees in reply order.
  let replyCounter = 0;
  scripts.forEach(({ g, scripted }, i) => {
    const outcome = initialOutcomes[i];
    if (scripted.text === "") {
      // already handled (NO_REPLY + reminders)
      return;
    }
    const first = firstByIndex.get(i)!.result;

    const resolve = (r: typeof first) => {
      if (r.class === "ATTENDING") {
        outcome.final_status = "ATTENDING";
        outcome.plus_ones = r.plus_ones;
        outcome.dietary = r.dietary;
        attendees.push({
          g,
          outcome,
          reply_order: ++replyCounter,
          seats_requested: 1 + r.plus_ones,
        });
      } else if (r.class === "DECLINED" || r.class === "OPT_OUT") {
        outcome.final_status = "DECLINED";
      } else {
        outcome.final_status = "NO_REPLY";
      }
    };

    if (first.class === "UNCLEAR") {
      const clar = clarByIndex.get(i);
      if (clar) {
        outcome.raw_reply = `${scripted.text}  ||  ${scripted.clarification_text}`;
        resolve(clar.result);
      } else {
        outcome.final_status = "NO_REPLY";
      }
    } else {
      resolve(first);
    }
  });

  outcomes.push(...initialOutcomes);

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
