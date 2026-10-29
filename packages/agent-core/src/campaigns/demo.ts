import type { CrmSync } from "../crm/sync.js";
import { GhlClient } from "../ghl/client.js";
import type { LeadIngestor } from "../leads/ingest.js";
import type { LeadSource } from "../leads/types.js";
import type { CampaignEngine } from "./engine.js";
import { recordMessage } from "./record.js";
import { geminiJson } from "../llm/gemini.js";
import type { CampaignChannel, CampaignStore } from "./store.js";

/**
 * Showcase scenarios. Each one invents a lead with a real-looking name and a
 * made-up number, pushes it through the SAME ingestion and campaign code a real
 * lead uses, and writes every message into the contact's GoHighLevel thread, so
 * the Conversations and Opportunities tabs in GHL show it happening.
 *
 * Nothing is delivered to anyone: the contacts are tagged `demo-data`, flagged
 * simulated, and `seed:demo --clear` removes them.
 */

export type Outcome = "books" | "asks" | "lost";

export interface Scenario {
  id: string;
  title: string;
  blurb: string;
  source: LeadSource;
  channel: CampaignChannel;
  outcome: Outcome;
  /** Their opening message. */
  message: string;
  /** What each of their replies is about. Empty = they never answer. */
  intents: Intent[];
  books?: boolean;
}

/**
 * Real guests do not go straight to booking. They ask for photos and the rate,
 * check breakfast, parking and cancellation, compare with other hotels, and
 * many leave with the information and never come back. Each outcome below is a
 * different version of that journey.
 */
type Intent = "photos_rate" | "details" | "cancellation" | "pushback" | "book" | "think" | "decline";

const JOURNEY: Record<Outcome, Intent[]> = {
  books: ["photos_rate", "cancellation", "book"],
  asks: ["photos_rate", "details", "think"],
  lost: ["photos_rate", "pushback", "decline"],
};

const OUTCOME_LABEL: Record<Outcome, { title: string; blurb: string }> = {
  books: { title: "books", blurb: "Asks about photos and cancellation, then books. Deal ends Booked." },
  asks: { title: "asks questions", blurb: "Photos, breakfast, parking, then \"I'll think about it\". Deal stays Qualified for a person." },
  lost: { title: "takes the info, goes elsewhere", blurb: "Gets the rate, says it is too much and declines. Deal is closed as Lost." },
};

const CHANNELS: { channel: CampaignChannel; source: LeadSource; name: string; opener: string; style: string }[] = [
  { channel: "Email", source: "web_form", name: "Website email", opener: "Hi, we're looking at a room for two this Saturday. What time does the rooftop pool close?", style: "polite and complete sentences, like an email" },
  { channel: "IG", source: "instagram_dm", name: "Instagram", opener: "hey! do you allow dogs? we'd bring our lab for a weekend", style: "casual, lowercase, short, maybe one emoji" },
  { channel: "FB", source: "facebook_dm", name: "Facebook", opener: "Do you host small events? Around 20 people, a birthday dinner.", style: "friendly and plain, a sentence or two" },
  { channel: "WhatsApp", source: "whatsapp", name: "WhatsApp", opener: "Hello, is breakfast included with the deluxe room?", style: "quick and informal, like a WhatsApp text" },
  { channel: "SMS", source: "manual", name: "SMS", opener: "Callback request: wants rates for a 3 night stay next month.", style: "very short, text-message style" },
];

export const SCENARIOS: Scenario[] = [
  ...CHANNELS.flatMap((c) =>
    (["books", "asks", "lost"] as Outcome[]).map((o) => ({
      id: `${c.channel.toLowerCase()}-${o}`,
      title: `${c.name}: ${OUTCOME_LABEL[o].title}`,
      blurb: OUTCOME_LABEL[o].blurb,
      source: c.source,
      channel: c.channel,
      outcome: o,
      message: c.opener,
      intents: JOURNEY[o],
      books: o === "books",
    })),
  ),
  {
    id: "silent",
    title: "Silent lead: never answers",
    blurb: "Browsing, never replies. After the third follow-up the deal is closed as Lost.",
    source: "web_form",
    channel: "Email",
    outcome: "lost",
    message: "Just browsing — what are your rates for December?",
    intents: [],
  },
];

