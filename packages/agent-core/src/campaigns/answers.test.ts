import { describe, expect, it } from "vitest";
import { getIndustry } from "../industries/index.js";
import { answerFromFacts, firstReplyFromFacts } from "./answers.js";

const cfg = getIndustry("hotel");
const opts = { gallery: "https://example.com/rooms" };

describe("answerFromFacts", () => {
  it("answers each thing asked, from the hotel's facts", () => {
    const a = answerFromFacts(cfg, "Can you send pics of the room? And is breakfast included, plus is there parking", opts);
    expect(a).toContain("https://example.com/rooms");
    expect(a).toContain("6:30");
    expect(a).toContain("$42");
  });
  it("quotes the cancellation policy", () => {
    expect(answerFromFacts(cfg, "whats the cancellation policy? dates might move by a day", opts)).toContain("48 hours");
  });
  it("never confirms a booking itself", () => {
    const a = answerFromFacts(cfg, "perfect lets do the king room saturday, please book it", opts);
    expect(a).toMatch(/confirm availability/);
    expect(a).not.toMatch(/you're booked|confirmed/i);
  });
  it("handles pushback, thinking it over and declining", () => {
    expect(answerFromFacts(cfg, "thats pricier than i thought, any discount?", opts)).toMatch(/best price/);
    expect(answerFromFacts(cfg, "thanks, gonna talk to my friends and let u know", opts)).toMatch(/take your time/);
    expect(answerFromFacts(cfg, "its a bit out of budget so going with another place", opts)).toMatch(/Completely understand/);
  });
  it("promises to check rather than guess when it has no fact", () => {
    expect(answerFromFacts(cfg, "do you have a helipad", opts)).toMatch(/check that with the team/);
  });
});

describe("firstReplyFromFacts", () => {
  it("answers the opening question then offers to check dates", () => {
    const r = firstReplyFromFacts(cfg, "do you allow dogs? we'd bring our lab", { ...opts, name: "Bilal Foster" });
    expect(r).toContain("Hi Bilal");
    expect(r).toContain("$75");
    expect(r).toMatch(/check what's available/);
  });
});
