import type { IndustryConfig } from "../industries/types.js";

/**
 * Answers a guest's message from the hotel's own facts, with no model involved.
 *
 * This is what the assistant falls back to when the language model is busy or
 * out of quota, so a conversation never stalls on an outage and never invents
 * anything: every sentence below is either a stored fact or a promise to check.
 */

interface Topic {
  /** Matches the guest's words. */
  re: RegExp;
  /** A knowledge-base topic to quote, or a fixed reply. */
  fact?: RegExp;
  say?: (gallery: string) => string;
}

const TOPICS: Topic[] = [
  { re: /\b(photos?|pics?|pictures?|images?|gallery|see the room)\b/i, say: (g) => `You can see photos of the rooms here: ${g}` },
  { re: /\b(rates?|price|cost|how much|per night|nightly|budget)\b/i, fact: /room types/i },
  { re: /\bbreakfast\b/i, fact: /^breakfast/i },
  { re: /\bpark(ing)?\b|\bcar\b|driving/i, fact: /parking/i },
  { re: /\b(dogs?|pets?|puppy|lab|cats?)\b/i, fact: /pets/i },
  { re: /\bcancel|refund|dates?.*(move|shift|change)|change.*dates?/i, fact: /cancellation policy for rooms/i },
  { re: /late check.?out/i, fact: /late check-out/i },
  { re: /\b(early|check.?in|check.?out|arriv|land)/i, fact: /check-in and check-out/i },
  { re: /\bpool\b|swim/i, fact: /^pool/i },
  { re: /wi.?fi|internet/i, fact: /wifi/i },
  { re: /airport|shuttle|flight/i, fact: /airport shuttle/i },
  { re: /\b(events?|party|birthday|group|terrace|meeting|people|guests? for)\b/i, fact: /event space/i },
  { re: /\bwhere\b|located|address|how far|distance|walk/i, fact: /where the hotel is/i },
  { re: /\bgym|fitness|workout/i, fact: /gym/i },
  { re: /\bsmok/i, fact: /smoking/i },
  { re: /room service/i, fact: /room service/i },
  { re: /\b(wheelchair|accessib|ada)\b/i, fact: /accessibility/i },
  { re: /\b(crib|baby|rollaway|extra bed)\b/i, fact: /extra beds/i },
  { re: /\b(dinner|lunch|restaurant|halcyon|bar)\b/i, fact: /restaurant hours/i },
  { re: /dress code/i, fact: /dress code/i },
];

const BOOK = /\b(book it|go ahead|let'?s (do|go with)|reserve|please book|we'?ll take|i'?ll take|hold (one|a room))\b/i;
const THINK = /\b(think about|talk (it )?over|talk to|check with|let (you|u) know|get back to you|discuss|confirm with)\b/i;
const DECLINE = /\b(another (hotel|place)|going (with|elsewhere)|elsewhere|out of (our |my )?budget|over budget|pass on)\b/i;
const PUSHBACK = /\b(discount|cheaper|better rate|more than|pricier|steeper|expensive|too much)\b/i;

export function answerFromFacts(
  cfg: IndustryConfig,
  text: string,
  opts: { gallery: string; name?: string | null; known?: string },
): string {
  const t = text.trim();
  const biz = cfg.business.name;

  if (DECLINE.test(t)) {
    return `Completely understand, and thank you for taking the time to look at ${biz}. If your plans change we'd love to host you.`;
  }
  if (BOOK.test(t)) {
    return `Wonderful. I'll start setting that up now. A team member will confirm availability and send your booking details shortly, so nothing is held until you hear from us.`;
  }
  if (THINK.test(t)) {
    return `Of course, take your time. Your enquiry stays open here, and if you'd like me to check availability for specific dates, just say the word.`;
  }

  const parts: string[] = [];
  for (const topic of TOPICS) {
    if (!topic.re.test(t)) continue;
    if (topic.say) {
      parts.push(topic.say(opts.gallery));
    } else if (topic.fact) {
      const fact = cfg.knowledge.find((f) => topic.fact!.test(f.topic));
      if (fact) parts.push(fact.answer);
    }
    if (parts.length >= 3) break;
  }

  if (PUSHBACK.test(t)) {
    parts.push(
      `Rates move with the date, so I'd be glad to check the best price for your exact dates, and a team member can look at package options such as breakfast included.`,
    );
  }

  if (!parts.length) {
    return `Good question. Let me check that with the team and come straight back to you.`;
  }
  // One short paragraph per thing asked, so a link never runs into the next sentence.
  return parts.join("\n\n");
}

/** The first reply to an enquiry: answer what they asked, then offer to check dates. */
export function firstReplyFromFacts(
  cfg: IndustryConfig,
  firstMessage: string | undefined,
  opts: { gallery: string; name?: string | null },
): string {
  const first = opts.name?.split(" ")[0];
  const hi = first ? `Hi ${first}, thanks for getting in touch with ${cfg.business.name}.` : `Thanks for getting in touch with ${cfg.business.name}.`;
  const body = firstMessage ? answerFromFacts(cfg, firstMessage, opts) : "";
  const answered = body && !body.startsWith("Good question");
  return `${hi} ${answered ? `${body} ` : ""}Would you like me to check what's available for your dates?`;
}
