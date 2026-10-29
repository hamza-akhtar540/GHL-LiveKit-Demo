import type { Lead } from "../leads/types.js";
import type { CampaignChannel } from "./store.js";

/**
 * The channel a lead is answered on: the one they used. Someone who DM'd on
 * Instagram gets an Instagram message, not an email they never asked for.
 *
 * Returns null when there is nothing to reach them on, in which case no
 * campaign starts.
 */
export function pickChannel(
  lead: Pick<Lead, "source" | "email" | "phone">,
  opts: { smsAvailable: boolean } = { smsAvailable: false },
): CampaignChannel | null {
  switch (lead.source) {
    case "instagram_dm":
      return "IG";
    case "facebook_dm":
      return "FB";
    case "whatsapp":
      if (lead.phone) return "WhatsApp";
      break;
  }
  if (lead.email) return "Email";
  if (lead.phone && opts.smsAvailable) return "SMS";
  return null;
}

export const CHANNEL_LABEL: Record<CampaignChannel, string> = {
  Email: "Email",
  SMS: "SMS",
  WhatsApp: "WhatsApp",
  IG: "Instagram",
  FB: "Facebook",
};
