import { pgTable, text, timestamp, integer, boolean, index } from "drizzle-orm/pg-core";

/**
 * The outgoing side of the funnel.
 *
 *   campaign_enrolments — one running follow-up per lead contact
 *   campaign_steps      — every message that campaign wrote or sent
 */
export const campaignEnrolments = pgTable(
  "campaign_enrolments",
  {
    id: text("id").primaryKey(),
    leadId: text("lead_id").notNull(),
    contactId: text("contact_id").notNull(),
    opportunityId: text("opportunity_id"),
    conversationId: text("conversation_id"),
    name: text("name"),
    channel: text("channel").notNull(),
    /** active | replied | booked | exhausted | stopped */
    status: text("status").notNull(),
    step: integer("step").notNull().default(0),
    nextAt: timestamp("next_at", { withTimezone: true }),
    /** Demo leads: messages are recorded in GHL, never delivered. */
    simulated: boolean("simulated").notNull().default(false),
    /** Demo pacing: steps are seconds apart rather than days. */
    fast: boolean("fast").notNull().default(false),
    lastReply: text("last_reply"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => ({
    byContact: index("campaign_enrolments_contact_idx").on(t.contactId),
    byStatus: index("campaign_enrolments_status_idx").on(t.status, t.nextAt),
  }),
);

export const campaignSteps = pgTable(
  "campaign_steps",
  {
    /** `${enrolmentId}:${step}` — the "one message per step" guarantee. */
    id: text("id").primaryKey(),
    enrolmentId: text("enrolment_id").notNull(),
    step: integer("step").notNull(),
    channel: text("channel").notNull(),
    subject: text("subject"),
    body: text("body").notNull(),
    /** sent | recorded | held | failed */
    status: text("status").notNull(),
    reason: text("reason"),
    ghlMessageId: text("ghl_message_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => ({ byEnrolment: index("campaign_steps_enrolment_idx").on(t.enrolmentId) }),
);
