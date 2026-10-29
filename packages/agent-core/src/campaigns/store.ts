import { and, asc, desc, eq, inArray, lte } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { campaignEnrolments, campaignSteps } from "./schema.js";

export type CampaignChannel = "Email" | "SMS" | "WhatsApp" | "IG" | "FB";
export type EnrolmentStatus = "active" | "replied" | "booked" | "exhausted" | "stopped";

export interface Enrolment {
  id: string;
  leadId: string;
  contactId: string;
  opportunityId: string | null;
  conversationId: string | null;
  name: string | null;
  channel: CampaignChannel;
  status: EnrolmentStatus;
  step: number;
  nextAt: string | null;
  simulated: boolean;
  fast: boolean;
  lastReply: string | null;
  startedAt: string;
  repliedAt: string | null;
  updatedAt: string;
}

export interface StepRow {
  id: string;
  enrolmentId: string;
  step: number;
  channel: CampaignChannel;
  subject: string | null;
  body: string;
  status: "sent" | "recorded" | "held" | "failed";
  reason: string | null;
  ghlMessageId: string | null;
  createdAt: string;
}

export interface CampaignStore {
  /** False when this contact already has a running campaign. */
  create(e: Enrolment): Promise<boolean>;
  get(id: string): Promise<Enrolment | null>;
  update(id: string, patch: Partial<Enrolment>): Promise<void>;
  due(nowMs: number, limit: number): Promise<Enrolment[]>;
  active(): Promise<Enrolment[]>;
  activeForContact(contactId: string): Promise<Enrolment | null>;
  recent(limit: number): Promise<Enrolment[]>;
  /** False when the step already exists, which is what makes a retry safe. */
  addStep(s: StepRow): Promise<boolean>;
  steps(enrolmentId: string): Promise<StepRow[]>;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const toEnrolment = (r: typeof campaignEnrolments.$inferSelect): Enrolment => ({
  ...r,
  channel: r.channel as CampaignChannel,
  status: r.status as EnrolmentStatus,
  nextAt: iso(r.nextAt),
  startedAt: r.startedAt.toISOString(),
  repliedAt: iso(r.repliedAt),
  updatedAt: r.updatedAt.toISOString(),
});
const toStep = (r: typeof campaignSteps.$inferSelect): StepRow => ({
  ...r,
  channel: r.channel as CampaignChannel,
  status: r.status as StepRow["status"],
  createdAt: r.createdAt.toISOString(),
});

function toDbPatch(patch: Partial<Enrolment>) {
  const { nextAt, startedAt, repliedAt, updatedAt, ...rest } = patch;
  return {
    ...rest,
    ...(nextAt !== undefined ? { nextAt: nextAt ? new Date(nextAt) : null } : {}),
    ...(startedAt !== undefined ? { startedAt: new Date(startedAt) } : {}),
    ...(repliedAt !== undefined ? { repliedAt: repliedAt ? new Date(repliedAt) : null } : {}),
    updatedAt: new Date(updatedAt ?? Date.now()),
  };
}

export class PgCampaignStore implements CampaignStore {
  private readonly db: PostgresJsDatabase;

  constructor(urlOrDb: string | PostgresJsDatabase | undefined = process.env.DATABASE_URL) {
    if (typeof urlOrDb === "string") this.db = drizzle(postgres(urlOrDb));
    else if (urlOrDb) this.db = urlOrDb;
    else throw new Error("DATABASE_URL not set — needed for PgCampaignStore");
  }

  async create(e: Enrolment): Promise<boolean> {
    if (await this.activeForContact(e.contactId)) return false;
    const { nextAt, startedAt, repliedAt, updatedAt, ...rest } = e;
    const res = await this.db
      .insert(campaignEnrolments)
      .values({
        ...rest,
        nextAt: nextAt ? new Date(nextAt) : null,
        startedAt: new Date(startedAt),
        repliedAt: repliedAt ? new Date(repliedAt) : null,
        updatedAt: new Date(updatedAt),
      })
      .onConflictDoNothing()
      .returning({ id: campaignEnrolments.id });
    return res.length > 0;
  }

