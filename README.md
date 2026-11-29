# Basil & Brass — RSVP Assistant

**Mesa Term 2 Mid-term Build (AI & Its Applications) — Cohort 4**

A web app that ingests one event's guest roster (Excel), runs the full RSVP
lifecycle (invite → remind → clarify → close window → apply capacity + VIP
priority), uses Gemini Flash to interpret free-text replies, and hands the
host a Final headcount email. The system never contacts the caterer.

## Live app

- **App:** <https://basil-brass-rsvp-blush.vercel.app>
- **Repo:** <https://github.com/ichhajain-hub/basil-brass-rsvp>

POST the Excel directly from the terminal:

```bash
curl -F "file=@BasilBrass_Input_Template.xlsx" https://basil-brass-rsvp-blush.vercel.app/api/process
```

## The input format

Upload the provided `BasilBrass_Input_Template.xlsx` or any file with the same
two sheets.

- **Guests** — columns: `guest_id`, `name`, `email`, `vip` (Yes/No)
- **Event** — one row with columns: `event_id`, `event_name`, `venue_capacity`,
  `host_email`, `reminder_gap_minutes`, `rsvp_window_minutes`

## What the app produces

For a valid file, the app returns JSON with every email the system would
send — invites, reminders, clarifications, waitlist notices, escalations and
the **Final headcount** to the host — plus per-guest outcomes and totals.

Open `/` for the UI, or POST the Excel directly:

```bash
curl -F "file=@BasilBrass_Input_Template.xlsx" https://basil-brass-rsvp-blush.vercel.app/api/process
```

The response shape is documented in `lib/types.ts`.

## How constraints are enforced

| Constraint in the brief | Where it lives |
| --- | --- |
| Email starts with `[EVENT_ID]` | `lib/orchestrate.ts :: subj()` |
| At most 2 reminders per guest | `lib/orchestrate.ts :: runSimulation` (silent branch) |
| Declined / opt-out never emailed again | `lib/orchestrate.ts` (no re-queue after DECLINED or OPT_OUT) |
| "Maybe" → 1 clarification → if still unclear, NOT ATTENDING | `lib/orchestrate.ts` (UNCLEAR branch) |
| Capacity applies to guests **and** plus-ones | `lib/orchestrate.ts :: seats_requested = 1 + plus_ones` |
| VIPs seated first, then reply order; rest waitlisted | `lib/orchestrate.ts` (sort by `vip` then `reply_order`) |
| VIP no-reply → not in headcount + ESCALATION to host | `lib/orchestrate.ts` (escalation loop) |
| System never contacts caterer | No code path sends to anyone other than guests + host |

## Edge cases handled

- Missing `Guests` or `Event` sheet → error email body returned; no guest
  emails produced
- Empty guest list
- Duplicate `guest_id`
- Missing / malformed guest email
- Missing `host_email` (surfaces to upload screen since nowhere to email)
- Non-positive `venue_capacity`, `reminder_gap_minutes`, `rsvp_window_minutes`
- Non-Excel upload
- Multipart or raw `application/octet-stream` body

## The AI piece

Replies are classified by **Gemini Flash** (default: `gemini-2.0-flash`),
chosen per the Session 1 model-choice framework: low consequence of being
wrong (each reply is one of four classes, the orchestrator still enforces
every rule), high volume (one call per guest per event), and sub-second
latency. Classification uses Gemini's structured-output mode with a
response schema, so the output is guaranteed to parse.

If `GEMINI_API_KEY` is not set, the classifier falls back to a
deterministic rule-based parser — the app still runs end-to-end without any
credentials.

Get a key at <https://aistudio.google.com/apikey> and set:

```
GEMINI_API_KEY=...
GEMINI_MODEL=gemini-2.0-flash   # optional override, e.g. gemini-2.5-flash
```

## Run locally

```bash
npm install
cp .env.example .env.local   # paste your GEMINI_API_KEY (optional)
npm run dev
```

Open <http://localhost:3000>.

## Deploy to Vercel

```bash
npm install -g vercel
vercel login
vercel --prod
```

Then in the Vercel dashboard, Project → Settings → Environment Variables,
add `GEMINI_API_KEY` (and optionally `GEMINI_MODEL`). Redeploy.

## Push to GitHub

```bash
git init
git add .
git commit -m "Basil & Brass RSVP Assistant — Mesa T2 mid-term build"
git branch -M main
git remote add origin https://github.com/<your-username>/basil-brass-rsvp.git
git push -u origin main
```

## Repo layout

```
app/
  api/process/route.ts     POST handler — the grader's entry point
  layout.tsx, page.tsx     Upload UI + results view
  globals.css
lib/
  types.ts                 Shared types
  parseExcel.ts            Excel reader + schema validation
  simulateReplies.ts       Deterministic scripted replies (per guest_id)
  classify.ts              Gemini classifier + rule-based fallback
  orchestrate.ts           State machine: invites → reminders → clarify →
                           capacity + VIP priority → Final headcount
README.md
```
