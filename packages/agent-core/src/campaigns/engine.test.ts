import { describe, expect, it, vi } from "vitest";
import { getIndustry } from "../industries/index.js";
import { pickChannel } from "./channel.js";
import { CampaignEngine } from "./engine.js";
import { MemoryCampaignStore } from "./store.js";

const cfg = getIndustry("hotel");

describe("pickChannel", () => {
  it("answers on the channel the lead used", () => {
    expect(pickChannel({ source: "instagram_dm" })).toBe("IG");
    expect(pickChannel({ source: "facebook_dm" })).toBe("FB");
    expect(pickChannel({ source: "whatsapp", phone: "+923001234567" })).toBe("WhatsApp");
    expect(pickChannel({ source: "web_form", email: "a@b.co", phone: "+923001234567" })).toBe("Email");
  });
  it("texts a phone-only lead only when SMS works", () => {
    expect(pickChannel({ source: "manual", phone: "+923001234567" }, { smsAvailable: true })).toBe("SMS");
    expect(pickChannel({ source: "manual", phone: "+923001234567" }, { smsAvailable: false })).toBeNull();
  });
});

function setup() {
  const store = new MemoryCampaignStore();
  const conversations = {
    recent: async () => [],
    get: async () => null,
    append: async () => {},
    update: async () => {},
    open: async () => ({}),
  } as never;
  const crm = {
    addTags: vi.fn(async () => true),
    addNote: vi.fn(async () => true),
    moveToStage: vi.fn(async () => true),
    flagForHuman: vi.fn(async () => true),
  };
  const client = { request: vi.fn(async () => ({ messageId: "m1" })), get: vi.fn(async () => ({})), env: { locationId: "loc" } };
  const engine = new CampaignEngine({
    store,
    crm: crm as never,
    cfg,
    conversations,
    client: client as never,
    compose: async () => ({ body: "Hello there" }),
  });
  return { store, crm, client, engine, conversations };
}

const lead = { source: "instagram_dm" as const, fullName: "Ayesha Khan", phone: "+923001234567" };

describe("CampaignEngine", () => {
  it("records three messages for a simulated lead, then closes the deal as lost", async () => {
    const { engine, store, crm } = setup();
    const e = await engine.enrol({ lead, leadId: "l1", contactId: "c1", opportunityId: "o1", simulated: true, fast: true });
    expect(e?.channel).toBe("IG");

    for (let i = 0; i < 3; i++) {
      expect(await engine.advance(e!.id)).toBe(true);
      await store.update(e!.id, { nextAt: new Date(0).toISOString() });
    }
    expect((await store.steps(e!.id)).map((s) => s.status)).toEqual(["recorded", "recorded", "recorded"]);

    await engine.advance(e!.id);
    expect((await store.get(e!.id))?.status).toBe("exhausted");
    expect(crm.moveToStage).toHaveBeenCalledWith("o1", "lost");
  });

  it("a reply stops the campaign, moves the deal and alerts a person", async () => {
    const { engine, store, crm } = setup();
    const e = await engine.enrol({ lead, leadId: "l2", contactId: "c2", opportunityId: "o2", simulated: true });
    await engine.advance(e!.id);
    expect(await engine.handleReply(e!.id, "Yes please")).toBe(true);

    expect((await store.get(e!.id))?.status).toBe("replied");
    expect(crm.moveToStage).toHaveBeenCalledWith("o2", "qualified");
    expect(crm.flagForHuman).toHaveBeenCalledTimes(1);
    // Nothing further goes out once they have answered.
    expect(await engine.advance(e!.id)).toBe(false);
  });

  it("does not start a second campaign for a contact already in one", async () => {
    const { engine } = setup();
    await engine.enrol({ lead, leadId: "l3", contactId: "c3" });
    expect(await engine.enrol({ lead, leadId: "l3b", contactId: "c3" })).toBeNull();
  });

  it("holds real sends while autosend is not on", async () => {
    delete process.env.LEAD_AUTOSEND;
    const { engine, store, client } = setup();
    const e = await engine.enrol({ lead, leadId: "l4", contactId: "c4" });
    await engine.advance(e!.id);
    expect((await store.steps(e!.id))[0]?.status).toBe("held");
    expect(client.request).not.toHaveBeenCalled();
  });
});
