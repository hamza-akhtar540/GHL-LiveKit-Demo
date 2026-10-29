import type { ConversationStore } from "../conversation/types.js";
import type { CrmSync } from "../crm/sync.js";
import { sendMessage } from "../conversation/send.js";
import { GhlClient } from "../ghl/client.js";
import { paths } from "../ghl/endpoints.js";
import type { IndustryConfig } from "../industries/types.js";
import { allowlisted, autosendMode } from "../leads/follow-up.js";
import type { Lead } from "../leads/types.js";
import { pickChannel, CHANNEL_LABEL } from "./channel.js";
import { composeAnswer, composeCampaignMessage, type CampaignMessage } from "./compose.js";
import { recordMessage } from "./record.js";
import type { CampaignChannel, CampaignStore, Enrolment } from "./store.js";

/**
 * The outgoing half of the funnel: a lead lands, a campaign answers them on the
 * channel they used, and a reply stops it and hands them to a person.
 *
 *   step 1  at once          step 2  +1 day          step 3  +3 days
 *   no reply after step 3 -> the deal is marked Lost
 *
 * Opportunity movement uses the pipeline's existing stages:
 *   campaign running -> New    replied -> Qualified    booked -> Booked    silent -> Lost
 */

const HOUR = 3_600_000;
const STEPS = 3;
const SLOW = { delays: [0, 24 * HOUR, 72 * HOUR], exhaustAfter: 48 * HOUR };
/**
 * Demo pacing. Seconds, not days, but slow enough to watch: DEMO_STEP_SECONDS is
 * the gap between campaign messages (default 25s), DEMO_ANSWER_SECONDS the pause
 * before we answer a guest (default 5s) so their message is on screen first.
 */
const seconds = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return (Number.isFinite(n) && n >= 0 ? n : fallback) * 1000;
};
const fastPace = () => {
  const gap = seconds("DEMO_STEP_SECONDS", 25);
  return { delays: [0, gap, gap * 2], exhaustAfter: gap };
};

export interface EngineDeps {
  store: CampaignStore;
  crm: CrmSync;
  cfg: IndustryConfig;
  conversations: ConversationStore;
  client?: GhlClient;
  compose?: typeof composeCampaignMessage;
  now?: () => number;
  onLog?: (msg: string, data?: Record<string, unknown>) => void;
}

export interface EnrolInput {
  lead: Pick<Lead, "source" | "email" | "phone" | "fullName">;
  leadId: string;
  contactId: string;
  opportunityId?: string | null;
  conversationId?: string | null;
  simulated?: boolean;
  fast?: boolean;
}

export class CampaignEngine {
  private readonly client: GhlClient;
  private readonly now: () => number;
  private readonly log: (msg: string, data?: Record<string, unknown>) => void;
  private readonly busy = new Set<string>();

  constructor(private readonly deps: EngineDeps) {
    this.client = deps.client ?? new GhlClient();
    this.now = deps.now ?? Date.now;
    this.log = deps.onLog ?? (() => {});
  }

  /** Starts a campaign for a new lead. Null when there is no way to reach them. */
  async enrol(input: EnrolInput): Promise<Enrolment | null> {
    const channel = pickChannel(input.lead, { smsAvailable: !!input.simulated || !!process.env.GHL_SMS_FROM?.trim() });
    if (!channel) return null;

    const at = new Date(this.now()).toISOString();
    const e: Enrolment = {
      id: `cmp:${input.leadId}`,
      leadId: input.leadId,
      contactId: input.contactId,
      opportunityId: input.opportunityId ?? null,
      conversationId: input.conversationId ?? null,
      name: input.lead.fullName ?? null,
      channel,
      status: "active",
      step: 0,
      nextAt: at,
      simulated: !!input.simulated,
      fast: !!input.fast,
      lastReply: null,
      startedAt: at,
      repliedAt: null,
      updatedAt: at,
    };
    if (!(await this.deps.store.create(e))) return null;
    await this.deps.crm.addTags(input.contactId, ["campaign-active"]);
    this.log("campaign started", { id: e.id, channel });
    return e;
  }

  /** The scheduler entry: send whatever is due, then look for replies. */
  async run(): Promise<{ sent: number; replies: number }> {
    const due = await this.deps.store.due(this.now(), 20);
    let sent = 0;
    for (const e of due) if (await this.advance(e.id)) sent++;
    const replies = await this.checkReplies();
    return { sent, replies };
  }