const INTENT_BRIEF: Record<Intent, string> = {
  photos_rate: "Ask to see photos of the room and ask roughly what it costs per night.",
  details: "Ask two practical things: is breakfast included, and is there parking (or, if you have a dog, whether pets are allowed).",
  cancellation: "Ask what the cancellation policy is, because your dates might shift by a day.",
  pushback: "Say the price is higher than you expected and that you've seen cheaper places; ask if there is any discount or a better rate.",
  book: "You're happy. Choose the king room for Saturday night and ask them to go ahead and book it.",
  think: "Thank them. Say you'll talk it over with your partner/friends and come back to them. You are not booking now.",
  decline: "Politely say it's a bit out of budget and you're going with another hotel. Thank them.",
};

/** Used when the model is unavailable, so a demo never stalls on an outage. */
const FALLBACK: Record<Intent, { plain: string; casual: string }> = {
  photos_rate: { plain: "Thanks for the quick reply. Could you send photos of the king room, and roughly what is the nightly rate?", casual: "ok nice! can u send some pics of the room? and how much a night roughly" },
  details: { plain: "Looks lovely. Is breakfast included, and is there parking on site?", casual: "cool. is breakfast included? and is there parking" },
  cancellation: { plain: "What is your cancellation policy? Our dates might shift by a day.", casual: "whats the cancellation policy? dates might move by a day" },
  pushback: { plain: "That is a little more than we expected, we've seen cheaper options. Is there any discount available?", casual: "hmm thats pricier than i thought, saw cheaper places. any discount?" },
  book: { plain: "Perfect. Let's go with the king room for Saturday night. Please book it.", casual: "perfect lets do the king room saturday, please book it 🙌" },
  think: { plain: "Thank you, that's helpful. I'll talk it over with my partner and come back to you.", casual: "thanks! gonna talk to my friends and let u know" },
  decline: { plain: "Thanks for all the information, but it's a bit out of our budget so we'll go with another hotel.", casual: "thanks for the info but its a bit over budget, going with another place" },
};

async function guestTurn(
  intent: Intent,
  style: string,
  channel: CampaignChannel,
  history: { role: string; text: string }[],
  generate: (prompt: string) => Promise<string>,
): Promise<string> {
  const casual = channel === "IG" || channel === "WhatsApp" || channel === "SMS";
  try {
    const talk = history.map((m) => `${m.role === "caller" ? "You" : "Hotel"}: ${m.text}`).join("\n");
    const raw = await generate(
      [
        "You are role-playing a real guest messaging a hotel (The Fairmount). Write ONLY your next message.",
        `Your writing style: ${style}.`,
        "",
        "# Conversation so far",
        talk,
        "",
        "# What your next message is about",
        INTENT_BRIEF[intent],
        "",
        "Rules: one or two sentences, sound like a real person, do not repeat what the hotel said, do not mention being an AI.",
        'Return ONLY JSON: {"body": "..."}',
      ].join("\n"),
    );
    const body = (JSON.parse(raw) as { body?: string }).body?.trim();
    if (body) return body;
  } catch {
    // fall through to the scripted line
  }
  return casual ? FALLBACK[intent].casual : FALLBACK[intent].plain;
}

