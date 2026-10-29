/**
 * Plays the whole product story in a real browser, for a live demo.
 *
 *   pnpm showcase                     # the default story
 *   SCENARIO=whatsapp-lost pnpm showcase
 *
 * Needs the web server running (pnpm --filter @ghl-lk/web dev).
 *
 * Two tabs, narrated on screen (a step banner with what is happening and why,
 * and a glow on the thing being talked about):
 *   PART 1  Incoming  a website enquiry arrives -> our admin + GoHighLevel contact and opportunity
 *   PART 2  Outgoing  a campaign answers a lead on their channel -> messages in GHL, deal moves
 *
 * RECORD=1 pnpm showcase   records one continuous video of the whole run to
 * e2e/videos/. It uses a single tab (admin and GoHighLevel take turns in it) so
 * the recording is one file you can send for review.
 *
 * GoHighLevel sign-in uses GHL_LOGIN_EMAIL / GHL_LOGIN_PASSWORD from .env. If
 * GHL asks for a verification code, enter it in the window; the session is kept
 * in .playwright-profile/ so later runs skip the login.
 */
import { config } from "dotenv";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync, renameSync } from "node:fs";
import { chromium, type Locator, type Page } from "playwright";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
config({ path: resolve(root, ".env") });

const BASE = process.env.SHOWCASE_BASE ?? "http://localhost:3000";
const GHL = (process.env.GHL_APP_URL ?? "https://app.gohighlevel.com").replace(/\/$/, "");
const LOC = process.env.GHL_LOCATION_ID ?? "";
const GHL_EMAIL = process.env.GHL_LOGIN_EMAIL ?? "";
const GHL_PASSWORD = process.env.GHL_LOGIN_PASSWORD ?? "";
const RECORD = process.env.RECORD === "1";
const VIDEO_DIR = resolve(root, "e2e/videos");
const SCENARIO = process.env.SCENARIO ?? "instagram-books";
/** Seconds to hold each screen so the audience can read it. */
const HOLD = Number(process.env.SHOWCASE_HOLD ?? 8) * 1000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FIRST = ["Ayesha", "Bilal", "Sara", "Hamza", "Fatima", "Usman", "Maria", "Omar", "Zainab", "Daniel", "Emily", "Hassan"];
const LAST = ["Khan", "Ahmed", "Malik", "Qureshi", "Siddiqui", "Tariq", "Anwar", "Sheikh", "Foster", "Carter", "Raza", "Mirza"];
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)]!;

let stepNo = 0;

/**
 * The narration card: which part of the story this is, what is on screen, and
 * why it matters — written for someone watching who has never seen the system.
 */
async function scene(page: Page, part: string, title: string, detail: string) {
  stepNo++;
  console.log(`[${stepNo}] ${part} — ${title}`);
  await page
    .evaluate(
      ({ part, title, detail, n }) => {
        let el = document.getElementById("__scene");
        if (!el) {
          el = document.createElement("div");
          el.id = "__scene";
          el.style.cssText =
            "position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483647;width:min(900px,92vw);" +
            "padding:16px 22px;border-radius:14px;background:rgba(15,28,43,.96);color:#fff;" +
            "font-family:-apple-system,Segoe UI,sans-serif;box-shadow:0 10px 40px rgba(0,0,0,.45);pointer-events:none;" +
            "border-left:6px solid #f5b942";
          document.documentElement.appendChild(el);
        }
        const esc = (x: string) => x.replace(/[<&>]/g, (c) => ({ "<": "&lt;", "&": "&amp;", ">": "&gt;" })[c]!);
        el.innerHTML =
          `<div style="font:700 12px sans-serif;letter-spacing:.09em;color:#f5b942;margin-bottom:5px">${esc(part)} · STEP ${n}</div>` +
          `<div style="font:700 20px sans-serif;margin-bottom:4px">${esc(title)}</div>` +
          `<div style="font:400 15px/1.45 sans-serif;color:#d6e0ea">${esc(detail)}</div>`;
      },
      { part, title, detail, n: stepNo },
    )
    .catch(() => {});
}

