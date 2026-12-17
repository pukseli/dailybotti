import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { handleUpdate } from "../src/bot";
import { insertResult } from "../src/db";
import { computeTheoreticalGameRow } from "../src/scoring";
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
} from "./helpers";

const FRI_NOON = "2026-10-23T09:00:00Z";

describe("computeTheoreticalGameRow", () => {
  it("combines best rounds across multiple days for Eraly, Krillion (with FE0F), and Size It Up", () => {
    const eralyRow = computeTheoreticalGameRow("eraly", [
      {
        game: "eraly",
        day: "2026-10-18",
        puzzle: 3,
        rounds_json: JSON.stringify(["🟨", "💤", "🟩", "🟥", "🟧", "🟦", "💤"]),
      },
      {
        game: "eraly",
        day: "2026-10-20",
        puzzle: 5,
        rounds_json: JSON.stringify(["🟩", "🟨", "🟦", "🟨", "💤", "🟩", "🟨"]),
      },
    ]);
    expect(eralyRow).not.toBeNull();
    // Best per slot: [100 (18), 100 (20), 85 (20), 100 (20), 30 (18), 85 (18), 100 (20)] = 600
    expect(eralyRow!.total).toBe(600);
    expect(eralyRow!.maxScore).toBe(700);
    expect(eralyRow!.sourceResultsCount).toBe(2);
    expect(eralyRow!.rounds.map((r) => r.symbol).join("")).toBe("🟨🟨🟦🟨🟧🟦🟨");
    expect(eralyRow!.rounds[0]).toEqual({ round: 1, points: 100, symbol: "🟨", day: "2026-10-18", puzzle: 3 });
    expect(eralyRow!.rounds[1]).toEqual({ round: 2, points: 100, symbol: "🟨", day: "2026-10-20", puzzle: 5 });

    // Krillion with variation selector \uFE0F and tie-break to newest day
    const krillionRow = computeTheoreticalGameRow("krillion", [
      {
        game: "krillion",
        day: "2026-10-19",
        puzzle: 96,
        rounds_json: JSON.stringify(["🌟\uFE0F", "⬛", "🐟", "🦑", "🏮", "🫧", "🤡"]),
      },
      {
        game: "krillion",
        day: "2026-10-21",
        puzzle: 98,
        rounds_json: JSON.stringify(["🌟", "🌟", "🫧", "⬛", "🐟", "🌟", "⬛"]),
      },
    ]);
    expect(krillionRow).not.toBeNull();
    // Slot 1 ties at 100 -> picks newest day 2026-10-21 (#98)
    expect(krillionRow!.rounds[0]).toEqual({ round: 1, points: 100, symbol: "🌟", day: "2026-10-21", puzzle: 98 });
    // [100, 100, 30, 60, 85, 100, 15] = 490
    expect(krillionRow!.total).toBe(490);

    // Size It Up ignores out-of-range values and picks highest per round
    const sizeRow = computeTheoreticalGameRow("sizeitup", [
      {
        game: "sizeitup",
        day: "2026-10-19",
        puzzle: null,
        rounds_json: JSON.stringify([95, 40, 100, 80, 60]),
      },
      {
        game: "sizeitup",
        day: "2026-10-21",
        puzzle: null,
        rounds_json: JSON.stringify([70, 98, 120, 85, -5]),
      },
    ]);
    expect(sizeRow).not.toBeNull();
    // [95, 98, 100, 85, 60] = 438
    expect(sizeRow!.total).toBe(438);
    expect(sizeRow!.rounds.map((r) => r.points)).toEqual([95, 98, 100, 85, 60]);
  });

  it("falls back to raw_text when rounds_json is null and returns null when no round data exists", () => {
    const rawOnly = computeTheoreticalGameRow("krillion", [
      {
        game: "krillion",
        day: "2026-10-20",
        puzzle: 97,
        rounds_json: null,
        raw_text: krillionShare(97, 300),
      },
    ]);
    expect(rawOnly).not.toBeNull();
    // 🫧(10)+🐟(30)+🦑(60)+🏮(85)+🌟(100)+⬛(0)+🤡(15) = 300
    expect(rawOnly!.total).toBe(300);

    const noRounds = computeTheoreticalGameRow("eraly", [
      {
        game: "eraly",
        day: "2026-10-20",
        puzzle: 5,
        rounds_json: null,
        raw_text: eralyShare(5, 500),
      },
    ]);
    expect(noRounds).toBeNull();
  });
});

