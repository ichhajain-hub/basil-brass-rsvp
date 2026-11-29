import type { Guest } from "./types";

// Deterministic per-guest reply generator for tests and demos.
// Uses a stable hash over (event_id, guest_id) so each guest always gives the
// same reply on the same event. Covers every branch the classifier must handle.

const REPLY_TEMPLATES: Array<{ kind: string; text: (g: Guest) => string }> = [
  {
    kind: "yes_plain",
    text: (g) => `Yes, I'll be there. Thanks! — ${g.name}`,
  },
  {
    kind: "yes_plus_wife",
    text: () => "Will come, bringing my wife. Both veg please.",
  },
  {
    kind: "yes_plus_colleague",
    text: () => "Confirming attendance — also bringing a colleague, no dietary restrictions.",
  },
  {
    kind: "yes_jain",
    text: () => "I'm in. Please note I'm Jain, no onion/garlic.",
  },
  {
    kind: "yes_gluten",
    text: () => "Yes count me in. Gluten-free if possible.",
  },
  {
    kind: "no_polite",
    text: () => "Sorry, can't make it this time.",
  },
  {
    kind: "no_travel",
    text: () => "I'll be travelling, so I have to pass. Thanks for the invite.",
  },
  {
    kind: "maybe",
    text: () => "Maybe, let me check my calendar and get back to you.",
  },
  {
    kind: "unclear",
    text: () => "Depends on a few things. I'll see.",
  },
  {
    kind: "opt_out",
    text: () => "Please stop emailing me. Unsubscribe.",
  },
  {
    kind: "silence",
    text: () => "", // no reply
  },
];

// FNV-1a-ish hash — small, dependency-free, deterministic.
function hash(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h * 16777619) >>> 0;
  }
  return h >>> 0;
}

export type ScriptedReply = {
  text: string; // "" = guest never replied
  clarification_text?: string; // only used if initial was unclear
};

export function scriptReply(eventId: string, g: Guest): ScriptedReply {
  const h = hash(`${eventId}|${g.guest_id}|${g.name}`);
  const idx = h % REPLY_TEMPLATES.length;
  const tmpl = REPLY_TEMPLATES[idx];
  const text = tmpl.text(g);

  // If the initial reply is "maybe"/unclear, decide clarification too.
  let clarification_text: string | undefined;
  if (tmpl.kind === "maybe" || tmpl.kind === "unclear") {
    const h2 = hash(`clar|${eventId}|${g.guest_id}`);
    // 50% confirm yes, 50% remain unclear
    clarification_text = h2 % 2 === 0 ? "OK yes, confirming." : "Still not sure, sorry.";
  }
  return { text, clarification_text };
}