/** A pulsing glow on the element being talked about. Cleared by the next call. */
async function highlight(page: Page, target: Locator) {
  await page.evaluate(() => document.querySelectorAll("[data-hl]").forEach((e) => {
    (e as HTMLElement).style.outline = "";
    (e as HTMLElement).style.boxShadow = "";
    e.removeAttribute("data-hl");
  })).catch(() => {});
  await target.first().evaluate((el) => {
    const h = el as HTMLElement;
    h.setAttribute("data-hl", "1");
    h.style.outline = "3px solid #f5b942";
    h.style.boxShadow = "0 0 0 8px rgba(245,185,66,.28)";
    h.scrollIntoView({ block: "center", behavior: "smooth" });
  }, undefined, { timeout: 4000 }).catch(() => {});
}

/** GHL pages are heavy and their markup changes; a failed flourish must not stop the show. */
async function soft(label: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (err) {
    console.log(`  (skipped: ${label} — ${String(err).split("\n")[0]})`);
  }
}

async function signInToGhl(ghl: Page) {
  const signedIn = () => /\/location\//.test(ghl.url()) && !/login|verify|otp/i.test(ghl.url());

  await ghl.goto(`${GHL}/v2/location/${LOC}/dashboard`);
  await sleep(6000);
  if (signedIn()) return;

  await soft("fill GHL login", async () => {
    await ghl.getByPlaceholder(/email/i).first().fill(GHL_EMAIL);
    await ghl.locator('input[type="password"]').first().fill(GHL_PASSWORD);
    await ghl.getByRole("button", { name: /sign in|log in/i }).first().click();
  });

  // GoHighLevel asks for a 2FA code after the password. The run stops here and
  // waits for the person at the keyboard, for as long as it takes (10 minutes).
  console.log("\n>>> GoHighLevel is asking for a verification code.");
  console.log(">>> Type the 2FA code in the browser window and press Verify. The run continues by itself.\n");
  const deadline = Date.now() + 10 * 60_000;
  while (!signedIn() && Date.now() < deadline) {
    await soft("2FA prompt", () =>
      ghl.evaluate(() => {
        let el = document.getElementById("__2fa");
        if (!el) {
          el = document.createElement("div");
          el.id = "__2fa";
          el.style.cssText =
            "position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:14px 20px;background:#f5b942;color:#14202e;" +
            "font:700 18px -apple-system,Segoe UI,sans-serif;text-align:center;pointer-events:none";
          document.documentElement.appendChild(el);
        }
        el.textContent = "Enter your GoHighLevel 2FA code here and press Verify. The demo continues automatically.";
      }),
    );
    await sleep(2000);
  }
  if (!signedIn()) throw new Error("GoHighLevel sign-in did not complete within 10 minutes.");

  console.log("Signed in to GoHighLevel. Continuing…\n");
  await sleep(2000);
  await ghl.goto(`${GHL}/v2/location/${LOC}/dashboard`);
  await sleep(5000);
}

