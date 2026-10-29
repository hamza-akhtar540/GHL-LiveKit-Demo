/**
 * Removes what `pnpm showtime` created: its GoHighLevel contacts (and with them
 * their conversations and deals) and its rows in our database. Leaves every
 * other record, including the sample data, alone.
 */
import { config } from "dotenv";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../../.env") });

import postgres from "postgres";
import { GhlClient } from "../src/ghl/client.js";
import { paths } from "../src/ghl/endpoints.js";

const sql = postgres(process.env.DATABASE_URL!);
const ghl = new GhlClient();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const rows = await sql<{ contact_id: string }[]>`select distinct contact_id from campaign_enrolments where simulated`;
let removed = 0;
for (const { contact_id: id } of rows) {
  try {
    await ghl.request(paths.getContact(id), { method: "DELETE" });
    removed++;
  } catch (err) {
    console.log(`  could not remove GHL contact ${id}: ${String(err).slice(0, 80)}`);
  }
  await sleep(250);
}
const ids = rows.map((r) => r.contact_id);
const steps = await sql`delete from campaign_steps where enrolment_id in (select id from campaign_enrolments where simulated)`;
const campaigns = await sql`delete from campaign_enrolments where simulated`;
// Leads and conversations the show created are named after its external ids.
const leads = await sql`delete from lead_events where id like '%:show-%' or id like '%:demo-run-%'`;
const convos = await sql`delete from conversations where id like 'lead-%show-%' or id like 'lead-%demo-run-%'`;
const identities = ids.length ? await sql`delete from lead_identities where contact_id in ${sql(ids)}` : { count: 0 };

console.log(`  GoHighLevel contacts removed  ${removed}`);
console.log(`  campaigns                     ${campaigns.count} (${steps.count} messages)`);
console.log(`  leads                         ${leads.count}`);
console.log(`  conversations                 ${convos.count}`);
console.log(`  identities                    ${identities.count}`);
await sql.end();
process.exit(0);