  async get(id: string) {
    const [r] = await this.db.select().from(campaignEnrolments).where(eq(campaignEnrolments.id, id));
    return r ? toEnrolment(r) : null;
  }

  async update(id: string, patch: Partial<Enrolment>) {
    await this.db.update(campaignEnrolments).set(toDbPatch(patch)).where(eq(campaignEnrolments.id, id));
  }

  async due(nowMs: number, limit: number) {
    const rows = await this.db
      .select()
      .from(campaignEnrolments)
      .where(and(eq(campaignEnrolments.status, "active"), lte(campaignEnrolments.nextAt, new Date(nowMs))))
      .orderBy(asc(campaignEnrolments.nextAt))
      .limit(limit);
    return rows.map(toEnrolment);
  }

  async active() {
    const rows = await this.db.select().from(campaignEnrolments).where(eq(campaignEnrolments.status, "active"));
    return rows.map(toEnrolment);
  }

  async activeForContact(contactId: string) {
    const [r] = await this.db
      .select()
      .from(campaignEnrolments)
      .where(and(eq(campaignEnrolments.contactId, contactId), eq(campaignEnrolments.status, "active")));
    return r ? toEnrolment(r) : null;
  }

  async recent(limit: number) {
    const rows = await this.db.select().from(campaignEnrolments).orderBy(desc(campaignEnrolments.startedAt)).limit(limit);
    return rows.map(toEnrolment);
  }

  async addStep(s: StepRow) {
    const res = await this.db
      .insert(campaignSteps)
      .values({ ...s, createdAt: new Date(s.createdAt) })
      .onConflictDoNothing()
      .returning({ id: campaignSteps.id });
    return res.length > 0;
  }

  async steps(enrolmentId: string) {
    const rows = await this.db
      .select()
      .from(campaignSteps)
      .where(eq(campaignSteps.enrolmentId, enrolmentId))
      .orderBy(asc(campaignSteps.step));
    return rows.map(toStep);
  }

  /** Demo clean-up: removes every simulated campaign and its steps. */
  async clearSimulated(): Promise<number> {
    const rows = await this.db
      .select({ id: campaignEnrolments.id })
      .from(campaignEnrolments)
      .where(eq(campaignEnrolments.simulated, true));
    const ids = rows.map((r) => r.id);
    if (!ids.length) return 0;
    await this.db.delete(campaignSteps).where(inArray(campaignSteps.enrolmentId, ids));
    await this.db.delete(campaignEnrolments).where(inArray(campaignEnrolments.id, ids));
    return ids.length;
  }
}

export class MemoryCampaignStore implements CampaignStore {
  readonly rows = new Map<string, Enrolment>();
  readonly stepRows = new Map<string, StepRow>();

  async create(e: Enrolment) {
    if (await this.activeForContact(e.contactId)) return false;
    this.rows.set(e.id, { ...e });
    return true;
  }
  async get(id: string) {
    return this.rows.get(id) ?? null;
  }
  async update(id: string, patch: Partial<Enrolment>) {
    const cur = this.rows.get(id);
    if (cur) this.rows.set(id, { ...cur, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() });
  }
  async due(nowMs: number, limit: number) {
    return [...this.rows.values()]
      .filter((r) => r.status === "active" && r.nextAt && new Date(r.nextAt).getTime() <= nowMs)
      .slice(0, limit);
  }
  async active() {
    return [...this.rows.values()].filter((r) => r.status === "active");
  }
  async activeForContact(contactId: string) {
    return [...this.rows.values()].find((r) => r.contactId === contactId && r.status === "active") ?? null;
  }
  async recent(limit: number) {
    return [...this.rows.values()].reverse().slice(0, limit);
  }
  async addStep(s: StepRow) {
    if (this.stepRows.has(s.id)) return false;
    this.stepRows.set(s.id, s);
    return true;
  }
  async steps(enrolmentId: string) {
    return [...this.stepRows.values()].filter((s) => s.enrolmentId === enrolmentId).sort((a, b) => a.step - b.step);
  }
}

