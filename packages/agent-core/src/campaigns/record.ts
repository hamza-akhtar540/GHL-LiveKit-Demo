import type { GhlClient } from "../ghl/client.js";
import { paths } from "../ghl/endpoints.js";
import type { CampaignChannel } from "./store.js";

/**
 * Writes a message into a contact's GoHighLevel thread WITHOUT delivering it.
 *
 * This is what lets a demo lead on WhatsApp or Instagram show up in GHL's
 * Conversations tab with a real thread, when no WhatsApp number or Instagram id
 * exists to send to. Verified against the account: the endpoint accepts SMS,
 * WhatsApp, IG, FB and Email in either direction with no provider id.
 */
export async function recordMessage(
  client: GhlClient,
  input: {
    channel: CampaignChannel;
    contactId: string;
    direction: "inbound" | "outbound";
    body: string;
    subject?: string;
    emailFrom?: string;
    emailTo?: string;
  },
): Promise<{ messageId?: string; conversationId?: string }> {
  const email =
    input.channel === "Email"
      ? {
          subject: input.subject ?? "(no subject)",
          html: `<p>${input.body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>")}</p>`,
          emailFrom: input.emailFrom,
          emailTo: input.emailTo,
        }
      : {};
  return client.request(paths.recordMessage(), {
    method: "POST",
    body: {
      type: input.channel,
      contactId: input.contactId,
      direction: input.direction,
      message: input.body,
      ...email,
    },
    maxAttempts: 1,
  });
}