  /** One step for one campaign. True when a message went out. */
  async advance(id: string): Promise<boolean> {
    if (this.busy.has(id)) return false;
    this.busy.add(id);
    try {
      return await this.step(id);
    } finally {
      this.busy.delete(id);
    }
  }

  private async step(id: string): Promise<boolean> {
    const { store, crm, cfg, conversations } = this.deps;
    const e = await store.get(id);
    if (!e || e.status !== "active") return false;

    if (!e.simulated && (await this.hasBooked(e))) {
      await this.finish(e, "booked", "Booked — campaign stopped");
      return false;
    }

    const pace = e.fast ? fastPace() : SLOW;
    if (e.step >= STEPS) {
      await this.finish(e, "exhausted", "No reply after 3 messages");
      const opp = await this.opportunityOf(e);
      if (opp) await crm.moveToStage(opp, "lost");
      await crm.addTags(e.contactId, ["campaign-no-response"]);
      return false;
    }

    const stepNo = e.step + 1;
    const convo = e.conversationId ? await conversations.get(e.conversationId) : null;
    const msg = await (this.deps.compose ?? composeCampaignMessage)(cfg, convo, e.channel, stepNo, e.name);
    const result = await this.deliver(e, convo?.contact.email, msg);

    const created = await store.addStep({
      id: `${e.id}:${stepNo}`,
      enrolmentId: e.id,
      step: stepNo,
      channel: e.channel,
      subject: msg.subject ?? null,
      body: msg.body,
      status: result.status,
      reason: result.reason ?? null,
      ghlMessageId: result.messageId ?? null,
      createdAt: new Date(this.now()).toISOString(),
    });
    if (!created) return false;

    const wait = stepNo >= STEPS ? pace.exhaustAfter : pace.delays[stepNo];
    await store.update(e.id, {
      step: stepNo,
      nextAt: new Date(this.now() + (wait ?? 0)).toISOString(),
      conversationId: result.conversationId ?? e.conversationId,
    });
    if (convo) {
      await conversations.append(convo.id, { role: "admin", text: msg.body, at: new Date(this.now()).toISOString() });
    }
    await crm.addNote(
      e.contactId,
      `CAMPAIGN step ${stepNo}/3 via ${CHANNEL_LABEL[e.channel]} (${result.status})\n\n${msg.subject ? `${msg.subject}\n\n` : ""}${msg.body}`,
    );
    this.log("campaign step", { id: e.id, step: stepNo, channel: e.channel, status: result.status });
    return true;
  }

  private async deliver(
    e: Enrolment,
    email: string | undefined,
    msg: CampaignMessage,
  ): Promise<{ status: "sent" | "recorded" | "held" | "failed"; reason?: string; messageId?: string; conversationId?: string }> {
    try {
      if (e.simulated) {
        const r = await recordMessage(this.client, {
          channel: e.channel,
          contactId: e.contactId,
          direction: "outbound",
          body: msg.body,
          subject: msg.subject,
          emailFrom: process.env.CAMPAIGN_FROM_EMAIL?.trim() || "frontdesk@thefairmount.example",
          emailTo: email,
        });
        return { status: "recorded", reason: "simulated lead", messageId: r.messageId, conversationId: undefined };
      }

      const mode = autosendMode();
      if (mode !== "on") return { status: "held", reason: `autosend is ${mode}` };
      if (e.channel === "Email" && (!email || !allowlisted(email))) {
        return { status: "held", reason: email ? "recipient not in LEAD_AUTOSEND_ALLOWLIST" : "no email address" };
      }
      const r = await sendMessage(
        { channel: e.channel, contactId: e.contactId, message: msg.body, subject: msg.subject },
        this.client,
      );
      return { status: "sent", messageId: r.messageId };
    } catch (err) {
      this.log("campaign send failed", { id: e.id, err: String(err) });
      return { status: "failed", reason: String(err).slice(0, 300) };
    }
  }

