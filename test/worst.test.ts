import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { handleUpdate } from "../src/bot";
import { ensureDay, getSettings, insertResult, previousMinScoresBeforeDay, savePlacements, worstOverallByPlayer, worstResultsByGame } from "../src/db";
import { formatWorstAlert, renderPlayerWorstStats, renderWorstSummary, shamePlaceMark } from "../src/render";
import { shameRank } from "../src/scoring";
import {
  BOT_USERNAME,
  FakeTelegram,
  GROUP,
  anna,
  ben,
  chris,
  dm,
  eralyShare,
  inGroup,
  krillionShare,
  makeCtx,
  resetDb,
  sizeItUpShare,
} from "./helpers";

const FRI_NOON = "2026-10-23T09:00:00Z";

describe("shame scoring and rendering", () => {
  it("shameRank orders lowest value first and handles ties with skips", () => {
    const entries = [
      { playerId: 1, value: 50 },
      { playerId: 2, value: 0 },
      { playerId: 3, value: 0 },
      { playerId: 4, value: 100 },
    ];
    const ranked = shameRank(entries);
    expect(ranked).toEqual([
      { playerId: 2, value: 0, rank: 1 },
      { playerId: 3, value: 0, rank: 1 },
      { playerId: 1, value: 50, rank: 3 },
      { playerId: 4, value: 100, rank: 4 },
    ]);
  });

  it("shamePlaceMark maps ranks to shame symbols", () => {
    expect(shamePlaceMark(1)).toBe("💩");
    expect(shamePlaceMark(2)).toBe("🪠");
    expect(shamePlaceMark(3)).toBe("🥔");
    expect(shamePlaceMark(4)).toBe("4.");
  });

  it("renderWorstSummary renders empty state nicely", () => {
    const text = renderWorstSummary({
      worstResults: [],
      worstOverall: [],
      names: new Map(),
    });
    expect(text).toContain("POHJANOTEERAUKSET · Hall of Shame");
    expect(text).toContain("Ei vielä tallennettuja tuloksia suljetuilta päiviltä.");
  });

  it("renderWorstSummary formats games, ties, ISO dates, and category filters", () => {
    const names = new Map([
      [anna.id, "Anna"],
      [ben.id, "Ben"],
    ]);
    const worstResults = [
      { player_id: anna.id, game: "eraly" as const, day: "2026-10-20", puzzle: 5, score: 0, max_score: 700, submitted_at: "2026-10-20T10:00:00Z" },
      { player_id: ben.id, game: "eraly" as const, day: "2026-10-21", puzzle: 6, score: 100, max_score: 700, submitted_at: "2026-10-21T10:00:00Z" },
      { player_id: anna.id, game: "sizeitup" as const, day: "2026-10-20", puzzle: null, score: 45, max_score: 500, submitted_at: "2026-10-20T10:00:00Z" },
    ];
    const worstOverall = [
      { player_id: anna.id, day: "2026-10-20", score: 25.4 },
      { player_id: ben.id, day: "2026-10-21", score: 60.0 },
    ];

    const text = renderWorstSummary({
      worstResults,
      worstOverall,
      names,
    });
    expect(text).toContain("POHJANOTEERAUKSET · Hall of Shame");
    expect(text).toContain("<b>Eraly</b>");
    expect(text).toContain("💩 Anna · 0/700 (2026-10-20 #5)");
    expect(text).toContain("🪠 Ben · 100/700 (2026-10-21 #6)");
    expect(text).toContain("<b>Size It Up</b>");
    expect(text).toContain("💩 Anna · 45/500 (2026-10-20)");
    expect(text).toContain("🥄 <b>Overall (Mustin päivä)</b> (out of 300)");
    expect(text).toContain("💩 Anna · 25.4 (2026-10-20)");
    expect(text).toContain("🪠 Ben · 60.0 (2026-10-21)");

    const onlyEraly = renderWorstSummary({ worstResults, worstOverall, names, categoryFilter: "eraly" });
    expect(onlyEraly).toContain("POHJANOTEERAUKSET · Eraly");
    expect(onlyEraly).toContain("💩 Anna · 0/700");
    expect(onlyEraly).not.toContain("Size It Up");
    expect(onlyEraly).not.toContain("Overall");

    const onlyOverall = renderWorstSummary({ worstResults, worstOverall, names, categoryFilter: "overall" });
    expect(onlyOverall).toContain("POHJANOTEERAUKSET · Overall (Mustin päivä)");
    expect(onlyOverall).toContain("💩 Anna · 25.4 (2026-10-20)");
    expect(onlyOverall).not.toContain("Eraly");
  });

  it("renderPlayerWorstStats renders all games, single game with rounds, overall, and empty states", () => {
    const eralyResult = {
      player_id: ben.id,
      game: "eraly" as const,
      day: "2026-10-21",
      puzzle: 6,
      score: 100,
      max_score: 700,
      submitted_at: "2026-10-21T10:00:00Z",
      rounds_json: JSON.stringify(["🟥", "🟥", "🟧", "🟧", "🟥", "🟩", "🟥"]),
      raw_text: eralyShare(6, 100, "🟥🟥🟧🟧🟥🟩🟥"),
    };
    const krillionResult = {
      player_id: ben.id,
      game: "krillion" as const,
      day: "2026-10-20",
      puzzle: 97,
      score: 40,
      max_score: 700,
      submitted_at: "2026-10-20T10:00:00Z",
      rounds_json: JSON.stringify(["⬛", "🫧", "🐟", "⬛", "⬛", "⬛", "⬛"]),
      raw_text: krillionShare(97, 40),
    };
    const sizeResult = {
      player_id: ben.id,
      game: "sizeitup" as const,
      day: "2026-10-19",
      puzzle: null,
      score: 120,
      max_score: 500,
      submitted_at: "2026-10-19T10:00:00Z",
      rounds_json: JSON.stringify([24, 24, 24, 24, 24]),
      raw_text: sizeItUpShare(120),
    };
    const overall = { player_id: ben.id, day: "2026-10-21", score: 60.0 };

    const text = renderPlayerWorstStats({
      playerName: "Ben",
      results: [eralyResult],
      overall,
    });
    expect(text).toContain("POHJANOTEERAUKSET · Ben");
    expect(text).toContain("<b>Eraly</b>: 100/700 (2026-10-21 #6)");
    expect(text).toContain("<b>Krillion</b>: <i>ei tulosta</i>");
    expect(text).toContain("🥄 <b>Mustin päivä (Overall)</b>: 60.0 / 300 (2026-10-21)");

    const krillText = renderPlayerWorstStats({
      playerName: "Ben",
      results: [krillionResult],
      categoryFilter: "krillion",
    });
    expect(krillText).toContain("POHJANOTEERAUS · Ben · Krillion");
    expect(krillText).toContain("<b>Krillion #97</b> · 40/700 (2026-10-20)");
    expect(krillText).toContain("1. ⬛ 0p");

    const sizeText = renderPlayerWorstStats({
      playerName: "Ben",
      results: [sizeResult],
      categoryFilter: "sizeitup",
    });
    expect(sizeText).toContain("POHJANOTEERAUS · Ben · Size It Up");
    expect(sizeText).toContain("<b>Size It Up</b> · 120/500 (2026-10-19)");
    expect(sizeText).toContain("1. 🟥⬜⬜⬜⬜ 24");

    const eralyText = renderPlayerWorstStats({
      playerName: "Ben",
      results: [eralyResult],
      categoryFilter: "eraly",
    });
    expect(eralyText).toContain("POHJANOTEERAUS · Ben · Eraly");
    expect(eralyText).toContain("<b>Eraly #6</b> · 100/700 (2026-10-21)");
    expect(eralyText).toContain("1. 🟥 10p");

    const noRoundsText = renderPlayerWorstStats({
      playerName: "Ben",
      results: [{ ...eralyResult, rounds_json: null, raw_text: null }],
      categoryFilter: "eraly",
    });
    expect(noRoundsText).toContain("<b>Eraly #6</b> · 100/700 (2026-10-21)");

    const overallText = renderPlayerWorstStats({
      playerName: "Ben",
      results: [],
      overall,
      categoryFilter: "overall",
    });
    expect(overallText).toContain("POHJANOTEERAUS · Ben · Overall");
    expect(overallText).toContain("🥄 <b>Mustin päivä (Overall)</b>: 60.0 / 300 (2026-10-21)");

    const emptyText = renderPlayerWorstStats({ playerName: "Chris", results: [] });
    expect(emptyText).toContain("Ei vielä tallennettuja tuloksia suljetuilta päiviltä.");
  });
});