const FIRST = ["Ayesha", "Bilal", "Sara", "Hamza", "Fatima", "Usman", "Maria", "Omar", "Zainab", "Daniel", "Emily", "Hassan", "Noor", "Imran", "Sophie", "Ali"];
const LAST = ["Khan", "Ahmed", "Malik", "Qureshi", "Siddiqui", "Tariq", "Anwar", "Sheikh", "Foster", "Carter", "Raza", "Butt", "Mirza", "Hussain"];
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)]!;
const digits = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join("");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface DemoDeps {
  ingestor: LeadIngestor;
  engine: CampaignEngine;
  store: CampaignStore;
  crm: CrmSync;
  client?: GhlClient;
  onLog?: (msg: string, data?: Record<string, unknown>) => void;
}

/** Names for one run are chosen up front so the plan can be printed before anything happens. */
const usedNames = new Set<string>();
function freshName(): string {
  for (let i = 0; i < 50; i++) {
    const n = `${pick(FIRST)} ${pick(LAST)}`;
    if (!usedNames.has(n)) {
      usedNames.add(n);
      return n;
    }
  }
  return `${pick(FIRST)} ${pick(LAST)}`;
}

export interface ShowOptions {
  /** Default: all five. */
  channels?: CampaignChannel[];
  /** Default: books, asks, lost. */
  outcomes?: Outcome[];
  /** Seconds between one lead starting and the next. Default 35. */
  gapSeconds?: number;
  /** Add the lead who never answers. Default true. */
  includeSilent?: boolean;
}

export interface ShowItem {
  id: string;
  title: string;
  channel: CampaignChannel;
  outcome: Outcome;
  name: string;
  /** Seconds after the show starts that this lead's first message arrives. */
  startsAt: number;
  firstMessage: string;
}

/** What the show will do, in order. Pure apart from choosing names. */
export function planShow(opts: ShowOptions = {}): ShowItem[] {
  const channels = opts.channels?.length ? opts.channels : (["Email", "IG", "WhatsApp", "FB", "SMS"] as CampaignChannel[]);
  const outcomes = opts.outcomes?.length ? opts.outcomes : (["asks", "books", "lost"] as Outcome[]);
  const gap = opts.gapSeconds ?? 35;
  const picked = SCENARIOS.filter(
    (s) => (s.id === "silent" ? opts.includeSilent !== false : channels.includes(s.channel) && outcomes.includes(s.outcome)),
  );
  // Interleave channels so neighbouring leads are on different channels.
  const byChannel = new Map<string, Scenario[]>();
  for (const s of picked) byChannel.set(s.channel, [...(byChannel.get(s.channel) ?? []), s]);
  const lanes = [...byChannel.values()];
  const ordered: Scenario[] = [];
  for (let i = 0; lanes.some((l) => i < l.length); i++) for (const l of lanes) if (l[i]) ordered.push(l[i]!);
  return ordered.map((s, i) => ({
    id: s.id,
    title: s.title,
    channel: s.channel,
    outcome: s.outcome,
    name: freshName(),
    startsAt: i * gap,
    firstMessage: s.message,
  }));
}

/** Plays the plan. Leads start on schedule and overlap, so the GHL inbox fills up like a busy day. */
export function runShow(plan: ShowItem[], deps: DemoDeps): void {
  const t0 = Date.now();
  for (const item of plan) {
    const sc = SCENARIOS.find((s) => s.id === item.id);
    if (!sc) continue;
    setTimeout(() => {
      deps.onLog?.("show: lead arrives", { at: Math.round((Date.now() - t0) / 1000), channel: item.channel, name: item.name, outcome: item.outcome });
      void play(sc, item.name, deps).catch((err) => deps.onLog?.("show scenario failed", { id: item.id, err: String(err) }));
    }, item.startsAt * 1000);
  }
}

/** Starts a scenario and returns at once; the story plays out in the background. */
export function startScenario(id: string, deps: DemoDeps): { scenario: Scenario; name: string } {
  const scenario = SCENARIOS.find((s) => s.id === id);
  if (!scenario) throw new Error(`Unknown scenario "${id}"`);
  const name = freshName();
  void play(scenario, name, deps).catch((err) => deps.onLog?.("demo scenario failed", { id, err: String(err) }));
  return { scenario, name };
}

