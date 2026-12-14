import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { handleUpdate, tick } from "../src/bot";
import { COMMAND_MENUS } from "../src/commands";
import { TelegramError } from "../src/telegram";
import { isoWeek } from "../src/time";
import {
  BOT_USERNAME,
  FakeTelegram,
  GROUP,
  anna,
  ben,
  dm,
  eralyShare,
  inGroup,
  krillionShare,
  makeCtx,
  resetDb,
  sizeItUpShare,
} from "./helpers";

// ISO week 45 of 2026: Monday 2 Nov to Sunday 8 Nov, Helsinki winter time (UTC+2). Week 46 starts on 9 Nov.
const MON = "2026-11-02";
const MON_NOON = "2026-11-02T10:00:00Z";
const TUE_0000 = "2026-11-02T22:00:30Z";
const WED_NOON = "2026-11-04T10:00:00Z";
const THU_0000 = "2026-11-04T22:00:30Z";
const SUN_NOON = "2026-11-08T10:00:00Z";
const NEXT_MON_0000 = "2026-11-08T22:00:30Z";
const NEXT_MON_0001 = "2026-11-08T22:01:30Z";
const NEXT_MON_NOON = "2026-11-09T10:00:00Z";

// Puzzle numbers for those days: Eraly #1 is 2026-10-16, Krillion #1 is 2026-07-16.
const ERALY = { "2026-11-02": 18, "2026-11-04": 20, "2026-11-08": 24 } as const;
const KRILLION = { "2026-11-02": 110, "2026-11-04": 112, "2026-11-08": 116 } as const;

let tg: FakeTelegram;

