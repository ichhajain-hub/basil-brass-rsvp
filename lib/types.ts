export type Guest = {
  guest_id: string;
  name: string;
  email: string;
  vip: boolean;
};

export type EventConfig = {
  event_id: string;
  event_name: string;
  venue_capacity: number;
  host_email: string;
  reminder_gap_minutes: number;
  rsvp_window_minutes: number;
};

export type ReplyClass =
  | "ATTENDING"
  | "DECLINED"
  | "UNCLEAR"
  | "OPT_OUT";

export type ClassifiedReply = {
  class: ReplyClass;
  plus_ones: number;
  dietary: string[];
  reasoning?: string;
};

export type GuestStatus =
  | "ATTENDING"
  | "DECLINED"
  | "WAITLISTED"
  | "NO_REPLY";

export type GuestOutcome = {
  guest_id: string;
  name: string;
  email: string;
  vip: boolean;
  final_status: GuestStatus;
  plus_ones: number;
  dietary: string[];
  raw_reply: string | null;
  reminders_sent: number;
  clarifying_sent: boolean;
  escalated: boolean;
};

export type EmailOut = {
  to: string;
  subject: string;
  body: string;
  kind:
    | "INVITE"
    | "REMINDER"
    | "CLARIFY"
    | "WAITLIST"
    | "FINAL_HEADCOUNT"
    | "ESCALATION"
    | "ERROR";
};

export type ValidationError = {
  field: string;
  message: string;
};

export type ProcessResult = {
  status: "ok" | "error";
  event?: EventConfig;
  errors: ValidationError[];
  emails: EmailOut[];
  outcomes: GuestOutcome[];
  totals: {
    total_headcount: number;
    attending_guests: number;
    plus_ones: number;
    declined: number;
    waitlisted: number;
    no_reply: number;
    dietary: Record<string, number>;
  };
  classifier_mode: "claude" | "rules";
};
