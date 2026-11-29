import Anthropic from "@anthropic-ai/sdk";
import type { ClassifiedReply } from "./types";

// Normalize a dietary token so counts aggregate sensibly.
const normalizeDiet = (s: string): string => {
  const t = s.trim().toLowerCase();
  if (!t) return "";
  if (/\bjain\b/.test(t)) return "jain";
  if (/\bvegan\b/.test(t)) return "vegan";
  if (/\b(veg|vegetarian)\b/.test(t)) return "veg";
  if (/\bgluten[- ]?free|\bgf\b/.test(t)) return "gluten-free";
  if (/\bhalal\b/.test(t)) return "halal";
  if (/\bkosher\b/.test(t)) return "kosher";
  if (/\bnut[-\s]?allerg|no nuts?\b/.test(t)) return "no-nuts";
  if (/\bdairy[-\s]?free|\blactose\b/.test(t)) return "dairy-free";
  if (/\bnon[-\s]?veg\b/.test(t)) return "non-veg";
  return t.replace(/[^a-z0-9\- ]+/g, "").trim();
};

const dedupe = (arr: string[]): string[] => {
  const s = new Set<string>();
  for (const x of arr) {
    const n = normalizeDiet(x);
    if (n) s.add(n);
  }
  return Array.from(s);
};

// ----------------- Rule-based classifier (fallback) -----------------

export function classifyWithRules(text: string): ClassifiedReply {
  const empty: ClassifiedReply = {
    class: "UNCLEAR",
    plus_ones: 0,
    dietary: [],
  };
  const t = (text || "").toLowerCase().trim();
  if (!t) return empty;

  // Opt-out
  if (
    /\bunsubscribe\b|\bremove me\b|\bstop email(ing)?\b|\bleave me alone\b|\bdon'?t contact me\b/.test(
      t
    )
  ) {
    return { class: "OPT_OUT", plus_ones: 0, dietary: [] };
  }

  // Declined
  if (
    /\b(no|not coming|cannot|can'?t|won'?t|unable|pass|skip|decline|regret|another time|travel(l)?ing)\b/.test(
      t
    ) &&
    !/\byes\b|\bconfirm/.test(t)
  ) {
    return { class: "DECLINED", plus_ones: 0, dietary: [] };
  }

  // Maybe / unclear
  if (/\bmaybe\b|\bperhaps\b|\btrying to\b|\bdepend(s|ing)?\b|\bnot sure\b|\bcheck\b.*\bget back\b|\bsee\b/.test(
      t
    ) && !/\byes\b|\bconfirm\b|\bcoming\b|\bin\b/.test(t)) {
    return { class: "UNCLEAR", plus_ones: 0, dietary: [] };
  }

  // Attending — count plus-ones + dietary
  if (
    /\byes\b|\bconfirm(ing|ed)?\b|\bcoming\b|\bwill (be )?(there|attend)\b|\bcount me in\b|\bi'?m in\b|\bin\b/.test(
      t
    )
  ) {
    let plus_ones = 0;
    // Explicit numeric plus-ones: "+1", "+2", "plus 1"
    const plusNum = t.match(/\+\s*(\d+)|\bplus\s+(\d+)\b/);
    if (plusNum) {
      plus_ones = parseInt(plusNum[1] || plusNum[2] || "0", 10);
    }
    // "bringing my wife/husband/partner/kids/colleague/friend"
    const singlePartners =
      /\b(bringing|with) (my |a )?(wife|husband|partner|spouse|friend|colleague|son|daughter|guest)\b/g;
    const singleMatches = t.match(singlePartners);
    if (singleMatches) plus_ones = Math.max(plus_ones, singleMatches.length);
    // "bringing kids" / "two kids"
    const kidsNum = t.match(/\b(\d+|two|three|four)\s+(kids|children|guests)\b/);
    if (kidsNum) {
      const map: Record<string, number> = { two: 2, three: 3, four: 4 };
      const n = parseInt(kidsNum[1], 10);
      plus_ones = Math.max(
        plus_ones,
        Number.isFinite(n) ? n : map[kidsNum[1]] || 0
      );
    }
    const dietary: string[] = [];
    // "both veg" / "veg please" / "no onion/garlic" / "gluten-free" / "jain"
    const tokens = [
      "veg",
      "vegetarian",
      "vegan",
      "jain",
      "gluten-free",
      "gluten free",
      "gf",
      "halal",
      "kosher",
      "nut allerg",
      "no nuts",
      "dairy free",
      "dairy-free",
      "lactose",
      "non-veg",
    ];
    for (const k of tokens) if (t.includes(k)) dietary.push(k);
    if (/no onion|no garlic/.test(t)) dietary.push("jain");

    return {
      class: "ATTENDING",
      plus_ones,
      dietary: dedupe(dietary),
    };
  }

  return empty;
}

