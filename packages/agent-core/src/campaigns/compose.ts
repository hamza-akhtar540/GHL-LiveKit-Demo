import type { Conversation } from "../conversation/types.js";
import type { IndustryConfig } from "../industries/types.js";
import { geminiJson } from "../llm/gemini.js";
import type { CampaignChannel } from "./store.js";
import { CHANNEL_LABEL } from "./channel.js";
import { answerFromFacts, firstReplyFromFacts } from "./answers.js";

export interface CampaignMessage {
  subject?: string;
  body: string;
}

const STEP_INTENT = [
  "First touch. Acknowledge exactly what they asked about, answer it only from the facts given, and give one easy next step.",
  "A day later with no reply. Shorter and warmer. One direct question, or an offer to check availability. Assume they are busy.",
  "Last message. Leave the door open, no pressure, no guilt. One line they can answer.",
];

const STYLE: Record<CampaignChannel, string> = {
  Email: "An email: a short subject line and a body of two short paragraphs at most, plain text.",
  SMS: "A text message: one or two sentences, under 300 characters, no subject.",
  WhatsApp: "A WhatsApp message: friendly and brief, two or three short lines, no subject.",
  IG: "An Instagram DM: casual and brief, two or three short lines, no subject, at most one emoji.",
  FB: "A Facebook Messenger message: friendly and brief, two or three short lines, no subject.",
};

function prompt(cfg: IndustryConfig, convo: Conversation | null, channel: CampaignChannel, step: number, name?: string | null): string {
  const said = convo?.messages.length
    ? convo.messages.map((m) => `${m.role === "caller" ? "Them" : "Us"}: ${m.text}`).join("\n")
    : "(they have not written anything yet)";
  const facts = cfg.knowledge.map((f) => `- ${f.topic}: ${f.answer}`).join("\n");
  return [
    `You write follow-up messages for ${cfg.business.name}, ${cfg.business.blurb}. Phone: ${cfg.business.phone}.`,
    "",
    `# This message (${CHANNEL_LABEL[channel]}, step ${step} of 3)`,
    STEP_INTENT[step - 1],
    STYLE[channel],
    "",
    "# What they wrote",
    said,
    name ? `\nTheir name: ${name}` : "",
    "",
    "# Facts you may use (nothing else is confirmed)",
    facts,
    "",
    "# Rules",
    "- Reference something specific they said. Sound like a person at the front desk.",
    "- Never name a specific available date or time. Offer to CHECK availability instead.",
    "- No clickbait, no 'I hope this finds you well'. Sign off as the business.",
    "",
    channel === "Email"
      ? 'Return ONLY JSON: {"subject": "...", "body": "..."}'
      : 'Return ONLY JSON: {"body": "..."}',
  ]
    .filter((l) => l !== undefined)
    .join("\n");
}

/** Used when the model is unavailable, so a campaign never stalls on an outage. */
function fallback(cfg: IndustryConfig, channel: CampaignChannel, step: number, name?: string | null, opening?: string): CampaignMessage {
  const first = name?.split(" ")[0];
  const hi = first ? `Hi ${first}` : "Hi";
  const biz = cfg.business.name;
  if (step === 1) {
    const text = firstReplyFromFacts(cfg, opening, { gallery: galleryUrl(), name });
    return channel === "Email" ? { subject: `Re: your enquiry — ${cfg.business.name}`, body: text } : { body: text };
  }
  const body = ([
    `${hi}, thanks for getting in touch with ${biz}. I'd be glad to help with your enquiry. Want me to check what's open for you?`,
    `${hi}, just following up from ${biz}. Happy to look at availability for you whenever suits.`,
    `${hi}, last note from ${biz}. If you'd still like help, reply here and we'll pick it up.`,
  ][step - 1]) as string;
  return channel === "Email" ? { subject: `Following up — ${biz}`, body } : { body };
}

export async function composeCampaignMessage(
  cfg: IndustryConfig,
  convo: Conversation | null,
  channel: CampaignChannel,
  step: number,
  name?: string | null,
  generate: (prompt: string) => Promise<string> = (p) =>
    geminiJson(p, { purpose: "campaign message", temperature: 0.7 }),
): Promise<CampaignMessage> {
  try {
    const raw = await generate(prompt(cfg, convo, channel, step, name));
    const parsed = JSON.parse(raw) as CampaignMessage;
    if (!parsed.body?.trim()) throw new Error("empty body");
    return {
      body: parsed.body.trim(),
      ...(channel === "Email" ? { subject: parsed.subject?.trim() || `Following up — ${cfg.business.name}` } : {}),
    };
  } catch {
    return fallback(cfg, channel, step, name, convo?.messages.find((m) => m.role === "caller")?.text);
  }
}

/** Where "send me photos" points. Set GALLERY_URL to the real gallery page. */
export function galleryUrl(): string {
  return process.env.GALLERY_URL?.trim() || "https://thefairmount.example/rooms";
}

/**
 * Answers one question from a lead mid-conversation, from the facts we hold and
 * nothing else. Photo requests get the gallery link; anything we cannot confirm
 * is handed to the team rather than guessed.
 */
export async function composeAnswer(
  cfg: IndustryConfig,
  history: { role: string; text: string }[],
  channel: CampaignChannel,
  name?: string | null,
  generate: (prompt: string) => Promise<string> = (p) => geminiJson(p, { purpose: "campaign answer", temperature: 0.6 }),
): Promise<CampaignMessage> {
  const facts = cfg.knowledge.map((f) => `- ${f.topic}: ${f.answer}`).join("\n");
  const talk = history.map((m) => `${m.role === "caller" ? "Guest" : "Us"}: ${m.text}`).join("\n");
  const prompt = [
    `You answer guest messages for ${cfg.business.name}, ${cfg.business.blurb}.`,
    `This is ${CHANNEL_LABEL[channel]}. Reply like a friendly front-desk person: short, two or three lines, no subject, at most one emoji.`,
    name ? `The guest is ${name}.` : "",
    "",
    "# Conversation",
    talk,
    "",
    "# Facts you may use (nothing else is confirmed)",
    facts,
    `- Photos: the gallery is at ${galleryUrl()} — share this link whenever they ask for photos or pictures.`,
    "",
    "# Rules",
    "- You are already mid-conversation: do not greet or use their name again unless it reads naturally. Never start with Hi/Hello.",
    "- Answer every question they asked, using only the facts. If a fact is missing, say you'll confirm it and a team member will follow up. Never invent prices, times or policies.",
    "- Never name a specific available date or time; offer to check availability.",
    "- If they say they will think or ask someone, be warm and leave the door open. No pressure.",
    '- Return ONLY JSON: {"body": "..."}',
  ]
    .filter(Boolean)
    .join("\n");
  try {
    const parsed = JSON.parse(await generate(prompt)) as CampaignMessage;
    if (!parsed.body?.trim()) throw new Error("empty");
    return { body: parsed.body.trim() };
  } catch {
    return { body: answerFromFacts(cfg, history.at(-1)?.text ?? "", { gallery: galleryUrl(), name }) };
  }
}
