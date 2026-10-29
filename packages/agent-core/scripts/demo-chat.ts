/**
 * Plays one demo lead from the terminal — the same scenarios as the admin's
 * Campaigns page, with Gemini playing the guest.
 *
 *   pnpm --filter @ghl-lk/agent-core demo:chat -- --channel IG --outcome books
 *   pnpm --filter @ghl-lk/agent-core demo:chat -- --list
 *
 * Channels: Email IG FB WhatsApp SMS     Outcomes: books asks lost
 */
import { config } from "dotenv";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../../.env") });

import { CampaignEngine } from "../src/campaigns/engine.js";
import { SCENARIOS, startScenario } from "../src/campaigns/demo.js";
import { PgCampaignStore } from "../src/campaigns/store.js";
import { PgConversationStore } from "../src/conversation/pg-store.js";
import { CrmSync } from "../src/crm/sync.js";
import { getIndustry } from "../src/industries/index.js";
import { LeadIngestor } from "../src/leads/ingest.js";
import { PgLeadStore } from "../src/leads/store.js";

const args = process.argv.slice(2);
const arg = (n: string) => args[args.indexOf(`--${n}`) + 1];

if (args.includes("--list")) {
  for (const s of SCENARIOS) console.log(`${s.id.padEnd(18)} ${s.title}`);
  process.exit(0);
}

const id = arg("channel") && arg("outcome") ? `${arg("channel")!.toLowerCase()}-${arg("outcome")}` : (arg("id") ?? "");
if (!SCENARIOS.some((s) => s.id === id)) {
  console.error(`Unknown scenario "${id}". Use --list to see them.`);
  process.exit(1);
}

const cfg = getIndustry(process.env.INDUSTRY ?? "hotel");
const log = (m: string, d?: Record<string, unknown>) => console.log(`  ${m}`, d ? JSON.stringify(d) : "");
const store = new PgCampaignStore();
const conversations = new PgConversationStore();
const crm = new CrmSync();
const engine = new CampaignEngine({ store, crm, cfg, conversations, onLog: log });
const ingestor = new LeadIngestor({ store: new PgLeadStore(), crm, conversations, campaigns: engine, cfg, onLog: log });

const { scenario, name } = startScenario(id, { ingestor, engine, store, crm, onLog: log });
console.log(`\n${scenario.title} — ${name}\nWatch it in GHL (Conversations + Opportunities) and the admin Campaigns page.\n`);
// The story plays in the background; keep the process alive until it has finished.
setTimeout(() => process.exit(0), 60_000);
