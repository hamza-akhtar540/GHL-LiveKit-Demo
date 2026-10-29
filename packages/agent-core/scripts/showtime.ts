/**
 * Plays a busy day for a screen recording: leads message in on every channel,
 * the system answers each one in context, and deals move through the pipeline.
 * Run it, then talk through the admin console and GoHighLevel while it plays.
 *
 *   pnpm showtime                                   all channels, all scenarios
 *   pnpm showtime -- --channels ig,whatsapp         only those channels
 *   pnpm showtime -- --outcomes books,lost          only those endings
 *   pnpm showtime -- --gap 50                       seconds between new leads (default 35)
 *   pnpm showtime -- --no-silent                    leave out the lead who never answers
 *   pnpm showtime:clear                             remove everything it created afterwards
 *
 * Needs the web server running. Messages are written into GoHighLevel's
 * conversations and opportunities; nothing is delivered to anyone.
 */
import { config } from "dotenv";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../../.env") });

const BASE = process.env.SHOWCASE_BASE ?? "http://localhost:3000";
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const val = (n: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined);

const CHANNEL: Record<string, string> = { email: "Email", ig: "IG", instagram: "IG", fb: "FB", facebook: "FB", whatsapp: "WhatsApp", wa: "WhatsApp", sms: "SMS" };
const NAME: Record<string, string> = { Email: "Email", IG: "Instagram", FB: "Facebook", WhatsApp: "WhatsApp", SMS: "SMS" };
const ENDING: Record<string, string> = {
  books: "asks about photos and cancellation, then books",
  asks: "asks about photos, breakfast and parking, then says they'll think about it",
  lost: "gets the rate, finds it too high and goes elsewhere",
};

const channels = val("channels")?.split(",").map((c) => CHANNEL[c.trim().toLowerCase()]).filter(Boolean);
const outcomes = val("outcomes")?.split(",").map((o) => o.trim().toLowerCase()).filter((o) => o in ENDING);
const gapSeconds = val("gap") ? Number(val("gap")) : undefined;

async function main() {
  const login = await fetch(`${BASE}/admin/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }),
  });
  if (!login.ok) throw new Error(`Admin sign-in failed (${login.status}). Is the web server running at ${BASE}?`);
  const cookie = (login.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");

  const res = await fetch(`${BASE}/admin/api/demo/show`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, cookie },
    body: JSON.stringify({ channels, outcomes, gapSeconds, includeSilent: !flag("no-silent") }),
  });
  const body = (await res.json()) as {
    ok?: boolean;
    error?: string;
    plan?: { title: string; channel: string; outcome: string; name: string; startsAt: number; firstMessage: string }[];
  };
  if (!res.ok || !body.plan) throw new Error(body.error ?? `Could not start (${res.status})`);

  const mm = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  console.log(`\nStarted. ${body.plan.length} leads; the last one starts at ${mm(body.plan.at(-1)?.startsAt ?? 0)} and takes about two minutes to play out.\n`);
  console.log("Cue sheet — who writes in, and when:\n");
  for (const p of body.plan) {
    const ending = p.name && p.outcome in ENDING ? ENDING[p.outcome] : "never answers; three follow-ups, then the deal is closed as lost";
    console.log(`  ${mm(p.startsAt)}  ${NAME[p.channel]!.padEnd(10)} ${p.name.padEnd(18)} "${p.firstMessage.slice(0, 58)}${p.firstMessage.length > 58 ? "…" : ""}"`);
    console.log(`         ${"".padEnd(10)} → ${ending}`);
  }
  console.log("\nWatch: admin → Leads / Campaigns / Needs a human / Opportunities, and GoHighLevel → Conversations / Opportunities.\n");
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
