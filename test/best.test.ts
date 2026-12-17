import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { handleUpdate } from "../src/bot";
import { insertResult, savePlacements } from "../src/db";
import { renderBestSummary, renderPlayerBestStats } from "../src/render";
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

describe("best scoring and rendering", () => {
  it("renderBestSummary renders empty state nicely", () => {
    const text = renderBestSummary({
      bestResults: [],
      bestOverall: [],
      names: new Map(),
    });
    expect(text).toContain("HUIPPUTULOKSET · Hall of Fame");
    expect(text).toContain("Ei vielä tallennettuja tuloksia suljetuilta päiviltä.");
  });

  it("renderBestSummary formats games, ties, ISO dates, and category filters", () => {
    const names = new Map([
      [anna.id, "Anna"],
      [ben.id, "Ben"],
      [chris.id, "Chris"],
    ]);
    const bestResults = [
      {
        player_id: anna.id,
        game: "eraly" as const,
        day: "2026-10-20",
        puzzle: 5,
        score: 650,
        max_score: 700,
        submitted_at: "2026-10-20T10:00:00Z",
      },
      {
        player_id: ben.id,
        game: "eraly" as const,
        day: "2026-10-21",
        puzzle: 6,
        score: 650,
        max_score: 700,
        submitted_at: "2026-10-21T10:00:00Z",
      },
      {
        player_id: chris.id,
        game: "eraly" as const,
        day: "2026-10-21",
        puzzle: 6,
        score: 500,
        max_score: 700,
        submitted_at: "2026-10-21T10:00:00Z",
      },
      {
        player_id: anna.id,
        game: "sizeitup" as const,
        day: "2026-10-20",
        puzzle: null,
        score: 480,
        max_score: 500,
        submitted_at: "2026-10-20T10:00:00Z",
      },
    ];
    const bestOverall = [
      { player_id: anna.id, day: "2026-10-20", score: 265.4 },
      { player_id: ben.id, day: "2026-10-21", score: 240.0 },
    ];

    const full = renderBestSummary({ bestResults, bestOverall, names });
    expect(full).toContain("HUIPPUTULOKSET · Hall of Fame");
    expect(full).toContain("<b>Eraly</b>");
    expect(full).toContain("🥇 Anna · 650/700 (2026-10-20 #5)");
    expect(full).toContain("🥇 Ben · 650/700 (2026-10-21 #6)");
    expect(full).toContain("🥉 Chris · 500/700 (2026-10-21 #6)");
    expect(full).toContain("<b>Size It Up</b>");
    expect(full).toContain("🥇 Anna · 480/500 (2026-10-20)");
    expect(full).toContain("🌟 <b>Overall (Paras päivä)</b> (out of 300)");
    expect(full).toContain("🥇 Anna · 265.4 (2026-10-20)");
    expect(full).toContain("🥈 Ben · 240.0 (2026-10-21)");

    const onlyEraly = renderBestSummary({ bestResults, bestOverall, names, categoryFilter: "eraly" });
    expect(onlyEraly).toContain("HUIPPUTULOKSET · Eraly");
    expect(onlyEraly).toContain("🥇 Anna · 650/700");
    expect(onlyEraly).not.toContain("Size It Up");
    expect(onlyEraly).not.toContain("Overall");

    const onlyOverall = renderBestSummary({ bestResults, bestOverall, names, categoryFilter: "overall" });
    expect(onlyOverall).toContain("HUIPPUTULOKSET · Overall (Paras päivä)");
    expect(onlyOverall).toContain("🥇 Anna · 265.4 (2026-10-20)");
    expect(onlyOverall).not.toContain("Eraly");
  });

  it("renderPlayerBestStats formats all games, single game with rounds, overall, and empty states", () => {
    const krillionResult = {
      player_id: anna.id,
      game: "krillion" as const,
      day: "2026-10-21",
      puzzle: 98,
      score: 610,
      max_score: 700,
      submitted_at: "2026-10-21T10:00:00Z",
      rounds_json: JSON.stringify(["🌟", "🏮", "🏮", "🦑", "🦑", "🐟", "🌟"]),
      raw_text: krillionShare(98, 610),
    };
    const sizeResult = {
      player_id: anna.id,
      game: "sizeitup" as const,
      day: "2026-10-20",
      puzzle: null,
      score: 480,
      max_score: 500,
      submitted_at: "2026-10-20T10:00:00Z",
      rounds_json: JSON.stringify([100, 96, 94, 95, 95]),
      raw_text: sizeItUpShare(480),
    };
    const eralyResult = {
      player_id: anna.id,
      game: "eraly" as const,
      day: "2026-10-19",
      puzzle: 4,
      score: 585,
      max_score: 700,
      submitted_at: "2026-10-19T10:00:00Z",
      rounds_json: JSON.stringify(["🟨", "🟨", "🟦", "🟩", "🟩", "🟧", "🟨"]),
      raw_text: eralyShare(4, 585, "🟨🟨🟦🟩🟩🟧🟨"),
    };
    const overall = { player_id: anna.id, day: "2026-10-21", score: 255.5 };

    const allText = renderPlayerBestStats({
      playerName: "Anna",
      results: [krillionResult, eralyResult],
      overall,
    });
    expect(allText).toContain("HUIPPUTULOKSET · Anna");
    expect(allText).toContain("<b>Eraly</b>: 585/700 (2026-10-19 #4)");
    expect(allText).toContain("<b>Krillion</b>: 610/700 (2026-10-21 #98)");
    expect(allText).toContain("<b>Size It Up</b>: <i>ei tulosta</i>");
    expect(allText).toContain("🌟 <b>Paras päivä (Overall)</b>: 255.5 / 300 (2026-10-21)");

    const krillText = renderPlayerBestStats({
      playerName: "Anna",
      results: [krillionResult],
      overall,
      categoryFilter: "krillion",
    });
    expect(krillText).toContain("HUIPPUTULOS · Anna · Krillion");
    expect(krillText).toContain("<b>Krillion #98</b> · 610/700 (2026-10-21)");
    expect(krillText).toContain("1. 🌟 100p");

    const sizeText = renderPlayerBestStats({
      playerName: "Anna",
      results: [sizeResult],
      categoryFilter: "sizeitup",
    });
    expect(sizeText).toContain("HUIPPUTULOS · Anna · Size It Up");
    expect(sizeText).toContain("<b>Size It Up</b> · 480/500 (2026-10-20)");
    expect(sizeText).toContain("1. 🟥🟥🟥🟥🟥 96");

    const eralyText = renderPlayerBestStats({
      playerName: "Anna",
      results: [eralyResult],
      categoryFilter: "eraly",
    });
    expect(eralyText).toContain("HUIPPUTULOS · Anna · Eraly");
    expect(eralyText).toContain("<b>Eraly #4</b> · 585/700 (2026-10-19)");
    expect(eralyText).toContain("1. 🟨 100p");

    const noRoundsText = renderPlayerBestStats({
      playerName: "Anna",
      results: [{ ...eralyResult, rounds_json: null, raw_text: null }],
      categoryFilter: "eraly",
    });
    expect(noRoundsText).toContain("<b>Eraly #4</b> · 585/700 (2026-10-19)");

    const overallText = renderPlayerBestStats({
      playerName: "Anna",
      results: [],
      overall,
      categoryFilter: "overall",
    });
    expect(overallText).toContain("HUIPPUTULOS · Anna · Overall");
    expect(overallText).toContain("🌟 <b>Paras päivä (Overall)</b>: 255.5 / 300 (2026-10-21)");

    const emptyText = renderPlayerBestStats({ playerName: "Ben", results: [] });
    expect(emptyText).toContain("Ei vielä tallennettuja tuloksia suljetuilta päiviltä.");
  });
});