describe("/goat bot command", () => {
  let tg: FakeTelegram;

  beforeEach(async () => {
    await resetDb();
    tg = new FakeTelegram();
    await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES ('group_chat_id', ?), ('bot_username', ?), ('bot_id', '999')",
    )
      .bind(GROUP, BOT_USERNAME)
      .run();
  });

  it("computes theoretical max day, theoretical round rows, single-game details, and group summaries", async () => {
    await env.DB.prepare(
      "INSERT INTO players (id, first_name, username, created_at) VALUES (?, 'Anna', 'anna', '2026-10-01'), (?, 'Ben', 'ben', '2026-10-01')",
    )
      .bind(anna.id, ben.id)
      .run();

    // Anna: best Eraly on 2026-10-19 (no rounds), best Krillion split across 2026-10-20 & 2026-10-21, best Size It Up across days
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "eraly",
      day: "2026-10-19",
      puzzle: 4,
      score: 630,
      max_score: 700,
      submitted_at: "2026-10-19T10:00:00Z",
    });
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "krillion",
      day: "2026-10-20",
      puzzle: 97,
      score: 455,
      max_score: 700,
      submitted_at: "2026-10-20T10:00:00Z",
      rounds_json: JSON.stringify(["🌟", "⬛", "🏮", "🦑", "🫧", "🐟", "🌟"]),
    });
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "krillion",
      day: "2026-10-21",
      puzzle: 98,
      score: 515,
      max_score: 700,
      submitted_at: "2026-10-21T10:00:00Z",
      rounds_json: JSON.stringify(["🫧", "🌟", "🐟", "🌟", "🏮", "🏮", "⬛"]),
    });
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "sizeitup",
      day: "2026-10-20",
      puzzle: null,
      score: 450,
      max_score: 500,
      submitted_at: "2026-10-20T10:00:00Z",
      rounds_json: JSON.stringify([100, 80, 90, 90, 90]),
    });
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "sizeitup",
      day: "2026-10-21",
      puzzle: null,
      score: 420,
      max_score: 500,
      submitted_at: "2026-10-21T10:00:00Z",
      rounds_json: JSON.stringify([70, 99, 81, 80, 90]),
    });

    // Ben: lower scores
    await insertResult(env.DB, {
      player_id: ben.id,
      game: "krillion",
      day: "2026-10-20",
      puzzle: 97,
      score: 300,
      max_score: 700,
      submitted_at: "2026-10-20T10:00:00Z",
      rounds_json: JSON.stringify(["🫧", "🐟", "🦑", "🏮", "🌟", "⬛", "🤡"]),
    });

    // 1. /goat Anna in group -> max day + theoretical round rows
    // Max day = (630/700 + 515/700 + 450/500) * 100 = (0.9 + 0.735714... + 0.9) * 100 = 253.6
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/goat Anna"));
    const annaGoat = tg.lastTextTo(GROUP);
    expect(annaGoat).toContain("🐐 <b>GOAT · Anna</b>");
    expect(annaGoat).toContain("🏆 <b>Teoreettinen maksimipäivä</b>: <b>253.6 / 300</b>");
    expect(annaGoat).toContain("• Eraly: 630/700 (2026-10-19 #4)");
    expect(annaGoat).toContain("• Krillion: 515/700 (2026-10-21 #98)");
    expect(annaGoat).toContain("• Size It Up: 450/500 (2026-10-20)");
    expect(annaGoat).toContain("<b>Eraly</b>: <i>ei kierrostietoja tallessa</i>");
    // Krillion theoretical best row: 🌟(100)+🌟(100)+🏮(85)+🌟(100)+🏮(85)+🏮(85)+🌟(100) = 655
    expect(annaGoat).toContain("<b>Krillion</b> · 655/700");
    expect(annaGoat).toContain("🌟🌟🏮🌟🏮🏮🌟");
    // Size It Up theoretical best row: 100+99+90+90+90 = 469
    expect(annaGoat).toContain("<b>Size It Up</b> · 469/500");

    // 2. /goat @anna in DM works identically
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, "/goat @anna"));
    expect(tg.lastTextTo(anna.id)).toBe(annaGoat);

    // 3. /goat Anna krillion and /goat krillion Anna -> detailed round breakdown with ISO dates
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/goat Anna krillion"));
    const annaKrill = tg.lastTextTo(GROUP);
    expect(annaKrill).toContain("🐐 <b>GOAT · Anna · Krillion</b>");
    expect(annaKrill).toContain("<b>Krillion</b> · <b>655/700</b> <i>(2 pelistä)</i>");
    expect(annaKrill).toContain("1. 🌟 100p (2026-10-20 #97)");
    expect(annaKrill).toContain("2. 🌟 100p (2026-10-21 #98)");

    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/goat krillion Anna"));
    expect(tg.lastTextTo(GROUP)).toBe(annaKrill);

    // 4. /goat Anna eraly when no rounds stored -> graceful fallback with best score
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/goat Anna eraly"));
    const annaEraly = tg.lastTextTo(GROUP);
    expect(annaEraly).toContain("<b>Paras yksittäinen tulos</b>: 630/700 (2026-10-19 #4)");
    expect(annaEraly).toContain("Kierrostietoja ei ole vielä tallessa tälle pelille.");

    // 5. /goat (no args) -> group theoretical max day ranking
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/goat"));
    const summaryAll = tg.lastTextTo(GROUP);
    expect(summaryAll).toContain("🐐 <b>GOAT · Teoreettinen maksimipäivä</b>");
    expect(summaryAll).toContain("🥇 Anna · <b>253.6</b> (E 630 · K 515 · S 450)");
    expect(summaryAll).toContain("🥈 Ben · <b>42.9</b> (K 300)");

    // 6. /goat krillion & /goat size it up -> group theoretical round-row ranking
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/goat krillion"));
    const summaryKrill = tg.lastTextTo(GROUP);
    expect(summaryKrill).toContain("🐐 <b>GOAT · Krillion</b>");
    expect(summaryKrill).toContain("🥇 Anna · 655/700 · 🌟🌟🏮🌟🏮🏮🌟");
    expect(summaryKrill).toContain("🥈 Ben · 300/700 · 🫧🐟🦑🏮🌟⬛🤡");

    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/goat size it up"));
    expect(tg.lastTextTo(GROUP)).toContain("🥇 Anna · 469/500 (100·99·90·90·90)");

    // 7. !goat prefix and unknown player error
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "!goat"));
    expect(tg.lastTextTo(GROUP)).toContain("🐐 <b>GOAT · Teoreettinen maksimipäivä</b>");

    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/goat Tuntematon"));
    expect(tg.lastTextTo(GROUP)).toContain('Pelaajaa tai peliä "Tuntematon" ei löytynyt.');
  });

  it("does not leak open/unfinalized today results into theoretical max day or theoretical round rows", async () => {
    await env.DB.prepare(
      "INSERT INTO players (id, first_name, username, created_at) VALUES (?, 'Anna', 'anna', '2026-10-01')",
    )
      .bind(anna.id)
      .run();

    // Closed historical result
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "krillion",
      day: "2026-10-20",
      puzzle: 97,
      score: 300,
      max_score: 700,
      submitted_at: "2026-10-20T10:00:00Z",
      rounds_json: JSON.stringify(["🫧", "🐟", "🦑", "🏮", "🌟", "⬛", "🤡"]),
    });

    // Today's open/unfinalized 700/700 result
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "krillion",
      day: "2026-10-23",
      puzzle: 100,
      score: 700,
      max_score: 700,
      submitted_at: "2026-10-23T08:00:00Z",
      rounds_json: JSON.stringify(["🌟", "🌟", "🌟", "🌟", "🌟", "🌟", "🌟"]),
    });
    await env.DB.prepare("INSERT INTO days (day) VALUES ('2026-10-23')").run();

    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/goat Anna"));
    const annaText = tg.lastTextTo(GROUP);
    expect(annaText).not.toContain("700/700");
    expect(annaText).not.toContain("2026-10-23");
    expect(annaText).toContain("<b>Krillion</b> · 300/700");

    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/goat krillion"));
    expect(tg.lastTextTo(GROUP)).toContain("🥇 Anna · 300/700");
    expect(tg.lastTextTo(GROUP)).not.toContain("700/700");
  });
});