describe("/pohja bot command", () => {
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

  it("handles /pohja with filters, player targets, argument order, round breakdowns, ties, and aliases", async () => {
    await env.DB.prepare(
      "INSERT INTO players (id, first_name, username, created_at) VALUES (?, 'Anna', 'anna', '2026-10-01'), (?, 'Ben', 'ben', '2026-10-01')",
    )
      .bind(anna.id, ben.id)
      .run();

    // Anna: two tied Krillion worsts (40 on 2026-10-19 and 2026-10-21) -> should pick newest day (2026-10-21 #98)
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "krillion",
      day: "2026-10-19",
      puzzle: 96,
      score: 40,
      max_score: 700,
      submitted_at: "2026-10-19T10:00:00Z",
      rounds_json: JSON.stringify(["🫧", "🐟", "⬛", "⬛", "⬛", "⬛", "⬛"]),
      raw_text: krillionShare(96, 40),
    });
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "krillion",
      day: "2026-10-21",
      puzzle: 98,
      score: 40,
      max_score: 700,
      submitted_at: "2026-10-21T10:00:00Z",
      rounds_json: JSON.stringify(["⬛", "⬛", "🫧", "🐟", "⬛", "⬛", "⬛"]),
      raw_text: krillionShare(98, 40),
    });
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "sizeitup",
      day: "2026-10-20",
      puzzle: null,
      score: 150,
      max_score: 500,
      submitted_at: "2026-10-20T10:00:00Z",
      rounds_json: JSON.stringify([30, 30, 30, 30, 30]),
      raw_text: sizeItUpShare(150),
    });
    await insertResult(env.DB, {
      player_id: ben.id,
      game: "krillion",
      day: "2026-10-20",
      puzzle: 97,
      score: 250,
      max_score: 700,
      submitted_at: "2026-10-20T10:00:00Z",
    });

    await savePlacements(
      env.DB,
      "2026-10-20",
      [
        { category: "overall", playerId: anna.id, rank: 2, value: 45.0 },
        { category: "overall", playerId: ben.id, rank: 1, value: 80.0 },
      ],
      ["overall"],
    );

    // 1. /pohja in group (everyone, all games + overall)
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/pohja"));
    const groupReply = tg.lastTextTo(GROUP);
    expect(groupReply).toContain("POHJANOTEERAUKSET · Hall of Shame");
    expect(groupReply).toContain("💩 Anna · 40/700 (2026-10-21 #98)");
    expect(groupReply).toContain("🪠 Ben · 250/700 (2026-10-20 #97)");
    expect(groupReply).toContain("💩 Anna · 150/500 (2026-10-20)");
    expect(groupReply).toContain("💩 Anna · 45.0 (2026-10-20)");
    expect(groupReply).toContain("🪠 Ben · 80.0 (2026-10-20)");

    // 2. /pohja in DM with game filter
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, "/pohja krillion"));
    const dmKrill = tg.lastTextTo(ben.id);
    expect(dmKrill).toContain("POHJANOTEERAUKSET · Krillion");
    expect(dmKrill).toContain("💩 Anna · 40/700 (2026-10-21 #98)");
    expect(dmKrill).not.toContain("Size It Up");

    // 3. /pohja size it up & /pohja overall
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/pohja size it up"));
    expect(tg.lastTextTo(GROUP)).toContain("POHJANOTEERAUKSET · Size It Up");
    expect(tg.lastTextTo(GROUP)).toContain("💩 Anna · 150/500 (2026-10-20)");

    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/pohja overall"));
    expect(tg.lastTextTo(GROUP)).toContain("POHJANOTEERAUKSET · Overall (Mustin päivä)");
    expect(tg.lastTextTo(GROUP)).toContain("💩 Anna · 45.0 (2026-10-20)");

    // 4. /pohja @anna (single player, all games + overall)
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/pohja @anna"));
    const targetReply = tg.lastTextTo(GROUP);
    expect(targetReply).toContain("POHJANOTEERAUKSET · Anna");
    expect(targetReply).toContain("<b>Krillion</b>: 40/700 (2026-10-21 #98)");
    expect(targetReply).toContain("<b>Size It Up</b>: 150/500 (2026-10-20)");
    expect(targetReply).toContain("🥄 <b>Mustin päivä (Overall)</b>: 45.0 / 300 (2026-10-20)");

    // 5. /pohja Anna krillion AND /pohja krillion Anna (order independent + round breakdown + tie picks 2026-10-21)
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/pohja Anna krillion"));
    const annaKrill1 = tg.lastTextTo(GROUP);
    expect(annaKrill1).toContain("POHJANOTEERAUS · Anna · Krillion");
    expect(annaKrill1).toContain("<b>Krillion #98</b> · 40/700 (2026-10-21)");
    expect(annaKrill1).toContain("⬛⬛🫧🐟⬛⬛⬛");
    expect(annaKrill1).toContain("1. ⬛ 0p · 2. ⬛ 0p");

    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/pohja krillion Anna"));
    expect(tg.lastTextTo(GROUP)).toBe(annaKrill1);

    // 6. /pohja Anna size it up & /pohja Anna overall
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/pohja Anna size it up"));
    expect(tg.lastTextTo(GROUP)).toContain("POHJANOTEERAUS · Anna · Size It Up");
    expect(tg.lastTextTo(GROUP)).toContain("1. 🟥🟥⬜⬜⬜ 30");

    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/pohja Anna overall"));
    expect(tg.lastTextTo(GROUP)).toContain("POHJANOTEERAUS · Anna · Overall");
    expect(tg.lastTextTo(GROUP)).toContain("45.0 / 300 (2026-10-20)");

    // 7. Unknown player/game error
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/pohja Tuntematon"));
    expect(tg.lastTextTo(GROUP)).toContain('Pelaajaa tai peliä "Tuntematon" ei löytynyt. Käyttö: <code>/pohja [pelaaja] [peli]</code>');

    // 8. Aliases and ! prefix
    for (const cmd of ["/pohjat", "/pohjanoteeraus", "/jumbo", "/shame", "!pohja"]) {
      tg.clear();
      await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, cmd));
      expect(tg.lastTextTo(GROUP)).toContain("POHJANOTEERAUKSET · Hall of Shame");
    }
  });

  it("does not leak results from today if today is still unfinalized/open", async () => {
    await env.DB.prepare(
      "INSERT INTO players (id, first_name, username, created_at) VALUES (?, 'Anna', 'anna', '2026-10-01')",
    )
      .bind(anna.id)
      .run();

    // Anna played today (2026-10-23) and got 0
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "eraly",
      day: "2026-10-23",
      puzzle: 8,
      score: 0,
      max_score: 700,
      submitted_at: "2026-10-23T08:00:00Z",
    });
    // Ensure day row is created and open (finalized_at is null)
    await env.DB.prepare("INSERT INTO days (day) VALUES ('2026-10-23')").run();

    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/pohja"));
    const text = tg.lastTextTo(GROUP);
    // Since today is not finalized and not closed yet, 2026-10-23 result should not be leaked
    expect(text).not.toContain("0/700");
    expect(text).toContain("Ei vielä tallennettuja tuloksia suljetuilta päiviltä.");

    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/pohja Anna eraly"));
    expect(tg.lastTextTo(GROUP)).not.toContain("0/700");
    expect(tg.lastTextTo(GROUP)).toContain("Ei vielä tallennettua tulosta pelistä Eraly suljetuilta päiviltä.");
  });
});