describe("/huippu bot command", () => {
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

  it("handles /huippu with filters, player targets, argument order, round breakdowns, ties, and aliases", async () => {
    await env.DB.prepare(
      "INSERT INTO players (id, first_name, username, created_at) VALUES (?, 'Anna', 'anna', '2026-10-01'), (?, 'Ben', 'ben', '2026-10-01')",
    )
      .bind(anna.id, ben.id)
      .run();

    // Anna: two tied Krillion bests (540 on 2026-10-19 and 2026-10-21) -> should pick newest day (2026-10-21 #98)
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "krillion",
      day: "2026-10-19",
      puzzle: 96,
      score: 540,
      max_score: 700,
      submitted_at: "2026-10-19T10:00:00Z",
      rounds_json: JSON.stringify(["🫧", "🐟", "🦑", "🏮", "🌟", "⬛", "🤡"]),
      raw_text: krillionShare(96, 540),
    });
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "krillion",
      day: "2026-10-21",
      puzzle: 98,
      score: 540,
      max_score: 700,
      submitted_at: "2026-10-21T10:00:00Z",
      rounds_json: JSON.stringify(["🌟", "🌟", "🏮", "🏮", "🦑", "🐟", "🫧"]),
      raw_text: krillionShare(98, 540),
    });
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "sizeitup",
      day: "2026-10-20",
      puzzle: null,
      score: 450,
      max_score: 500,
      submitted_at: "2026-10-20T10:00:00Z",
      rounds_json: JSON.stringify([90, 90, 90, 90, 90]),
      raw_text: sizeItUpShare(450),
    });
    await insertResult(env.DB, {
      player_id: ben.id,
      game: "krillion",
      day: "2026-10-20",
      puzzle: 97,
      score: 420,
      max_score: 700,
      submitted_at: "2026-10-20T10:00:00Z",
    });

    await savePlacements(
      env.DB,
      "2026-10-20",
      [
        { category: "overall", playerId: anna.id, rank: 1, value: 245.5 },
        { category: "overall", playerId: ben.id, rank: 2, value: 190.2 },
      ],
      ["overall"],
    );

    // 1. /huippu in group (everyone, all games + overall)
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/huippu"));
    const groupAll = tg.lastTextTo(GROUP);
    expect(groupAll).toContain("HUIPPUTULOKSET · Hall of Fame");
    expect(groupAll).toContain("🥇 Anna · 540/700 (2026-10-21 #98)");
    expect(groupAll).toContain("🥈 Ben · 420/700 (2026-10-20 #97)");
    expect(groupAll).toContain("🥇 Anna · 450/500 (2026-10-20)");
    expect(groupAll).toContain("🥇 Anna · 245.5 (2026-10-20)");

    // 2. /huippu in DM with game filter
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, "/huippu krillion"));
    const dmKrill = tg.lastTextTo(ben.id);
    expect(dmKrill).toContain("HUIPPUTULOKSET · Krillion");
    expect(dmKrill).toContain("🥇 Anna · 540/700 (2026-10-21 #98)");
    expect(dmKrill).not.toContain("Size It Up");

    // 3. /huippu size it up & /huippu overall
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/huippu size it up"));
    expect(tg.lastTextTo(GROUP)).toContain("HUIPPUTULOKSET · Size It Up");
    expect(tg.lastTextTo(GROUP)).toContain("🥇 Anna · 450/500 (2026-10-20)");

    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/huippu overall"));
    expect(tg.lastTextTo(GROUP)).toContain("HUIPPUTULOKSET · Overall (Paras päivä)");
    expect(tg.lastTextTo(GROUP)).toContain("🥇 Anna · 245.5 (2026-10-20)");

    // 4. /huippu @anna (single player, all games + overall)
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/huippu @anna"));
    const annaAll = tg.lastTextTo(GROUP);
    expect(annaAll).toContain("HUIPPUTULOKSET · Anna");
    expect(annaAll).toContain("<b>Krillion</b>: 540/700 (2026-10-21 #98)");
    expect(annaAll).toContain("<b>Size It Up</b>: 450/500 (2026-10-20)");
    expect(annaAll).toContain("🌟 <b>Paras päivä (Overall)</b>: 245.5 / 300 (2026-10-20)");

    // 5. /huippu Anna krillion AND /huippu krillion Anna (order independent + round breakdown + tie picks 2026-10-21)
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/huippu Anna krillion"));
    const annaKrill1 = tg.lastTextTo(GROUP);
    expect(annaKrill1).toContain("HUIPPUTULOS · Anna · Krillion");
    expect(annaKrill1).toContain("<b>Krillion #98</b> · 540/700 (2026-10-21)");
    expect(annaKrill1).toContain("🌟🌟🏮🏮🦑🐟🫧");
    expect(annaKrill1).toContain("1. 🌟 100p · 2. 🌟 100p");

    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/huippu krillion Anna"));
    expect(tg.lastTextTo(GROUP)).toBe(annaKrill1);

    // 6. /huippu Anna size it up & /huippu Anna overall
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/huippu Anna size it up"));
    expect(tg.lastTextTo(GROUP)).toContain("HUIPPUTULOS · Anna · Size It Up");
    expect(tg.lastTextTo(GROUP)).toContain("1. 🟥🟥🟥🟥🟥 90");

    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/huippu Anna overall"));
    expect(tg.lastTextTo(GROUP)).toContain("HUIPPUTULOS · Anna · Overall");
    expect(tg.lastTextTo(GROUP)).toContain("245.5 / 300 (2026-10-20)");

    // 7. Unknown player/game error
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/huippu Tuntematon"));
    expect(tg.lastTextTo(GROUP)).toContain('Pelaajaa tai peliä "Tuntematon" ei löytynyt.');

    // 8. Aliases and ! prefix
    for (const cmd of ["/huiput", "/ennatys", "/ennatykset", "/parhaat", "!huippu"]) {
      tg.clear();
      await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, cmd));
      expect(tg.lastTextTo(GROUP)).toContain("HUIPPUTULOKSET · Hall of Fame");
    }
  });

  it("does not leak results from today if today is still unfinalized/open", async () => {
    await env.DB.prepare(
      "INSERT INTO players (id, first_name, username, created_at) VALUES (?, 'Anna', 'anna', '2026-10-01')",
    )
      .bind(anna.id)
      .run();

    // Anna played today (2026-10-23) and got 700/700
    await insertResult(env.DB, {
      player_id: anna.id,
      game: "eraly",
      day: "2026-10-23",
      puzzle: 8,
      score: 700,
      max_score: 700,
      submitted_at: "2026-10-23T08:00:00Z",
    });
    await env.DB.prepare("INSERT INTO days (day) VALUES ('2026-10-23')").run();

    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/huippu"));
    const text = tg.lastTextTo(GROUP);
    expect(text).not.toContain("700/700");
    expect(text).toContain("Ei vielä tallennettuja tuloksia suljetuilta päiviltä.");

    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/huippu Anna eraly"));
    expect(tg.lastTextTo(GROUP)).not.toContain("700/700");
    expect(tg.lastTextTo(GROUP)).toContain("Ei vielä tallennettua tulosta pelistä Eraly suljetuilta päiviltä.");
  });
});
