import { GoogleGenerativeAI, SchemaType } from "@google/generative-ai";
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
  if (
    /\bmaybe\b|\bperhaps\b|\btrying to\b|\bdepend(s|ing)?\b|\bnot sure\b|\bcheck\b.*\bget back\b|\bsee\b/.test(
      t
    ) &&
    !/\byes\b|\bconfirm\b|\bcoming\b|\bin\b/.test(t)
  ) {
    return { class: "UNCLEAR", plus_ones: 0, dietary: [] };
  }

  // Attending — count plus-ones + dietary
  if (
    /\byes\b|\bconfirm(ing|ed)?\b|\bcoming\b|\bwill (be )?(there|attend)\b|\bcount me in\b|\bi'?m in\b|\bin\b/.test(
      t
    )
  ) {
    let plus_ones = 0;
    const plusNum = t.match(/\+\s*(\d+)|\bplus\s+(\d+)\b/);
    if (plusNum) {
      plus_ones = parseInt(plusNum[1] || plusNum[2] || "0", 10);
    }
    const singlePartners =
      /\b(bringing|with) (my |a )?(wife|husband|partner|spouse|friend|colleague|son|daughter|guest)\b/g;
    const singleMatches = t.match(singlePartners);
    if (singleMatches) plus_ones = Math.max(plus_ones, singleMatches.length);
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

// ----------------- Gemini classifier (preferred) -----------------

const SYSTEM_INSTRUCTION = `You classify RSVP replies to an event invitation.

Given a guest's free-text reply, output ONLY a JSON object matching the response schema.

Rules:
- "ATTENDING" means they confirm they are coming.
- "DECLINED" means they have clearly said no.
- "UNCLEAR" means the reply is ambiguous ("maybe", "depends", "will see").
- "OPT_OUT" means they asked to be removed from the list ("stop emailing me", "unsubscribe").
- plus_ones counts ONLY the people they are bringing in addition to themselves.
  "Bringing my wife" => 1. "+2" => 2. No mention => 0.
- dietary is a lowercase list of tags like "veg", "vegan", "jain", "gluten-free",
  "halal", "no-nuts". Empty list if none mentioned.`;

const RESPONSE_SCHEMA = {
  type: SchemaType.OBJECT,
  properties: {
    class: {
      type: SchemaType.STRING,
      enum: ["ATTENDING", "DECLINED", "UNCLEAR", "OPT_OUT"],
    },
    plus_ones: { type: SchemaType.INTEGER },
    dietary: {
      type: SchemaType.ARRAY,
      items: { type: SchemaType.STRING },
    },
  },
  required: ["class", "plus_ones", "dietary"],
} as const;

export async function classifyWithGemini(
  text: string,
  apiKey: string,
  modelName: string
): Promise<ClassifiedReply> {
  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({
    model: modelName,
    systemInstruction: SYSTEM_INSTRUCTION,
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 200,
      responseMimeType: "application/json",
      // responseSchema is supported by Gemini 1.5+ and 2.x Flash/Pro.
      responseSchema: RESPONSE_SCHEMA as any,
    },
  });
  const result = await model.generateContent(
    `Reply:\n"""${text}"""\n\nReturn the JSON now.`
  );
  const raw = result.response.text();
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) throw new Error(`Classifier returned no JSON: ${raw.slice(0, 200)}`);
  const obj = JSON.parse(match[0]);
  const cls = obj.class as ClassifiedReply["class"];
  if (!["ATTENDING", "DECLINED", "UNCLEAR", "OPT_OUT"].includes(cls)) {
    throw new Error(`Classifier returned invalid class: ${cls}`);
  }
  const plus_ones = Math.max(
    0,
    Number.isFinite(+obj.plus_ones) ? +obj.plus_ones : 0
  );
  const dietary = Array.isArray(obj.dietary)
    ? dedupe(obj.dietary.map((d: unknown) => String(d)))
    : [];
  return { class: cls, plus_ones, dietary };
}

export type ClassifyMode = "gemini" | "rules";

const GEMINI_PER_CALL_TIMEOUT_MS = 10_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`classify timeout ${ms}ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

export async function classify(
  text: string
): Promise<{ result: ClassifiedReply; mode: ClassifyMode }> {
  const key = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_MODEL || "gemini-3.8-flash";
  if (key) {
    try {
      const result = await withTimeout(
        classifyWithGemini(text, key, model),
        GEMINI_PER_CALL_TIMEOUT_MS
      );
      return { result, mode: "gemini" };
    } catch (e) {
      // Fall through to rules so one slow Gemini call does not blow the 60s
      // serverless budget for the whole batch.
      console.error(
        "[classify] Gemini call failed, falling back to rules:",
        e instanceof Error ? e.message : String(e)
      );
    }
  }
  return { result: classifyWithRules(text), mode: "rules" };
}