async function main() {
  if (!LOC) throw new Error("GHL_LOCATION_ID is not set in .env");
  if (RECORD) mkdirSync(VIDEO_DIR, { recursive: true });

  const profile = resolve(root, ".playwright-profile");
  const base = {
    headless: process.env.SHOWCASE_HEADLESS === "1",
    viewport: { width: 1440, height: 900 },
    args: ["--window-size=1480,980"],
  };

  // Step 1, NOT recorded: sign in to GoHighLevel, including the 2FA code. Kept
  // out of the video so the recording never shows the login, the password being
  // typed or the verification prompt. The session is saved in the profile.
  {
    const loginCtx = await chromium.launchPersistentContext(profile, base);
    loginCtx.setDefaultTimeout(8000);
    const page = loginCtx.pages()[0] ?? (await loginCtx.newPage());
    await signInToGhl(page);
    await loginCtx.close();
  }

  // Step 2, recorded: reopen the same signed-in profile and run the show.
  const ctx = await chromium.launchPersistentContext(profile, {
    ...base,
    ...(RECORD ? { recordVideo: { dir: VIDEO_DIR, size: { width: 1440, height: 900 } } } : {}),
  });
  ctx.setDefaultTimeout(8000);
  const admin = ctx.pages()[0] ?? (await ctx.newPage());
  // One tab when recording, so there is one continuous video.
  const ghl = RECORD ? admin : await ctx.newPage();

  // ---- sign in: our admin -----------------------------------------------------
  await admin.goto(`${BASE}/admin`);
  if (await admin.getByLabel("Password").count()) {
    await admin.getByLabel("Email").fill(process.env.ADMIN_EMAIL ?? "");
    await admin.getByLabel("Password").fill(process.env.ADMIN_PASSWORD ?? "");
    await admin.getByRole("button", { name: /sign in|log in/i }).click();
  }
  await admin.waitForURL(/admin/);
  await admin.getByText("Overview").first().waitFor();

  // The saved session should still be valid. If it is not, sign in again here.
  await ghl.goto(`${GHL}/v2/location/${LOC}/dashboard`);
  await sleep(4000);
  if (!/\/location\//.test(ghl.url()) || /login|verify|otp/i.test(ghl.url())) await signInToGhl(ghl);

  const pause = (ms = HOLD) => sleep(ms);
  const api = async <T,>(path: string): Promise<T> => (await (await admin.request.get(`${BASE}/admin/api/${path}`)).json()) as T;
  type Enrol = { id: string; contactId: string; name: string | null; status: string };

  // =========================================================================
  // PART 1 — INCOMING
  // =========================================================================
  await admin.bringToFront();
  await admin.goto(`${BASE}/admin#/`);
  await scene(
    admin,
    "PART 1 · INCOMING FUNNEL",
    "One place for every enquiry",
    "Website forms, Facebook and Instagram messages, WhatsApp, chat and phone calls all arrive here. This is the team's control room.",
  );
  await pause();

  const first = pick(FIRST);
  const last = pick(LAST);
  const name = `${first} ${last}`;
  const email = `${first}.${last}${Math.floor(Math.random() * 90 + 10)}@demo.example`.toLowerCase();

  await admin.goto(`${BASE}/#enquire`);
  await sleep(1500);
  await scene(
    admin,
    "PART 1 · INCOMING FUNNEL",
    `A guest, ${name}, fills in the website form`,
    "This is the hotel's public site. The guest asks about a room for the weekend. No staff member is involved yet.",
  );
  await highlight(admin, admin.locator("#lead-form"));
  await admin.fill("#lf-name", name);
  await sleep(700);
  await admin.fill("#lf-email", email);
  await sleep(700);
  await admin.fill("#lf-phone", `+92300${Math.floor(1000000 + Math.random() * 8999999)}`);
  await sleep(700);
  await admin.selectOption("#lf-topic", "A room");
  await admin.fill("#lf-msg", "Hi, two of us this weekend. Do you have a room free, and what are the rates?");
  await pause(3000);
  await admin.getByRole("button", { name: "Send enquiry" }).click();
  await admin.getByText("Thank you,").waitFor();
  await scene(
    admin,
    "PART 1 · INCOMING FUNNEL",
    "Submitted — the system takes over",
    "In the next few seconds: the lead is saved, checked against existing guests, scored, pushed into GoHighLevel and a pipeline deal is opened.",
  );
  await pause(4000);

  await admin.goto(`${BASE}/admin#/leads`);
  await scene(
    admin,
    "PART 1 · INCOMING FUNNEL",
    "Admin → Leads: captured and scored",
    `${name} is already here with the source "Web form". Duplicates are merged, so one person is one lead however many times they write in.`,
  );
  await soft("highlight lead", () => highlight(admin, admin.getByText(name).first()));
  await pause();

  // ---- the same funnel, from every other channel ----------------------------
  const channels: { ch: string; label: string; how: string }[] = [
    { ch: "IG", label: "Instagram", how: "a direct message to the hotel's Instagram account" },
    { ch: "WhatsApp", label: "WhatsApp", how: "a WhatsApp message to the hotel's number" },
    { ch: "FB", label: "Facebook", how: "a Messenger message to the hotel's Facebook page" },
  ];
  await scene(
    admin,
    "PART 1 · INCOMING FUNNEL",
    "Now the same thing from every other channel",
    "Guests do not only use the website. We send three more enquiries, one each from Instagram, WhatsApp and Facebook, and watch them land in the same list.",
  );
  await pause();
  const arrivals: { label: string; name: string }[] = [];
  for (const c of channels) {
    const r = await admin.request.post(`${BASE}/admin/api/demo/incoming`, { data: { channel: c.ch }, headers: { origin: BASE } });
    const body = (await r.json()) as { name?: string };
    if (!body.name) continue;
    arrivals.push({ label: c.label, name: body.name });
    await scene(
      admin,
      "PART 1 · INCOMING FUNNEL",
      `${body.name} writes in on ${c.label}`,
      `A guest sends ${c.how}. The system picks it up, creates the contact in GoHighLevel and opens a deal, exactly as it did for the website form.`,
    );
    await sleep(4000);
  }
  await sleep(6000); // let the last one finish landing

  await admin.goto(`${BASE}/admin#/leads`);
  await sleep(3000);
  await scene(
    admin,
    "PART 1 · INCOMING FUNNEL",
    "Admin → Leads: four channels, one list",
    "Website form, Instagram, WhatsApp and Facebook, each tagged with its source. The Source filter narrows the list to one channel when the team needs it.",
  );
  for (const a of arrivals) {
    await soft(`highlight ${a.label}`, () => highlight(admin, admin.getByText(a.name).first()));
    await sleep(2200);
  }
  await pause();

  await ghl.bringToFront();
  await soft("GHL inbox", async () => {
    await ghl.goto(`${GHL}/v2/location/${LOC}/conversations/conversations`);
    await sleep(6000);
    await scene(
      ghl,
      "PART 1 · INCOMING FUNNEL",
      "GoHighLevel → Conversations: every channel in one inbox",
      "The same enquiries, as threads: Instagram, WhatsApp, Facebook and email side by side. Staff can answer from here without switching apps.",
    );
    await pause(HOLD + 4000);
  });

  let enrolment: Enrol | undefined;
  for (let i = 0; i < 20 && !enrolment; i++) {
    const res = await api<{ items: Enrol[] }>("campaigns");
    enrolment = res.items.find((e) => e.name === name);
    if (!enrolment) await sleep(1500);
  }

  if (enrolment) {
    await ghl.bringToFront();
    await soft("GHL contact", async () => {
      await ghl.goto(`${GHL}/v2/location/${LOC}/contacts/detail/${enrolment!.contactId}`);
      await sleep(5000);
      await scene(
        ghl,
        "PART 1 · INCOMING FUNNEL",
        "GoHighLevel → the contact was created automatically",
        "Same person, now in the CRM: tagged by source, scored, with a note of exactly what they asked. Nobody typed this in.",
      );
      await pause(HOLD + 3000);
    });
  }
  await soft("GHL opportunities", async () => {
    await ghl.goto(`${GHL}/v2/location/${LOC}/opportunities/list`);
    await sleep(5000);
    await soft("search board", async () => {
      await ghl.getByPlaceholder(/search/i).first().fill(name);
      await sleep(2500);
    });
    await scene(
      ghl,
      "PART 1 · INCOMING FUNNEL",
      `GoHighLevel → Opportunities: ${name} is in the pipeline`,
      'A deal was opened in the "New" stage the moment the enquiry arrived. This is the sales board the team works from.',
    );
    await soft("highlight deal", () => highlight(ghl, ghl.getByText(name).first()));
    await pause(HOLD + 4000);
  });

  // =========================================================================
  // PART 2 — OUTGOING
  // =========================================================================
  await admin.bringToFront();
  await admin.goto(`${BASE}/admin#/campaigns`);
  const channelWord = SCENARIO.split("-")[0]!;
  const rowName =
    ({ email: "Email", ig: "Instagram", instagram: "Instagram", fb: "Facebook", facebook: "Facebook", whatsapp: "WhatsApp", sms: "SMS" } as Record<string, string>)[channelWord] ??
    "Instagram";
  await scene(
    admin,
    "PART 2 · OUTGOING FUNNEL",
    "Every new lead gets a follow-up campaign — on their own channel",
    `Email lead → email. Instagram lead → Instagram. WhatsApp → WhatsApp. Now we play a lead who messages on ${rowName}.`,
  );
  await pause();

  const before = await api<{ items: { id: string }[] }>("campaigns");
  const known = new Set(before.items.map((e) => e.id));
  const outcomeBtn = SCENARIO.endsWith("books") ? "Books" : SCENARIO.endsWith("lost") ? "Takes info, lost" : "Asks questions";
  let clicked = false;
  await soft("click scenario", async () => {
    const btn = admin.locator(`xpath=//*[normalize-space(text())='${rowName}']/ancestor::div[1]`).first().getByRole("button", { name: outcomeBtn });
    await highlight(admin, btn);
    await sleep(1500);
    await btn.click({ timeout: 5000 });
    clicked = true;
  });
  if (!clicked) {
    await admin.request.post(`${BASE}/admin/api/demo/run`, {
      data: { id: SCENARIO.replace("instagram", "ig").replace("facebook", "fb") },
      headers: { origin: BASE },
    });
  }

  let live: Enrol | undefined;
  for (let i = 0; i < 30 && !live; i++) {
    await sleep(1500);
    const res = await api<{ items: Enrol[] }>("campaigns");
    live = res.items.find((e) => !known.has(e.id));
  }
  if (!live) throw new Error("The demo lead never appeared — is the web server running with the new code?");

  await scene(
    admin,
    "PART 2 · OUTGOING FUNNEL",
    `Campaign created for ${live.name}`,
    "A made-up guest has just messaged. The system opened a campaign and writes the first reply from what they actually asked.",
  );
  await soft("highlight campaign", () => highlight(admin, admin.getByText(live!.name ?? "").first()));
  await pause();

  const ghlThread = `${GHL}/v2/location/${LOC}/contacts/detail/${live.contactId}`;
  const explain: Record<string, [string, string]> = {
    active: ["The campaign is running", "Messages go out on the guest's channel, spaced apart like a person would. If they reply, it stops at once."],
    replied: ["The guest replied — the campaign stopped", "The deal moved to Qualified, a task was created in GoHighLevel and the team was alerted. The assistant keeps answering questions meanwhile."],
    booked: ["The guest booked", "The deal moved to Booked. The whole journey, from first message to booking, happened without anyone retyping a thing."],
    stopped: ["The guest decided not to book", "The deal was closed as Lost, with the full conversation kept for review."],
    exhausted: ["No reply after three messages", "The deal was closed as Lost automatically, so the pipeline stays honest."],
  };
  const started = Date.now();
  let status = "active";
  let round = 0;
  while (Date.now() - started < 5 * 60_000) {
    const res = await api<{ items: Enrol[] }>("campaigns");
    status = res.items.find((e) => e.id === live!.id)?.status ?? status;
    const [title, detail] = explain[status] ?? explain.active!;

    if (round % 2 === 0) {
      await admin.bringToFront();
      if (RECORD) {
        await admin.goto(`${BASE}/admin#/campaigns`);
        await sleep(2500);
      }
      await soft("open timeline", async () => {
        await admin.getByText(live!.name ?? "").first().click();
      });
      await scene(admin, "PART 2 · OUTGOING FUNNEL", `Admin → Campaigns: ${title}`, detail);
    } else {
      await ghl.bringToFront();
      await soft("reload GHL thread", async () => {
        await ghl.goto(ghlThread);
        await sleep(4500);
      });
      await scene(ghl, "PART 2 · OUTGOING FUNNEL", `GoHighLevel → the same conversation, live: ${title}`, detail);
    }
    round++;
    if (["booked", "stopped", "exhausted"].includes(status)) break;
    await sleep(18_000);
  }

  await ghl.bringToFront();
  await soft("GHL result", async () => {
    await ghl.goto(`${GHL}/v2/location/${LOC}/opportunities/list`);
    await sleep(5000);
    await soft("search board", async () => {
      await ghl.getByPlaceholder(/search/i).first().fill(live!.name ?? "");
      await sleep(2500);
    });
    const [title] = explain[status] ?? explain.active!;
    await scene(
      ghl,
      "PART 2 · OUTGOING FUNNEL",
      `GoHighLevel → Opportunities: ${live!.name} moved along the pipeline`,
      `${title}. The stage changed on its own as the guest replied — no one dragged a card.`,
    );
    await soft("highlight deal", () => highlight(ghl, ghl.getByText(live!.name ?? "").first()));
    await pause(HOLD + 5000);
  });

  await admin.bringToFront();
  await admin.goto(`${BASE}/admin#/needs-human`);
  await scene(
    admin,
    "PART 2 · OUTGOING FUNNEL",
    "Admin → Needs a human: the team is told the moment a guest replies",
    "The assistant handles the routine questions; a person is pulled in when it matters, with the whole conversation in front of them.",
  );
  await pause(HOLD + 2000);
  await admin.goto(`${BASE}/admin#/`);
  await scene(
    admin,
    "THE RESULT",
    "Capture → follow up → hand over. Nothing falls through.",
    "Every enquiry is captured, answered on its own channel, tracked in the pipeline, and handed to a person at the right moment.",
  );
  await pause(HOLD);

  const video = RECORD ? admin.video() : null;
  await ctx.close();
  if (video) {
    const out = resolve(VIDEO_DIR, `showcase-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.webm`);
    renameSync(await video.path(), out);
    console.log(`\nVideo saved: ${out}`);
  }
  console.log("\nDone.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