describe("new worst personal score alerts", () => {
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

  it("formatWorstAlert formats all styles correctly and handles Krillion specifically", () => {
    const singleEraly = {
      playerId: anna.id,
      playerName: "Anna",
      records: [{ game: "eraly" as const, gameName: "Eraly", score: 110, maxScore: 700, prevMinScore: 190 }],
    };

    // Style A: Sarkastisen juhlallinen
    const outA = formatWorstAlert(singleEraly, 0);
    expect(outA[0]).toBe("🪠 <b>UUSI POHJANOTEERAUS!</b>");
    expect(outA[1]).toBe("Onnittelut Anna uudesta pohjanoteerauksesta! Tuloksesi pelissä Eraly (110/700) oli elämäsi huonoin.");

    // Style B: Urheiluselostus & aiempi pohja
    const outB = formatWorstAlert(singleEraly, 1);
    expect(outB[0]).toBe("📉 <b>POHJANOTEERAUS-HÄLYTYS:</b>");
    expect(outB[1]).toBe("Uusi ennätys pohjamudissa! Anna alitti aiemman rimansa pelissä Eraly (110/700) (aiempi pohja: 190/700).");

    // Style C: Häpeäpaalu & Paskapysti
    const outC = formatWorstAlert(singleEraly, 2);
    expect(outC[0]).toBe("💩 <b>HENKILÖKOHTAINEN POHJAKOSKETUS:</b>");
    expect(outC[1]).toBe("Lämpimät onnittelut Anna! Päivän suoritus pelissä Eraly (110/700) kirjataan virallisesti pelaajahistoriasi synkimmäksi hetkeksi.");

    // Style D without Krillion: RIMANALITUS
    const outD = formatWorstAlert(singleEraly, 3);
    expect(outD[0]).toBe("🤿 <b>RIMANALITUS:</b>");
    expect(outD[1]).toContain("Anna teki sen taas – mutta väärään suuntaan!");

    // Style D with Krillion: Sukellus tyssäsi koska Krillionissa yritetään sukeltaa syvälle!
    const krillionAlert = {
      playerId: ben.id,
      playerName: "Ben",
      records: [{ game: "krillion" as const, gameName: "Krillion", score: 0, maxScore: 700, prevMinScore: 30 }],
    };
    const outDKrillion = formatWorstAlert(krillionAlert, 3);
    expect(outDKrillion[0]).toBe("🤿 <b>SUKELLUS TYSSÄSI PINNAN ALLE:</b>");
    expect(outDKrillion[1]).toContain("Krillionissa piti sukeltaa syvälle valtamereen, mutta Ben jäi räpylät pystyssä pintavesiin kellumaan!");

    // Multiple games in Style A
    const multiAlert = {
      playerId: anna.id,
      playerName: "Anna",
      records: [
        { game: "eraly" as const, gameName: "Eraly", score: 10, maxScore: 700, prevMinScore: 190 },
        { game: "krillion" as const, gameName: "Krillion", score: 0, maxScore: 700, prevMinScore: 50 },
      ],
    };
    const outMulti = formatWorstAlert(multiAlert, 0);
    expect(outMulti[1]).toBe("Onnittelut Anna uudesta pohjanoteerauksesta! Tuloksesi peleissä Eraly (10/700) ja Krillion (0/700) olivat elämäsi huonoimmat.");
  });

  it("previousMinScoresBeforeDay returns correct minimum scores before day", async () => {
    await env.DB.prepare(
      "INSERT INTO players (id, first_name, username, created_at) VALUES (?, 'Anna', 'anna', '2026-10-01')",
    )
      .bind(anna.id)
      .run();

    await insertResult(env.DB, {
      player_id: anna.id,
      game: "eraly",
      day: "2026-10-20",
      puzzle: 5,
      score: 300,
      max_score: 700,
      submitted_at: "2026-10-20T10:00:00Z",
    });
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "eraly",
      day: "2026-10-21",
      puzzle: 6,
      score: 150,
      max_score: 700,
      submitted_at: "2026-10-21T10:00:00Z",
    });

    const mins = await previousMinScoresBeforeDay(env.DB, "2026-10-22", [anna.id]);
    expect(mins).toEqual([{ player_id: anna.id, game: "eraly", min_score: 150 }]);
  });

  it("finalizeDay alerts when a player records a new personal worst score", async () => {
    // Setup players
    await env.DB.prepare(
      "INSERT INTO players (id, first_name, username, created_at) VALUES (?, 'Anna', 'anna', '2026-10-01'), (?, 'Ben', 'ben', '2026-10-01')",
    )
      .bind(anna.id, ben.id)
      .run();

    // Past results on 2026-10-20
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "eraly",
      day: "2026-10-20",
      puzzle: 5,
      score: 200,
      max_score: 700,
      submitted_at: "2026-10-20T10:00:00Z",
    });

    // Today results on 2026-10-23: Anna scores 50 (new personal worst! 50 < 200)
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "eraly",
      day: "2026-10-23",
      puzzle: 8,
      score: 50,
      max_score: 700,
      submitted_at: "2026-10-23T10:00:00Z",
    });
    // Ben plays for the first time: scores 100 (first time, so NOT a new personal worst alert)
    await insertResult(env.DB, {
      player_id: ben.id,
      game: "eraly",
      day: "2026-10-23",
      puzzle: 8,
      score: 100,
      max_score: 700,
      submitted_at: "2026-10-23T10:00:00Z",
    });

    await ensureDay(env.DB, "2026-10-23");

    const settings = await getSettings(env.DB);
    const { finalizeDay } = await import("../src/bot");
    await finalizeDay(makeCtx(tg, "2026-10-23T21:05:00Z"), settings, "2026-10-23");

    const text = tg.lastTextTo(GROUP);
    expect(text).toContain("🏁 <b>Results · 2026-10-23</b>");
    // Anna gets a new worst score alert
    expect(text).toMatch(/(POHJANOTEERAUS|POHJAKOSKETUS|RIMANALITUS)/);
    expect(text).toContain("Anna");
    expect(text).toContain("50/700");
    // Ben did not have past results so no alert for Ben
    expect(text).not.toContain("Onnittelut Ben");
  });
});