  /**
   * They answered. Stop the campaign so the bot never talks over a person, move
   * the deal, and make sure a human knows — in our console and in GHL.
   */
  async handleReply(id: string, text: string): Promise<boolean> {
    const { store, crm, conversations } = this.deps;
    const e = await store.get(id);
    if (!e || e.status !== "active") return false;

    const at = new Date(this.now()).toISOString();
    await store.update(e.id, { status: "replied", repliedAt: at, lastReply: text.slice(0, 500), nextAt: null });

    const opp = await this.opportunityOf(e);
    if (opp) await crm.moveToStage(opp, "qualified");

    const who = e.name ?? "A lead";
    await crm.flagForHuman(e.contactId, `Replied to the ${CHANNEL_LABEL[e.channel]} follow-up`, `${who} said: "${text.slice(0, 300)}"`);
    await crm.addTags(e.contactId, ["campaign-replied"]);
    await this.createTask(e, text);

    if (e.conversationId) {
      await conversations.append(e.conversationId, { role: "caller", text, at }).catch(() => {});
      await conversations.update(e.conversationId, { outcome: "handed_off", updatedAt: at }).catch(() => {});
    }
    this.log("campaign reply", { id: e.id, channel: e.channel });
    return true;
  }

  /** Demo: the lead answers. Writes their message into the GHL thread, then reacts as for a real reply. */
  async simulateReply(id: string, text: string): Promise<boolean> {
    const e = await this.deps.store.get(id);
    if (!e || e.status !== "active") return false;
    await recordMessage(this.client, {
      channel: e.channel,
      contactId: e.contactId,
      direction: "inbound",
      body: text,
      subject: e.channel === "Email" ? "Re: your enquiry" : undefined,
      emailFrom: (await this.emailOf(e)) ?? undefined,
      emailTo: process.env.CAMPAIGN_FROM_EMAIL?.trim() || "frontdesk@thefairmount.example",
    }).catch((err) => this.log("could not record reply", { err: String(err) }));
    return this.handleReply(id, text);
  }

  /**
   * Demo: one more turn of an ongoing chat. The lead writes, the AI answers from
   * the hotel's facts, and both sides land in the GHL thread. The first message
   * is the reply that moves the deal and alerts a person; later ones are the
   * normal back-and-forth that follows while that person picks it up.
   */
  async exchange(id: string, text: string): Promise<void> {
    const { store, conversations, cfg } = this.deps;
    const e = await store.get(id);
    if (!e) return;
    if (e.status === "active") {
      await this.simulateReply(id, text);
    } else {
      await recordMessage(this.client, {
        channel: e.channel,
        contactId: e.contactId,
        direction: "inbound",
        body: text,
        subject: e.channel === "Email" ? "Re: your enquiry" : undefined,
        emailFrom: (await this.emailOf(e)) ?? undefined,
        emailTo: process.env.CAMPAIGN_FROM_EMAIL?.trim() || "frontdesk@thefairmount.example",
      }).catch(() => {});
      if (e.conversationId) {
        await conversations.append(e.conversationId, { role: "caller", text, at: new Date(this.now()).toISOString() }).catch(() => {});
      }
    }

    // A person takes a moment to read and type. Without this the guest's message
    // and our answer appear in the same breath.
    await new Promise((r) => setTimeout(r, seconds("DEMO_ANSWER_SECONDS", 5)));

    const convo = e.conversationId ? await conversations.get(e.conversationId) : null;
    const answer = await composeAnswer(cfg, convo?.messages ?? [{ role: "caller", text }], e.channel, e.name);
    await recordMessage(this.client, {
      channel: e.channel,
      contactId: e.contactId,
      direction: "outbound",
      body: answer.body,
      subject: e.channel === "Email" ? "Re: your enquiry" : undefined,
      emailFrom: process.env.CAMPAIGN_FROM_EMAIL?.trim() || "frontdesk@thefairmount.example",
      emailTo: (await this.emailOf(e)) ?? undefined,
    }).catch((err) => this.log("could not record answer", { err: String(err) }));
    this.lastAnswers.set(id, answer.body);
    if (e.conversationId) {
      await conversations.append(e.conversationId, { role: "admin", text: answer.body, at: new Date(this.now()).toISOString() }).catch(() => {});
    }
  }

  private readonly lastAnswers = new Map<string, string>();

  /** The most recent thing we said in a demo chat, so the simulated guest can respond to it. */
  async lastAnswer(id: string): Promise<string | undefined> {
    return this.lastAnswers.get(id);
  }