/** A lead arrives on the given channel and nothing more is played. For showing the incoming funnel. */
export function startIncoming(channel: CampaignChannel, deps: DemoDeps): { name: string; channel: CampaignChannel } {
  const scenario = SCENARIOS.find((s) => s.channel === channel && s.outcome === "asks");
  if (!scenario) throw new Error(`No demo lead for channel "${channel}"`);
  const name = freshName();
  void play(scenario, name, deps, true).catch((err) => deps.onLog?.("demo incoming failed", { channel, err: String(err) }));
  return { name, channel };
}

async function play(sc: Scenario, name: string, deps: DemoDeps, incomingOnly = false): Promise<void> {
  const { ingestor, engine, store, crm, onLog = () => {} } = deps;
  const client = deps.client ?? new GhlClient();
  const [first, last] = name.split(" ");
  const phone = `+92300${digits(7)}`;
  const email = `${first}.${last}${digits(2)}@example.com`.toLowerCase();
  const wantsEmail = sc.channel === "Email";

  const res = await ingestor.ingest({
    source: sc.source,
    externalId: `show-${Date.now()}-${digits(4)}`,
    fullName: name,
    ...(wantsEmail ? { email } : {}),
    phone,
    message: sc.message,
    fields: {},
    capturedAt: new Date().toISOString(),
    attribution: {},
    simulated: true,
  });
  if (!res.contactId) {
    onLog("demo lead was not created", { status: res.status });
    return;
  }

  // Their first message, in their own thread in GHL.
  await recordMessage(client, {
    channel: sc.channel,
    contactId: res.contactId,
    direction: "inbound",
    body: sc.message,
    subject: wantsEmail ? "Website enquiry" : undefined,
    emailFrom: wantsEmail ? email : undefined,
    emailTo: "frontdesk@thefairmount.example",
  }).catch((err) => onLog("could not record first message", { err: String(err) }));

  // Incoming only: the lead is captured and its campaign started; the scheduler
  // carries on from here, and nobody plays the guest's later replies.
  if (incomingOnly) return;

  const enrolment = await store.activeForContact(res.contactId);
  if (!enrolment) {
    onLog("no campaign started for the demo lead", { contactId: res.contactId });
    return;
  }
  const id = enrolment.id;

  // Drive the clock: send each step as it falls due. Same code path as the
  // scheduler, only watched every couple of seconds instead of every minute.
  const dueNow = async () => {
    const e = await store.get(id);
    return !!e && e.status === "active" && !!e.nextAt && new Date(e.nextAt).getTime() <= Date.now();
  };
  const tick = async () => {
    if (await dueNow()) await engine.advance(id);
  };

  await sleep(3000);
  await tick(); // step 1

  if (sc.intents.length) {
    const style = CHANNELS.find((c) => c.channel === sc.channel)?.style ?? "natural";
    const history: { role: string; text: string }[] = [{ role: "caller", text: sc.message }];
    for (const intent of sc.intents) {
      await sleep(Number(process.env.DEMO_TURN_SECONDS ?? 9) * 1000);
      const text = await guestTurn(intent, style, sc.channel, history, (p) =>
        geminiJson(p, { purpose: "demo guest", temperature: 0.9 }),
      );
      history.push({ role: "caller", text });
      await engine.exchange(id, text);
      const ours = await engine.lastAnswer(id);
      if (ours) history.push({ role: "admin", text: ours });
    }
    await sleep(Number(process.env.DEMO_TURN_SECONDS ?? 9) * 1000);
    if (sc.outcome === "books") await engine.markBooked(id);
    else if (sc.outcome === "lost") await engine.markLost(id);
    return;
  }

  for (let i = 0; i < 40; i++) {
    await sleep(2000);
    await tick();
    const e = await store.get(id);
    if (!e || e.status !== "active") break;
  }
}
