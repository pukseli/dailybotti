import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { handleUpdate, tick } from "../src/bot";
import { COMMAND_MENUS } from "../src/commands";
import { drawDoubleDays } from "../src/league";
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
     ('league_double_days:2026-11-02', '{}'), ('league_double_days:2026-11-09', '{}'),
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
        "",
        "📅 <b>Uusi kausi alkoi · viikko 46</b> (2026-11-09 – 2026-11-15)",
        "Kaikki aloittavat nollasta. Jokaiselle pelille on arvottu viikolle yksi salainen tuplapistepäivä (2× vain viikkoliigapisteisiin), joka ilmoitetaan pelipäivänä! Tilanne: /viikko",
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

describe("weekly league double-point days", () => {
  const MON_0659 = "2026-11-02T04:59:30Z"; // 06:59 Helsinki (UTC+2)
  const MON_0700 = "2026-11-02T05:00:30Z"; // 07:00 Helsinki
  const MON_0701 = "2026-11-02T05:01:30Z"; // 07:01 Helsinki
  const WED_0700 = "2026-11-04T05:00:30Z"; // 07:00 Helsinki

  it("drawDoubleDays picks distinct days per game within Mon–Sun, or today–Sun when drawn mid-week", () => {
    for (const r of [() => 0, () => 0.999]) {
      const fromMonday = drawDoubleDays("2026-11-02", "2026-11-02", r);
      const days = Object.values(fromMonday);
      expect(new Set(days).size).toBe(3);
      for (const d of days) expect(d).toMatch(/^2026-11-0[2-8]$/);
    }

    for (let i = 0; i < 50; i++) {
      const fromMonday = drawDoubleDays("2026-11-02", "2026-11-02");
      const days = Object.values(fromMonday);
      expect(new Set(days).size).toBe(3);
      for (const d of days) expect(d).toMatch(/^2026-11-0[2-8]$/);

      const fromWednesday = drawDoubleDays("2026-11-02", "2026-11-04");
      const midDays = Object.values(fromWednesday);
      expect(new Set(midDays).size).toBe(3);
      for (const d of midDays) expect(d).toMatch(/^2026-11-0[4-8]$/);
    }

    // Fewer remaining days than games (Sunday): wraps gracefully without crashing.
    const onSunday = drawDoubleDays("2026-11-02", "2026-11-08", () => 0);
    expect(onSunday).toEqual({
      eraly: "2026-11-08",
      krillion: "2026-11-08",
      sizeitup: "2026-11-08",
    });
  });

  it("auto-draws double-point days once on the first tick of the week", async () => {
    await env.DB.prepare("DELETE FROM settings WHERE key = 'league_double_days:2026-11-02'").run();
    await tick(makeCtx(tg, MON_NOON));
    const first = await env.DB.prepare("SELECT value FROM settings WHERE key = 'league_double_days:2026-11-02'").first<{ value: string }>();
    expect(first).not.toBeNull();
    const parsed = JSON.parse(first!.value) as Record<string, string>;
    for (const game of ["eraly", "krillion", "sizeitup"]) {
      expect(parsed[game]).toMatch(/^2026-11-0[2-8]$/);
    }
    expect(new Set(Object.values(parsed)).size).toBe(3);

    await tick(makeCtx(tg, WED_NOON));
    const second = await env.DB.prepare("SELECT value FROM settings WHERE key = 'league_double_days:2026-11-02'").first<{ value: string }>();
    expect(second?.value).toBe(first!.value);
  });

  it("announces double-point days once at 07:00, retries on failure, skips closed days, and handles 1, 2 or 3 games", async () => {
    await env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'league_double_days:2026-11-02'")
      .bind(JSON.stringify({ eraly: "2026-11-02", krillion: "2026-11-04", sizeitup: "2026-11-04" }))
      .run();

    // Before 07:00: silent.
    await tick(makeCtx(tg, MON_0659));
    expect(groupTexts()).toEqual([]);

    // 07:00 failure: claim is released so next minute retries.
    tg.fail("sendMessage", new TelegramError("sendMessage", 502, "Bad Gateway"), (p) => p.chat_id === GROUP);
    await tick(makeCtx(tg, MON_0700));
    const afterFail = await env.DB.prepare("SELECT value FROM settings WHERE key = 'league_double_announced:2026-11-02'").first();
    expect(afterFail).toBeNull();
    tg.clear();

    // 07:01 retry succeeds once (1 game).
    await tick(makeCtx(tg, MON_0701));
    expect(groupTexts()).toEqual([
      [
        "⚡ <b>Viikkoliigan tuplapistepäivä!</b> (2026-11-02)",
        "",
        "Tänään pelistä <b>Eraly</b> saa <b>2× pisteet</b> viikkoliigaan!",
        "<i>Tuplapisteet vaikuttavat vain viikkoliigapisteisiin, eivät muihin tilastoihin.</i>",
      ].join("\n"),
    ]);

    // Subsequent tick does not repeat.
    await tick(makeCtx(tg, MON_NOON));
    expect(groupTexts()).toHaveLength(1);

    // Wednesday (2 games on the same day).
    tg.clear();
    await tick(makeCtx(tg, WED_0700));
    expect(groupTexts()).toEqual([
      [
        "⚡ <b>Viikkoliigan tuplapistepäivä!</b> (2026-11-04)",
        "",
        "Tänään peleistä <b>Krillion ja Size It Up</b> saa <b>2× pisteet</b> viikkoliigaan!",
        "<i>Tuplapisteet vaikuttavat vain viikkoliigapisteisiin, eivät muihin tilastoihin.</i>",
      ].join("\n"),
    ]);

    // All 3 games on the same day (Sunday).
    await env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'league_double_days:2026-11-09'")
      .bind(JSON.stringify({ eraly: "2026-11-09", krillion: "2026-11-09", sizeitup: "2026-11-09" }))
      .run();
    await env.DB.prepare("INSERT INTO days (day, finalized_at) VALUES ('2026-11-09', '2026-11-09T04:00:00Z')").run();
    tg.clear();
    await tick(makeCtx(tg, "2026-11-09T05:00:30Z"));
    expect(groupTexts()).toEqual([]); // already finalized day is skipped

    // Unfinalized day with all 3 games announces properly.
    await env.DB.prepare("DELETE FROM days WHERE day = '2026-11-09'").run();
    await tick(makeCtx(tg, "2026-11-09T05:01:30Z"));
    expect(groupTexts()).toEqual([
      [
        "⚡ <b>Viikkoliigan tuplapistepäivä!</b> (2026-11-09)",
        "",
        "Tänään peleistä <b>Eraly, Krillion ja Size It Up</b> saa <b>2× pisteet</b> viikkoliigaan!",
        "<i>Tuplapisteet vaikuttavat vain viikkoliigapisteisiin, eivät muihin tilastoihin.</i>",
      ].join("\n"),
    ]);
  });

  it("shows double-point games on the live board only on their day and never leaks future dates", async () => {
    await env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'league_double_days:2026-11-02'")
      .bind(JSON.stringify({ eraly: "2026-11-02", krillion: "2026-11-04", sizeitup: "2026-11-07" }))
      .run();

    // Monday: Eraly is doubled; future dates (2026-11-04, 2026-11-07) must NOT be leaked.
    await handleUpdate(makeCtx(tg, MON_NOON), dm(anna, eralyShare(ERALY[MON], 500)));
    await handleUpdate(makeCtx(tg, MON_NOON), inGroup(anna, "/today"));
    const monBoard = tg.lastTextTo(GROUP);
    expect(monBoard).toContain("Eraly #18 (⚡2×) · Krillion #110 · Size It Up");
    expect(monBoard).toContain("⚡ <i>Viikkoliigan tuplapisteet tänään: Eraly</i>");
    expect(monBoard).not.toContain("2026-11-04");
    expect(monBoard).not.toContain("2026-11-07");

    await handleUpdate(makeCtx(tg, MON_NOON), inGroup(anna, "/viikko"));
    const monLeague = tg.lastTextTo(GROUP);
    expect(monLeague).toContain("⚡ <b>Tänään 2× viikkoliigapisteet:</b> Eraly");
    expect(monLeague).not.toContain("2026-11-04");
    expect(monLeague).not.toContain("2026-11-07");

    // Tuesday (no double games): board omits the banner and markers.
    await handleUpdate(makeCtx(tg, "2026-11-03T10:00:00Z"), dm(anna, eralyShare(19, 500)));
    await handleUpdate(makeCtx(tg, "2026-11-03T10:00:00Z"), inGroup(anna, "/today"));
    const tueBoard = tg.lastTextTo(GROUP);
    expect(tueBoard).not.toContain("⚡2×");
    expect(tueBoard).not.toContain("tuplapisteet tänään");
  });

  it("doubles only weekly league points, keeps all other stats untouched, and handles skipped games", async () => {
    // Monday: Eraly 2×. Wednesday: Krillion & Size It Up 2×.
    await env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'league_double_days:2026-11-02'")
      .bind(JSON.stringify({ eraly: "2026-11-02", krillion: "2026-11-04", sizeitup: "2026-11-04" }))
      .run();

    // Monday: Anna plays all three (Eraly 640 -> 91.4, Krillion 540 -> 77.1, Size It Up 402 -> 80.4 => base 249.0; bonus 91.4 => league 340.4).
    // Ben plays only Eraly (500 -> 71.4; bonus 71.4 => league 142.8).
    await handleUpdate(makeCtx(tg, MON_NOON), dm(anna, allThree(MON, 640, 540, 402)));
    await handleUpdate(makeCtx(tg, MON_NOON), dm(ben, eralyShare(ERALY[MON], 500)));

    await handleUpdate(makeCtx(tg, MON_NOON), inGroup(anna, "/viikko"));
    const monMid = tg.lastTextTo(GROUP);
    expect(monMid).toContain("🥇 Anna · 340.4 · 1 pv");
    expect(monMid).toContain("🥈 Ben · 142.8 · 1 pv · −197.6");
    expect(monMid).toContain("Jäljellä 7 päivää, eli enintään 2400 pistettä kullekin (sis. 3 tuplapistepeliä).");

    await tick(makeCtx(tg, TUE_0000));
    const monPodium = groupTexts().find((t) => t.startsWith("🏁"))!;
    // Daily podium keeps normal (un-doubled) overall scores!
    expect(monPodium).toContain("🥇 Anna · 249.0");
    expect(monPodium).toContain("🥈 Ben · 71.4 · 1/3 games");
    // League block underneath shows doubled totals and remaining doubles.
    expect(monPodium).toContain(
      "📅 <b>Viikkoliiga</b> · viikko 45\n⚡ Tänään 2× viikkoliigapisteet: Eraly\n🥇 Anna · 340.4\n🥈 Ben · 142.8 · −197.6\nJäljellä 6 päivää, eli enintään 2000 pistettä kullekin (sis. 2 tuplapistepeliä).",
    );

    // Wednesday: Ben plays all three (600/700=85.7, 600/700=85.7, 450/500=90.0 => base 261.4; bonus 85.7+90.0=175.7 => league day 437.1 => total 579.9).
    // Anna skips Krillion & Size It Up and only plays Eraly (350/700=50.0 => base 50.0; bonus 0 => total 390.4).
    await handleUpdate(makeCtx(tg, WED_NOON), dm(ben, allThree("2026-11-04", 600, 600, 450)));
    await handleUpdate(makeCtx(tg, WED_NOON), dm(anna, eralyShare(ERALY["2026-11-04"], 350)));

    await handleUpdate(makeCtx(tg, WED_NOON), inGroup(anna, "/viikko"));
    const wedMid = tg.lastTextTo(GROUP);
    expect(wedMid).toContain("⚡ <b>Tänään 2× viikkoliigapisteet:</b> Krillion ja Size It Up");
    expect(wedMid).toContain("🥇 Ben · 579.9 · 2 pv");
    expect(wedMid).toContain("🥈 Anna · 390.4 · 2 pv · −189.5");
    expect(wedMid).toContain("<i>Viikon pelatut tuplapistepelit: Eraly (2026-11-02).</i>");
    expect(wedMid).toContain("Jäljellä 5 päivää, eli enintään 1700 pistettä kullekin (sis. 2 tuplapistepeliä).");

    await tick(makeCtx(tg, THU_0000));
    const wedPodium = groupTexts().filter((t) => t.startsWith("🏁")).pop()!;
    expect(wedPodium).toContain("🥇 Ben · 261.4");
    expect(wedPodium).toContain("🥈 Anna · 50.0 · 1/3 games");
    expect(wedPodium).toContain("Jäljellä 4 päivää, eli enintään 1200 pistettä kullekin.");

    // Close the season.
    tg.clear();
    await tick(makeCtx(tg, NEXT_MON_0000));
    expect(groupTexts()[0]).toContain("🥇 Ben · 579.9 · 2 pv · 1 päivävoitto");
    expect(groupTexts()[0]).toContain("🥈 Anna · 390.4 · 2 pv · 1 päivävoitto · −189.5");

    // Verify placements: overall & individual games are untouched; league has doubled totals.
    const overallRows = await env.DB.prepare(
      "SELECT day, player_id, value FROM placements WHERE category = 'overall' ORDER BY day, player_id",
    ).all();
    expect(overallRows.results).toEqual([
      { day: "2026-11-02", player_id: anna.id, value: 249 },
      { day: "2026-11-02", player_id: ben.id, value: 71.4 },
      { day: "2026-11-04", player_id: anna.id, value: 50 },
      { day: "2026-11-04", player_id: ben.id, value: 261.4 },
    ]);
    const leagueRows = await env.DB.prepare(
      "SELECT day, player_id, rank, value FROM placements WHERE category = 'league' ORDER BY rank",
    ).all();
    expect(leagueRows.results).toEqual([
      { day: "2026-11-02", player_id: ben.id, rank: 1, value: 579.9 },
      { day: "2026-11-02", player_id: anna.id, rank: 2, value: 390.4 },
    ]);

    // Verify /leaderboard and /me show un-doubled overall averages and bests.
    await handleUpdate(makeCtx(tg, NEXT_MON_NOON), inGroup(anna, "/leaderboard"));
    const lb = tg.lastTextTo(GROUP);
    // Ben overall avg = (71.4 + 261.4) / 2 = 166.4; Anna overall avg = (249.0 + 50.0) / 2 = 149.5
    expect(lb).toContain("1. Ben  🥇1 🥈1 🥉0 · 166.4 · 2");
    expect(lb).toContain("2. Anna  🥇1 🥈1 🥉0 · 149.5 · 2");
    expect(lb).toContain("1. Ben  🥇1 🥈0 🥉0 · 1");

    await handleUpdate(makeCtx(tg, NEXT_MON_NOON), dm(ben, "/me"));
    const me = tg.lastTextTo(ben.id);
    expect(me).toContain("<b>Overall</b>: 🥇1 🥈1 🥉0 · avg 166.4 · best 261.4");
    expect(me).toContain("<b>📅 Viikkoliiga</b>: 🥇1 🥈0 🥉0 · paras kausi 579.9 p · 1 kausi");
  });

  it("applies no double-point bonus for historical seasons without a schedule", async () => {
    await env.DB.prepare("DELETE FROM settings WHERE key = 'league_double_days:2026-11-02'").run();
    await env.DB.prepare("UPDATE settings SET value = '2026-11-09' WHERE key = 'league_since'").run();
    await handleUpdate(makeCtx(tg, MON_NOON), dm(anna, allThree(MON, 640, 540, 402)));
    await tick(makeCtx(tg, TUE_0000));
    tg.clear();
    await tick(makeCtx(tg, NEXT_MON_0000));
    const season = await env.DB.prepare("SELECT day, rank, value FROM placements WHERE category = 'league'").all();
    expect(season.results).toEqual([{ day: "2026-11-02", rank: 1, value: 249 }]);
  });
});