beforeEach(async () => {
  await resetDb();
  tg = new FakeTelegram();
  // The league has been running since week 45. The imitation and Mättö days for these weeks are Sundays, when
  // these tests don't run the minute job.
  await env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES ('bot_username', ?), ('bot_id', '999'), ('command_menus', ?), ('group_chat_id', ?),
     ('league_since', '2026-11-02'),
     ('imitation_week:2026-11-02', '2026-11-08'), ('matto_week:2026-11-02', '2026-11-08'),
     ('imitation_week:2026-11-09', '2026-11-15'), ('matto_week:2026-11-09', '2026-11-15')`,
  )
    .bind(BOT_USERNAME, COMMAND_MENUS, String(GROUP))
    .run();
});

function groupTexts(): string[] {
  return tg.sentTo(GROUP).map((c) => c.params.text as string);
}

function allThree(day: keyof typeof ERALY, eraly: number, krillion: number, sizeItUp: number): string {
  return [eralyShare(ERALY[day], eraly), krillionShare(KRILLION[day], krillion), sizeItUpShare(sizeItUp)].join("\n\n");
}

describe("ISO week numbers", () => {
  it("follow ISO 8601, across the turn of the year too", () => {
    expect(isoWeek("2026-12-14")).toBe(51);
    expect(isoWeek("2026-12-20")).toBe(51);
    expect(isoWeek("2026-11-02")).toBe(45);
    expect(isoWeek("2025-12-29")).toBe(1); // Monday of 2026's first week
    expect(isoWeek("2026-01-01")).toBe(1);
    expect(isoWeek("2027-01-01")).toBe(53); // 2026 has 53 weeks
    expect(isoWeek("2027-01-04")).toBe(1);
  });
});

describe("a weekly league season", () => {
  it("starts with the week of its first run", async () => {
    await env.DB.prepare("DELETE FROM settings WHERE key = 'league_since'").run();
    await tick(makeCtx(tg, WED_NOON));
    const since = await env.DB.prepare("SELECT value FROM settings WHERE key = 'league_since'").first();
    expect(since).toEqual({ value: "2026-11-02" });
  });

  it("adds up the week's days, so showing up beats one big day, and crowns the champion on Sunday night", async () => {
    // Monday: Anna plays everything and wins the day; Ben only plays Eraly.
    await handleUpdate(makeCtx(tg, MON_NOON), dm(anna, allThree(MON, 640, 540, 402)));
    await handleUpdate(makeCtx(tg, MON_NOON), dm(ben, eralyShare(ERALY[MON], 500)));
    await tick(makeCtx(tg, TUE_0000));
    const monday = groupTexts().find((t) => t.startsWith("🏁"))!;
    // Anna 91.4 + 77.1 + 80.4 = 249.0; Ben 71.4.
    expect(monday).toContain(
      "📅 <b>Viikkoliiga</b> · viikko 45\n🥇 Anna · 249.0\n🥈 Ben · 71.4 · −177.6\nJäljellä 6 päivää, eli enintään 1800 pistettä kullekin.",
    );

    // Wednesday: Ben plays all three. Mid-day, /viikko already counts his results so far.
    await handleUpdate(makeCtx(tg, WED_NOON), dm(ben, allThree("2026-11-04", 600, 600, 450)));
    await handleUpdate(makeCtx(tg, WED_NOON), inGroup(anna, "/viikko"));
    const midweek = tg.lastTextTo(GROUP);
    // Ben 71.4 + (85.7 + 85.7 + 90.0 = 261.4) = 332.8.
    expect(midweek).toContain("📅 <b>Viikkoliiga · viikko 45</b>\n2026-11-02 – 2026-11-08 · kausi päättyy sunnuntaina keskiyöllä");
    expect(midweek).toContain("🥇 Ben · 332.8 · 2 pv\n🥈 Anna · 249.0 · 1 pv · −83.8");
    expect(midweek).toContain("Jäljellä 5 päivää, eli enintään 1500 pistettä kullekin.");
    expect(midweek).toContain("<i>Mukana tämän päivän tähänastiset tulokset.</i>");
    await tick(makeCtx(tg, THU_0000));

    // Sunday night: the season closes after the last podium, once.
    tg.clear();
    await tick(makeCtx(tg, NEXT_MON_0000));
    expect(groupTexts()).toEqual([
      [
        "🏆 <b>Viikkoliiga · viikko 45 päättyi</b>",
        "2026-11-02 – 2026-11-08",
        "",
        "🥇 Ben · 332.8 · 2 pv · 1 päivävoitto",
        "🥈 Anna · 249.0 · 1 pv · 1 päivävoitto · −83.8",
        "",
        "Viikon mestari: <b>Ben</b> 🎉",
        "Uusi kausi alkoi, ja kaikki aloittavat nollasta. Tilanne: /viikko",
      ].join("\n"),
    ]);
    await tick(makeCtx(tg, NEXT_MON_0001));
    expect(groupTexts()).toHaveLength(1);

    // The title is kept for good.
    await handleUpdate(makeCtx(tg, NEXT_MON_NOON), inGroup(anna, "/leaderboard"));
    expect(tg.lastTextTo(GROUP)).toContain(
      "<b>📅 Viikkoliiga</b> <i>(kausien sijoitukset · kausia)</i>\n1. Ben  🥇1 🥈0 🥉0 · 1\n2. Anna  🥇0 🥈1 🥉0 · 1",
    );
    await handleUpdate(makeCtx(tg, NEXT_MON_NOON), dm(ben, "/me"));
    expect(tg.lastTextTo(ben.id)).toContain("<b>📅 Viikkoliiga</b>: 🥇1 🥈0 🥉0 · paras kausi 332.8 p · 1 kausi");

    // And the new season starts from zero.
    await handleUpdate(makeCtx(tg, NEXT_MON_NOON), dm(anna, "/liiga"));
    const fresh = tg.lastTextTo(anna.id);
    expect(fresh).toContain("📅 <b>Viikkoliiga · viikko 46</b>\n2026-11-09 – 2026-11-15");
    expect(fresh).toContain("🥇 Anna · 0.0 · 0 pv\n🥇 Ben · 0.0 · 0 pv");
    expect(fresh).toContain("Jäljellä 7 päivää, eli enintään 2100 pistettä kullekin.");
    expect(fresh).toContain("Viime viikon mestari: <b>Ben</b>");
  });

  it("posts Sunday's podium first, without the table, then the season's end", async () => {
    await handleUpdate(makeCtx(tg, SUN_NOON), dm(anna, allThree("2026-11-08", 640, 540, 402)));
    tg.clear();
    await tick(makeCtx(tg, NEXT_MON_0000));
    const texts = groupTexts();
    expect(texts.map((t) => t.split("\n")[0])).toEqual(["🏁 <b>Results · 2026-11-08</b>", "🏆 <b>Viikkoliiga · viikko 45 päättyi</b>"]);
    expect(texts[0]).not.toContain("Viikkoliiga");
  });

  it("waits for Sunday's podium if it couldn't be posted", async () => {
    await handleUpdate(makeCtx(tg, SUN_NOON), dm(anna, allThree("2026-11-08", 640, 540, 402)));
    tg.clear();
    tg.fail("sendMessage", new TelegramError("sendMessage", 502, "Bad Gateway"), (p) => p.chat_id === GROUP);
    await tick(makeCtx(tg, NEXT_MON_0000));
    expect(groupTexts().some((t) => t.includes("päättyi"))).toBe(false);
    await tick(makeCtx(tg, NEXT_MON_0001));
    expect(groupTexts().filter((t) => t.includes("päättyi"))).toHaveLength(1);
  });

  it("works out seasons from before the league quietly, so the history is there without a flood of posts", async () => {
    // The group first saw the league in week 46; week 45 was played before it existed.
    await env.DB.prepare("UPDATE settings SET value = '2026-11-09' WHERE key = 'league_since'").run();
    await handleUpdate(makeCtx(tg, MON_NOON), dm(anna, allThree(MON, 640, 540, 402)));
    await tick(makeCtx(tg, TUE_0000));
    tg.clear();
    await tick(makeCtx(tg, NEXT_MON_0000));
    expect(groupTexts()).toEqual([]);
    const season = await env.DB.prepare("SELECT day, rank, value FROM placements WHERE category = 'league'").all();
    expect(season.results).toEqual([{ day: "2026-11-02", rank: 1, value: 249 }]);
  });
});