// ----------------- Claude classifier (preferred) -----------------

const SYSTEM_PROMPT = `You classify RSVP replies to an event invitation.

Given a guest's free-text reply, output ONLY a JSON object with this exact shape (no prose, no code fences):
{"class": "ATTENDING" | "DECLINED" | "UNCLEAR" | "OPT_OUT", "plus_ones": <non-negative integer>, "dietary": [<string>, ...]}

Rules:
- "ATTENDING" means they confirm they are coming.
- "DECLINED" means they have clearly said no.
- "UNCLEAR" means the reply is ambiguous ("maybe", "depends", "will see").
- "OPT_OUT" means they asked to be removed from the list ("stop emailing me", "unsubscribe").
- plus_ones counts ONLY the people they are bringing in addition to themselves. "Bringing my wife" => 1. "+2" => 2. No mention => 0.
- dietary is a lowercase list of tags like "veg", "vegan", "jain", "gluten-free", "halal", "no-nuts". Empty if none mentioned.
- Return strictly valid JSON. No extra keys. No commentary.`;

export async function classifyWithClaude(
  text: string,
  apiKey: string,
  model: string
): Promise<ClassifiedReply> {
  const client = new Anthropic({ apiKey });
  const resp = await client.messages.create({
    model,
    max_tokens: 200,
    temperature: 0,
    system: SYSTEM_PROMPT,
    messages: [
      {
        role: "user",
        content: `Reply:\n"""${text}"""\n\nReturn the JSON now.`,
      },
    ],
  });
  const chunk = resp.content.find((c) => c.type === "text");
  const raw = chunk && "text" in chunk ? chunk.text : "";
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) throw new Error(`Classifier returned no JSON: ${raw.slice(0, 200)}`);
  const obj = JSON.parse(match[0]);
  const cls = obj.class as ClassifiedReply["class"];
  if (!["ATTENDING", "DECLINED", "UNCLEAR", "OPT_OUT"].includes(cls)) {
    throw new Error(`Classifier returned invalid class: ${cls}`);
  }
  const plus_ones = Math.max(0, Number.isFinite(+obj.plus_ones) ? +obj.plus_ones : 0);
  const dietary = Array.isArray(obj.dietary)
    ? dedupe(obj.dietary.map((d: unknown) => String(d)))
    : [];
  return { class: cls, plus_ones, dietary };
}

export type ClassifyMode = "claude" | "rules";

export async function classify(
  text: string
): Promise<{ result: ClassifiedReply; mode: ClassifyMode }> {
  const key = process.env.ANTHROPIC_API_KEY;
  const model = process.env.ANTHROPIC_MODEL || "claude-haiku-5-5";
  if (key) {
    try {
      const result = await classifyWithClaude(text, key, model);
      return { result, mode: "claude" };
    } catch {
      // Fall through to rules so the app keeps working if the API is down.
    }
  }
  return { result: classifyWithRules(text), mode: "rules" };
}