  /** Demo: the lead takes the information and goes elsewhere. The deal is closed as Lost. */
  async markLost(id: string): Promise<void> {
    const e = await this.deps.store.get(id);
    if (!e) return;
    const opp = await this.opportunityOf(e);
    if (opp) await this.deps.crm.moveToStage(opp, "lost");
    await this.deps.crm.addTags(e.contactId, ["campaign-lost"]);
    await this.finish(e, "stopped", "Lead declined: going elsewhere");
  }

  /** Demo: the lead books. Marks the deal Booked. */
  async markBooked(id: string): Promise<void> {
    const e = await this.deps.store.get(id);
    if (!e) return;
    const opp = await this.opportunityOf(e);
    if (opp) await this.deps.crm.moveToStage(opp, "booked");
    await this.deps.crm.addTags(e.contactId, ["campaign-booked"]);
    if (e.status === "active" || e.status === "replied") await this.finish(e, "booked", "Booked");
  }

  /** Real leads: look in each active thread for something they wrote after we started. */
  private async checkReplies(): Promise<number> {
    const live = (await this.deps.store.active()).filter((e) => !e.simulated && e.step > 0).slice(0, 20);
    let found = 0;
    for (const e of live) {
      try {
        const text = await this.latestInbound(e);
        if (text && (await this.handleReply(e.id, text))) found++;
      } catch (err) {
        this.log("reply check failed", { id: e.id, err: String(err) });
      }
    }
    return found;
  }

  private async latestInbound(e: Enrolment): Promise<string | null> {
    const since = new Date(e.startedAt).getTime();
    const found = await this.client.get<{ conversations?: { id: string }[] }>(paths.searchConversations(), {
      locationId: this.client.env.locationId,
      contactId: e.contactId,
    });
    for (const c of found.conversations ?? []) {
      const res = await this.client.get<{ messages?: { messages?: { direction?: string; body?: string; dateAdded?: string }[] } }>(
        paths.conversationMessages(c.id),
        { limit: 20 },
      );
      for (const m of res.messages?.messages ?? []) {
        if (m.direction === "inbound" && m.body?.trim() && m.dateAdded && new Date(m.dateAdded).getTime() > since) {
          return m.body.trim();
        }
      }
    }
    return null;
  }

  private async hasBooked(e: Enrolment): Promise<boolean> {
    const recent = await this.deps.conversations.recent(200);
    return recent.some((c) => c.contactId === e.contactId && (c.outcome === "booked" || !!c.bookingCode));
  }

  private async emailOf(e: Enrolment): Promise<string | null> {
    if (!e.conversationId) return null;
    return (await this.deps.conversations.get(e.conversationId))?.contact.email ?? null;
  }

  private async opportunityOf(e: Enrolment): Promise<string | null> {
    if (e.opportunityId) return e.opportunityId;
    try {
      const res = await this.client.get<{ opportunities?: { id: string }[] }>(paths.searchOpportunities(), {
        location_id: this.client.env.locationId,
        contact_id: e.contactId,
        limit: 5,
      });
      const id = res.opportunities?.[0]?.id ?? null;
      if (id) await this.deps.store.update(e.id, { opportunityId: id });
      return id;
    } catch {
      return null;
    }
  }

  private async createTask(e: Enrolment, text: string): Promise<void> {
    try {
      await this.client.request(paths.contactTasks(e.contactId), {
        method: "POST",
        body: {
          title: `${e.name ?? "Lead"} replied on ${CHANNEL_LABEL[e.channel]} — follow up`,
          body: `They said: "${text.slice(0, 300)}"`,
          dueDate: new Date(this.now() + HOUR).toISOString(),
          completed: false,
          ...(process.env.GHL_USER_ID?.trim() ? { assignedTo: process.env.GHL_USER_ID.trim() } : {}),
        },
        maxAttempts: 1,
      });
    } catch (err) {
      this.log("could not create follow-up task", { err: String(err) });
    }
  }

  private async finish(e: Enrolment, status: Enrolment["status"], note: string): Promise<void> {
    await this.deps.store.update(e.id, { status, nextAt: null });
    await this.deps.crm.addNote(e.contactId, `CAMPAIGN ${note}`);
    this.log("campaign finished", { id: e.id, status });
  }
}

