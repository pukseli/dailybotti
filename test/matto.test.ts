import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { handleUpdate, tick } from "../src/bot";
import { COMMAND_MENUS } from "../src/commands";
import {
  buildDeal,
  buildMatchups,
  canRemove,
  canSkip,
  computeMattoStatChanges,
  formatOtherStats,
  isBallotComplete,
  matchupsForVoter,
  mattoPercent,
  mattoScores,
  mattoSeasonForDay,
  mattoSeasonTagForDay,
  mattoSeasonTheme,
  mustKeep,
  parseDraftTextChoice,
  parseStatArg,
  rankByStat,
  rankStrongestWeakest,
  removalOutcome,
  shuffled,
  type CharacterRow,
} from "../src/matto";
import {
  BOT_USERNAME,
  FakeTelegram,
  GROUP,
  anna,
  ben,
  chris,
  dan,
  dm,
  eralyShare,
  inGroup,
  makeCtx,
  resetDb,
  tap,
} from "./helpers";
import type { User } from "../src/telegram";

const DAY = "2026-10-23";
const FRI_NOON = "2026-10-23T09:00:00Z";
const FRI_2100 = "2026-10-23T18:00:30Z";
const SAT_0001 = "2026-10-23T21:01:00Z";

const PLAYERS = [anna, ben, chris, dan];
let tg: FakeTelegram;

beforeEach(async () => {
  await resetDb();
  tg = new FakeTelegram();
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES ('bot_username', ?), ('bot_id', '999'), ('command_menus', ?), ('group_chat_id', ?)",
  )
    .bind(BOT_USERNAME, COMMAND_MENUS, String(GROUP))
    .run();
});

async function register(now = FRI_NOON): Promise<void> {
  const scores = [640, 500, 450, 300];
  for (const [i, p] of PLAYERS.entries()) await handleUpdate(makeCtx(tg, now), dm(p, eralyShare(8, scores[i]!)));
}

function seq(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/** Latest private keyboard message for a user (send or edit). */
function latestKeyboard(userId: number) {
  return [...tg.calls]
    .reverse()
    .find(
      (c) =>
        (c.method === "sendMessage" || c.method === "editMessageText") &&
        c.params.chat_id === userId &&
        c.params.reply_markup,
    )!;
}

function firstDraftMessageId(userId: number): number {
  return tg.sentTo(userId).find((c) => String(c.params.text).includes("Hahmo 1/8"))!.result.message_id as number;
}

function firstBallotMessageId(userId: number): number {
  return tg.sentTo(userId).find((c) => String(c.params.text).includes("äänestys"))!.result.message_id as number;
}

async function keepNext(user: User, messageId: number): Promise<void> {
  const card = latestKeyboard(user.id);
  const keep = (card.params.reply_markup.inline_keyboard as { callback_data: string }[][])
    .flat()
    .find((b) => b.callback_data.startsWith("mk:"))!;
  await handleUpdate(makeCtx(tg, FRI_NOON), tap(user, keep.callback_data, messageId));
}

async function removeNext(user: User, messageId: number): Promise<void> {
  const card = latestKeyboard(user.id);
  const remove = (card.params.reply_markup.inline_keyboard as { callback_data: string }[][])
    .flat()
    .find((b) => b.callback_data.startsWith("mx:"))!;
  await handleUpdate(makeCtx(tg, FRI_NOON), tap(user, remove.callback_data, messageId));
}

async function skipNext(user: User, messageId: number): Promise<void> {
  const card = latestKeyboard(user.id);
  const skip = (card.params.reply_markup.inline_keyboard as { callback_data: string }[][])
    .flat()
    .find((b) => b.callback_data.startsWith("ms:"))!;
  await handleUpdate(makeCtx(tg, FRI_NOON), tap(user, skip.callback_data, messageId));
}

async function draftFive(user: User): Promise<void> {
  const messageId = firstDraftMessageId(user.id);
  for (let i = 0; i < 3; i++) await keepNext(user, messageId);
}

describe("matto pure helpers", () => {
  it("shuffles without mutating the input", () => {
    const input = [1, 2, 3, 4, 5];
    const out = shuffled(input, seq(1));
    expect(input).toEqual([1, 2, 3, 4, 5]);
    expect(out).toHaveLength(5);
    expect(new Set(out)).toEqual(new Set(input));
  });

  it("forces keep when remaining offers equal open slots", () => {
    expect(mustKeep(2, 1)).toBe(true);
    expect(mustKeep(1, 2)).toBe(true);
    expect(mustKeep(1, 3)).toBe(false);
    expect(canSkip(1, 3)).toBe(true);
    expect(canSkip(2, 1)).toBe(false);
    expect(canSkip(2, 2)).toBe(true);
  });

  it("determines whether a card can be removed", () => {
    // When replacement is available, remove is always allowed even if mustKeep is true
    expect(canRemove(2, 1, true)).toBe(true);
    expect(canRemove(1, 2, true)).toBe(true);
    expect(canRemove(0, 8, true)).toBe(true);

    // When replacement is already used (false), remove follows canSkip
    expect(canRemove(2, 1, false)).toBe(false);
    expect(canRemove(1, 2, false)).toBe(false);
    expect(canRemove(1, 3, false)).toBe(true);
    expect(canRemove(2, 2, false)).toBe(true);
  });

  it("calculates removal poll outcome based on majority of players", () => {
    // 4 players -> majority needed is Math.floor(4/2)+1 = 3
    expect(removalOutcome(3, 0, 4)).toBe("retired");
    expect(removalOutcome(3, 1, 4)).toBe("retired");
    expect(removalOutcome(2, 1, 4)).toBe("open");
    expect(removalOutcome(1, 1, 4)).toBe("open");
    // If 2 have voted keep, max possible remove is 4 - 2 = 2 < 3 -> kept!
    expect(removalOutcome(0, 2, 4)).toBe("kept");
    expect(removalOutcome(1, 2, 4)).toBe("kept");
    expect(removalOutcome(2, 2, 4)).toBe("kept");

    // 5 players -> majority needed is Math.floor(5/2)+1 = 3
    expect(removalOutcome(3, 0, 5)).toBe("retired");
    expect(removalOutcome(2, 2, 5)).toBe("open");
    expect(removalOutcome(1, 3, 5)).toBe("kept");
  });

  it("parses text choice including removal", () => {
    expect(parseDraftTextChoice("pidä")).toBe("k");
    expect(parseDraftTextChoice("p")).toBe("k");
    expect(parseDraftTextChoice("ohita")).toBe("s");
    expect(parseDraftTextChoice("o")).toBe("s");
    expect(parseDraftTextChoice("poista")).toBe("x");
    expect(parseDraftTextChoice("remove")).toBe("x");
    expect(parseDraftTextChoice("x")).toBe("x");
    expect(parseDraftTextChoice("del")).toBe("x");
    expect(parseDraftTextChoice("tuntematon")).toBe(null);
  });

  it("deals 2 strong, 2 weak, 2 wise, and 2 random cards then shuffles", () => {
    type Card = { id: number; strength: "strong" | "weak" | "wise" };
    const strong: Card[] = Array.from({ length: 20 }, (_, i) => ({ id: i, strength: "strong" }));
    const weak: Card[] = Array.from({ length: 20 }, (_, i) => ({ id: 100 + i, strength: "weak" }));
    const wise: Card[] = Array.from({ length: 20 }, (_, i) => ({ id: 200 + i, strength: "wise" }));
    const deal = buildDeal(strong, weak, wise, seq(42));
    expect(deal).toHaveLength(8);
    expect(new Set(deal.map((c) => c.id)).size).toBe(8);
    expect(deal.filter((c) => c.strength === "strong").length).toBeGreaterThanOrEqual(2);
    expect(deal.filter((c) => c.strength === "weak").length).toBeGreaterThanOrEqual(2);
    expect(deal.filter((c) => c.strength === "wise").length).toBeGreaterThanOrEqual(2);
  });

  it("builds a full round-robin of matchups", () => {
    const pairs = buildMatchups([1, 2, 3, 4], seq(7));
    expect(pairs).toHaveLength(6);
    const keys = new Set(pairs.map((p) => [p.teamA, p.teamB].sort().join("-")));
    expect(keys.size).toBe(6);
  });

  it("scores votes as points toward a percentage", () => {
    const matchups = [
      { id: 1, teamA: 1, teamB: 2 },
      { id: 2, teamA: 1, teamB: 3 },
      { id: 3, teamA: 2, teamB: 3 },
    ];
    // 3 teams → 1 eligible voter per matchup (everyone except the two playing)
    const votes = [
      { matchupId: 1, choice: 1 },
      { matchupId: 2, choice: 1 },
      { matchupId: 3, choice: 2 },
    ];
    const scores = mattoScores([1, 2, 3], matchups, votes);
    expect(scores.get(1)).toEqual({ points: 2, max: 2 });
    expect(mattoPercent(scores.get(1)!)).toBe(100);
    expect(matchupsForVoter(matchups, 1)).toEqual([{ id: 3, teamA: 2, teamB: 3 }]);
    expect(isBallotComplete(3, 3)).toBe(true);
    expect(isBallotComplete(2, 3)).toBe(false);
  });

  it("awards +1 to winners, -1 to last place, and 0 to ranks 2-3", () => {
    const standings = [
      { playerId: 101, rank: 1, value: 100 },
      { playerId: 102, rank: 2, value: 66.7 },
      { playerId: 103, rank: 3, value: 33.3 },
      { playerId: 104, rank: 4, value: 0 },
    ];
    const teamChars = new Map<number, number[]>([
      [101, [1, 2, 3]],
      [102, [4, 5, 6]],
      [103, [7, 8, 9]],
      [104, [10, 11, 12]],
    ]);
    const changes = computeMattoStatChanges(standings, teamChars, "int", "wis");
    expect(changes).toEqual([
      { characterId: 1, stat: "int", delta: 1 },
      { characterId: 2, stat: "int", delta: 1 },
      { characterId: 3, stat: "int", delta: 1 },
      { characterId: 10, stat: "wis", delta: -1 },
      { characterId: 11, stat: "wis", delta: -1 },
      { characterId: 12, stat: "wis", delta: -1 },
    ]);
  });
});

describe("matto flow", () => {
  it("starts from /matto in the group and DMs a draft card", async () => {
    await register();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/matto"));

    const announce = tg.sentTo(GROUP).map((c) => c.params.text as string).find((t) => t.includes("Daily Mättö alkaa"));
    expect(announce).toBeTruthy();

    const draft = tg.sentTo(anna.id).filter((c) => c.params.reply_markup).at(-1);
    expect(draft?.params.text).toContain("Daily Mättö");
    expect(draft?.params.text).toContain("Hahmo 1/8");
    expect(draft?.params.text).not.toContain("STR ");

    const day = await env.DB.prepare("SELECT day, closed_at FROM matto_days WHERE day = ?").bind(DAY).first();
    expect(day).toEqual({ day: DAY, closed_at: null });

    const offers = await env.DB.prepare("SELECT COUNT(*) AS n FROM matto_offers WHERE day = ? AND player_id = ?")
      .bind(DAY, anna.id)
      .first<{ n: number }>();
    expect(offers?.n).toBe(8);
  });

  it("keeps and skips through a draft until three are chosen", async () => {
    await register();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/matto"));
    await draftFive(anna);

    const team = await env.DB.prepare("SELECT completed_at FROM matto_teams WHERE day = ? AND player_id = ?")
      .bind(DAY, anna.id)
      .first<{ completed_at: string | null }>();
    expect(team?.completed_at).toBeTruthy();

    const kept = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM matto_offers WHERE day = ? AND player_id = ? AND decision IN ('keep', 'forced')",
    )
      .bind(DAY, anna.id)
      .first<{ n: number }>();
    expect(kept?.n).toBe(3);
  });

  it("accepts draft keep/skip as plain text without buttons", async () => {
    await register();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/matto"));
    for (let i = 0; i < 4; i++) {
      await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, i % 2 === 0 ? "pidä" : "ohita"));
    }
    // May need more keeps if skips used — keep until done
    for (let guard = 0; guard < 10; guard++) {
      const team = await env.DB.prepare("SELECT completed_at FROM matto_teams WHERE day = ? AND player_id = ?")
        .bind(DAY, anna.id)
        .first<{ completed_at: string | null }>();
      if (team?.completed_at) break;
      await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, "pidä"));
    }
    const team = await env.DB.prepare("SELECT completed_at FROM matto_teams WHERE day = ? AND player_id = ?")
      .bind(DAY, anna.id)
      .first<{ completed_at: string | null }>();
    expect(team?.completed_at).toBeTruthy();
    const kept = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM matto_offers WHERE day = ? AND player_id = ? AND decision IN ('keep', 'forced')",
    )
      .bind(DAY, anna.id)
      .first<{ n: number }>();
    expect(kept?.n).toBe(3);
  });

  it("opens anonymous voting once everyone has drafted", async () => {
    await register();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/matto"));
    for (const p of PLAYERS) await draftFive(p);

    const row = await env.DB.prepare("SELECT vote_opened_at FROM matto_days WHERE day = ?").bind(DAY).first<{ vote_opened_at: string | null }>();
    expect(row?.vote_opened_at).toBeTruthy();

    const matchups = await env.DB.prepare("SELECT COUNT(*) AS n FROM matto_matchups WHERE day = ?").bind(DAY).first<{ n: number }>();
    expect(matchups?.n).toBe(6);

    const ballot = tg.sentTo(ben.id).find((c) => String(c.params.text).includes("äänestys"));
    expect(ballot?.params.text).toContain("<b>Teema:</b>");
    expect(ballot?.params.text).not.toContain("Teema on salainen");
    expect(ballot?.params.text).not.toContain("STR ");
    expect(ballot?.params.text).not.toContain("Panos:");
    expect(ballot?.params.text).not.toContain(anna.first_name);
    expect(ballot?.params.text).toMatch(/Vastaa <code>.+<\/code> tai <code>.+<\/code>/);
    // 4 players → each judges 3 matchups (not their own)
    expect(ballot?.params.text).toContain("Ottelu 1/3");
  });

  it("accepts votes as plain team-label text", async () => {
    await register();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/matto"));
    for (const p of PLAYERS) await draftFive(p);

    for (const p of PLAYERS) {
      for (let i = 0; i < 3; i++) {
        const ballot = [...tg.calls]
          .reverse()
          .find(
            (c) =>
              (c.method === "sendMessage" || c.method === "editMessageText") &&
              c.params.chat_id === p.id &&
              String(c.params.text).includes("Ottelu"),
          );
        const text = String(ballot?.params.text ?? "");
        const m = /Ottelu \d+\/\d+: ([^<]+) vs ([^\n<]+)/.exec(text.replace(/<[^>]+>/g, ""));
        expect(m).toBeTruthy();
        await handleUpdate(makeCtx(tg, FRI_NOON), dm(p, m![1]!.trim()));
      }
    }

    const closed = await env.DB.prepare("SELECT closed_at FROM matto_days WHERE day = ?").bind(DAY).first<{ closed_at: string | null }>();
    expect(closed?.closed_at).toBeTruthy();
  });

  it("posts revealed results after everyone votes", async () => {
    await register();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/matto"));
    for (const p of PLAYERS) await draftFive(p);

    for (const p of PLAYERS) {
      const messageId = firstBallotMessageId(p.id);
      for (let i = 0; i < 3; i++) {
        const ballot = latestKeyboard(p.id);
        const pick = (ballot.params.reply_markup.inline_keyboard as { callback_data: string }[][])
          .flat()
          .find((b) => b.callback_data.startsWith("mv:"));
        if (!pick) break;
        await handleUpdate(makeCtx(tg, FRI_NOON), tap(p, pick.callback_data, messageId));
      }
    }

    const closed = await env.DB.prepare("SELECT closed_at FROM matto_days WHERE day = ?").bind(DAY).first<{ closed_at: string | null }>();
    expect(closed?.closed_at).toBeTruthy();

    const results = tg.sentTo(GROUP).map((c) => c.params.text as string).find((t) => t.includes("tulokset"));
    expect(results).toContain("Teema:");
    expect(results).toContain("Statsimuutokset:");
    expect(results).toContain(anna.first_name);

    const statChanges = await env.DB.prepare("SELECT COUNT(*) AS n FROM matto_stat_changes WHERE day = ?")
      .bind(DAY)
      .first<{ n: number }>();
    expect(statChanges?.n).toBeGreaterThan(0);

    const placements = await env.DB.prepare("SELECT COUNT(*) AS n FROM placements WHERE day = ? AND category = 'matto'")
      .bind(DAY)
      .first<{ n: number }>();
    expect(placements?.n).toBe(4);
  });

  it("resets an open vote with /mattonollaa and keeps drafts", async () => {
    await register();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/matto"));
    for (const p of PLAYERS) await draftFive(p);

    const beforeTheme = await env.DB.prepare("SELECT theme_id FROM matto_days WHERE day = ?")
      .bind(DAY)
      .first<{ theme_id: number }>();
    expect(beforeTheme?.theme_id).toBeTruthy();

    // Cast one vote so ballots/votes exist
    const messageId = firstBallotMessageId(anna.id);
    const ballot = latestKeyboard(anna.id);
    const pick = (ballot.params.reply_markup.inline_keyboard as { callback_data: string }[][])
      .flat()
      .find((b) => b.callback_data.startsWith("mv:"))!;
    await handleUpdate(makeCtx(tg, FRI_NOON), tap(anna, pick.callback_data, messageId));

    tg.calls.length = 0;
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/mattonollaa"));

    const row = await env.DB.prepare("SELECT vote_opened_at, closed_at, theme_id FROM matto_days WHERE day = ?")
      .bind(DAY)
      .first<{ vote_opened_at: string | null; closed_at: string | null; theme_id: number }>();
    expect(row?.vote_opened_at).toBeTruthy();
    expect(row?.closed_at).toBeNull();
    expect(row?.theme_id).toBe(beforeTheme!.theme_id);

    const votes = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM matto_votes v JOIN matto_matchups m ON m.id = v.matchup_id WHERE m.day = ?",
    )
      .bind(DAY)
      .first<{ n: number }>();
    expect(votes?.n).toBe(0);

    const teams = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM matto_teams WHERE day = ? AND completed_at IS NOT NULL",
    )
      .bind(DAY)
      .first<{ n: number }>();
    expect(teams?.n).toBe(4);

    const fresh = tg.sentTo(ben.id).find((c) => String(c.params.text).includes("äänestys"));
    expect(fresh?.params.text).toContain("<b>Teema:</b>");
    expect(fresh?.params.text).toContain("Ottelu 1/3");

    const ack = tg.sentTo(GROUP).map((c) => c.params.text as string).find((t) => t.includes("nollattu"));
    expect(ack).toBeTruthy();
  });

  it("wipes the whole day with /mattonollaa kaikki", async () => {
    await register();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/matto"));
    for (const p of PLAYERS) await draftFive(p);

    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/mattonollaa kaikki"));

    const day = await env.DB.prepare("SELECT day FROM matto_days WHERE day = ?").bind(DAY).first();
    expect(day).toBeNull();
    const offers = await env.DB.prepare("SELECT COUNT(*) AS n FROM matto_offers WHERE day = ?").bind(DAY).first<{ n: number }>();
    expect(offers?.n).toBe(0);

    const ack = tg.sentTo(GROUP).map((c) => c.params.text as string).find((t) => t.includes("nollattu kokonaan"));
    expect(ack).toBeTruthy();
  });

  it("cancels at draft deadline if fewer than two teams finished", async () => {
    await register();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/matto"));
    await draftFive(anna);

    await tick(makeCtx(tg, FRI_2100));
    const row = await env.DB.prepare("SELECT closed_at, vote_opened_at FROM matto_days WHERE day = ?")
      .bind(DAY)
      .first<{ closed_at: string | null; vote_opened_at: string | null }>();
    expect(row?.closed_at).toBeTruthy();
    expect(row?.vote_opened_at).toBeNull();
  });

  it("shows matto medals on /me without touching overall puzzle score", async () => {
    await register();
    await env.DB.prepare(
      "INSERT INTO placements (day, category, player_id, rank, value) VALUES (?, 'matto', ?, 1, 80)",
    )
      .bind(DAY, anna.id)
      .run();
    await env.DB.prepare(
      "INSERT INTO placements (day, category, player_id, rank, value) VALUES (?, 'overall', ?, 1, 200)",
    )
      .bind(DAY, anna.id)
      .run();

    await handleUpdate(makeCtx(tg, SAT_0001), inGroup(anna, "/me"));
    const me = tg.sentTo(GROUP).at(-1)?.params.text as string;
    expect(me).toContain("Daily Mättö");
    expect(me).toContain("Overall");
  });

  it("plays a full /testimatto game without saving anything to the database", async () => {
    await register();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/testimatto"));

    const announce = tg.sentTo(GROUP).map((c) => c.params.text as string).find((t) => t.includes("(testipeli)"));
    expect(announce).toBeTruthy();

    for (const p of PLAYERS) await draftFive(p);

    for (const p of PLAYERS) {
      const messageId = firstBallotMessageId(p.id);
      for (let i = 0; i < 3; i++) {
        const ballot = latestKeyboard(p.id);
        expect(String(ballot.params.text)).toContain(DAY);
        expect(String(ballot.params.text)).not.toContain(`test:${DAY}`);
        const pick = (ballot.params.reply_markup.inline_keyboard as { callback_data: string }[][])
          .flat()
          .find((b) => b.callback_data.startsWith("mv:"));
        if (!pick) break;
        await handleUpdate(makeCtx(tg, FRI_NOON), tap(p, pick.callback_data, messageId));
      }
    }

    const results = tg.sentTo(GROUP).map((c) => c.params.text as string).find((t) => t.includes("tulokset"));
    expect(results).toContain("(testipeli – ei tallenneta)");
    expect(results).toContain(DAY);
    expect(results).not.toContain(`test:${DAY}`);

    const placements = await env.DB.prepare("SELECT COUNT(*) AS n FROM placements WHERE category = 'matto'").first<{ n: number }>();
    expect(placements?.n).toBe(0);

    const statChanges = await env.DB.prepare("SELECT COUNT(*) AS n FROM matto_stat_changes").first<{ n: number }>();
    expect(statChanges?.n).toBe(0);

    const daysLeft = await env.DB.prepare("SELECT COUNT(*) AS n FROM matto_days").first<{ n: number }>();
    expect(daysLeft?.n).toBe(0);

    const offersLeft = await env.DB.prepare("SELECT COUNT(*) AS n FROM matto_offers").first<{ n: number }>();
    expect(offersLeft?.n).toBe(0);

    const teamsLeft = await env.DB.prepare("SELECT COUNT(*) AS n FROM matto_teams").first<{ n: number }>();
    expect(teamsLeft?.n).toBe(0);

    const matchupsLeft = await env.DB.prepare("SELECT COUNT(*) AS n FROM matto_matchups").first<{ n: number }>();
    expect(matchupsLeft?.n).toBe(0);

    const votesLeft = await env.DB.prepare("SELECT COUNT(*) AS n FROM matto_votes").first<{ n: number }>();
    expect(votesLeft?.n).toBe(0);

    const ballotsLeft = await env.DB.prepare("SELECT COUNT(*) AS n FROM matto_ballots").first<{ n: number }>();
    expect(ballotsLeft?.n).toBe(0);
  });

  it("shows character D&D stats with /statsit", async () => {
    await register();
    const char = await env.DB.prepare("SELECT name FROM matto_characters LIMIT 1").first<{ name: string }>();
    expect(char?.name).toBeTruthy();

    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, `/statsit [[${char!.name}]]`));
    const msg = tg.sentTo(GROUP).at(-1)?.params.text as string;
    expect(msg).toContain(char!.name);
    expect(msg).toMatch(/STR \d+ · DEX \d+ · CON \d+ · INT \d+ · WIS \d+ · CHA \d+/);
  });

  it("removes a character in draft, draws 1 replacement, and subsequent removals skip without extra cards", async () => {
    await register();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/matto"));
    const messageId = firstDraftMessageId(anna.id);

    // 1st removal: replacement card is drawn (8 -> 9 offers)
    await removeNext(anna, messageId);
    const card2 = latestKeyboard(anna.id);
    expect(String(card2.params.text)).toContain("Hahmo 2/9");

    const removed1 = await env.DB.prepare(
      "SELECT character_id FROM matto_removed_characters WHERE player_id = ?",
    )
      .bind(anna.id)
      .all<{ character_id: number }>();
    expect(removed1.results).toHaveLength(1);

    const polls1 = await env.DB.prepare(
      "SELECT id, character_id, status FROM matto_removal_polls WHERE status = 'open'",
    ).all<{ id: number; character_id: number; status: string }>();
    expect(polls1.results).toHaveLength(1);

    const votes1 = await env.DB.prepare(
      "SELECT voter_id, choice FROM matto_removal_votes WHERE poll_id = ?",
    )
      .bind(polls1.results[0]!.id)
      .all<{ voter_id: number; choice: string }>();
    expect(votes1.results).toEqual([{ voter_id: anna.id, choice: "remove" }]);

    const totalOffers1 = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM matto_offers WHERE day = ? AND player_id = ?",
    )
      .bind(DAY, anna.id)
      .first<{ n: number }>();
    expect(totalOffers1?.n).toBe(9);

    // 2nd removal: no extra card drawn (remains 9 offers)
    await removeNext(anna, messageId);
    const card3 = latestKeyboard(anna.id);
    expect(String(card3.params.text)).toContain("Hahmo 3/9");

    const removed2 = await env.DB.prepare(
      "SELECT character_id FROM matto_removed_characters WHERE player_id = ?",
    )
      .bind(anna.id)
      .all<{ character_id: number }>();
    expect(removed2.results).toHaveLength(2);

    const polls2 = await env.DB.prepare(
      "SELECT id, character_id, status FROM matto_removal_polls WHERE status = 'open'",
    ).all<{ id: number; character_id: number; status: string }>();
    expect(polls2.results).toHaveLength(2);

    const totalOffers2 = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM matto_offers WHERE day = ? AND player_id = ?",
    )
      .bind(DAY, anna.id)
      .first<{ n: number }>();
    expect(totalOffers2?.n).toBe(9);

    // Anna keeps 3 cards to complete draft
    for (let i = 0; i < 3; i++) await keepNext(anna, messageId);
    const team = await env.DB.prepare(
      "SELECT completed_at FROM matto_teams WHERE day = ? AND player_id = ?",
    )
      .bind(DAY, anna.id)
      .first<{ completed_at: string | null }>();
    expect(team?.completed_at).toBeTruthy();
  });

  it("allows removing a card when remaining offers equal needed slots if replacement is available", async () => {
    await register();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/matto"));
    const messageId = firstDraftMessageId(anna.id);

    // Keep 2 cards
    await keepNext(anna, messageId);
    await keepNext(anna, messageId);

    // Skip 5 cards (cards 2..6)
    for (let i = 0; i < 5; i++) {
      await skipNext(anna, messageId);
    }

    // Now at card 8 (position 7): kept 2, remaining 1.
    // Because replacement is available, removal is allowed!
    const card7 = latestKeyboard(anna.id);
    expect(String(card7.params.text)).toContain("Pakko ottaa tai poistaa");
    const buttons7 = (card7.params.reply_markup.inline_keyboard as { text: string }[][]).flat();
    expect(buttons7.map((b) => b.text)).toEqual(["✅ Pidä", "🗑️ Poista"]);

    // Remove this card: replacement card (position 8) is drawn.
    // Since replacement is now used and remaining slots equal open slots, position 8 is auto-forced!
    await removeNext(anna, messageId);

    const card8Offer = await env.DB.prepare(
      "SELECT decision FROM matto_offers WHERE day = ? AND player_id = ? AND position = 8",
    )
      .bind(DAY, anna.id)
      .first<{ decision: string }>();
    expect(card8Offer?.decision).toBe("forced");

    const team = await env.DB.prepare(
      "SELECT completed_at FROM matto_teams WHERE day = ? AND player_id = ?",
    )
      .bind(DAY, anna.id)
      .first<{ completed_at: string | null }>();
    expect(team?.completed_at).toBeTruthy();
  });

  it("runs group removal vote upon mättö close and retires or keeps nominated characters", async () => {
    await register();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/matto"));

    // Anna removes 2 characters then keeps 3
    const annaDraftId = firstDraftMessageId(anna.id);
    await removeNext(annaDraftId ? anna : anna, annaDraftId);
    await removeNext(annaDraftId ? anna : anna, annaDraftId);
    for (let i = 0; i < 3; i++) await keepNext(anna, annaDraftId);

    // Ben, Chris, Dan draft normally
    for (const p of [ben, chris, dan]) await draftFive(p);

    // Everyone votes in matchups
    for (const p of PLAYERS) {
      const messageId = firstBallotMessageId(p.id);
      for (let i = 0; i < 3; i++) {
        const ballot = latestKeyboard(p.id);
        const pick = (ballot.params.reply_markup.inline_keyboard as { callback_data: string }[][])
          .flat()
          .find((b) => b.callback_data.startsWith("mv:"));
        if (!pick) break;
        await handleUpdate(makeCtx(tg, FRI_NOON), tap(p, pick.callback_data, messageId));
      }
    }

    // Results are posted, followed by the removal vote message in the group
    const removalMsg = tg.sentTo(GROUP).find((c) => String(c.params.text).includes("poistoäänestys"));
    expect(removalMsg).toBeTruthy();
    expect(String(removalMsg?.params.text)).toContain("2026-10-23");
    expect(String(removalMsg?.params.text)).toContain("Poistuu kaikilta, jos vähintään 3/4 äänestää 🗑️");

    const openPolls = await env.DB.prepare(
      "SELECT id, character_id FROM matto_removal_polls WHERE day = ? ORDER BY id",
    )
      .bind(DAY)
      .all<{ id: number; character_id: number }>();
    expect(openPolls.results).toHaveLength(2);
    const [poll1, poll2] = openPolls.results;

    // For poll1: Ben and Chris vote remove (3/4 remove votes -> retired!)
    const msgId = removalMsg!.result.message_id as number;
    await handleUpdate(makeCtx(tg, FRI_NOON), tap(ben, `mp:${poll1!.id}:r`, msgId));
    await handleUpdate(makeCtx(tg, FRI_NOON), tap(chris, `mp:${poll1!.id}:r`, msgId));

    const poll1Db = await env.DB.prepare("SELECT status FROM matto_removal_polls WHERE id = ?")
      .bind(poll1!.id)
      .first<{ status: string }>();
    expect(poll1Db?.status).toBe("retired");

    const char1 = await env.DB.prepare("SELECT retired_at FROM matto_characters WHERE id = ?")
      .bind(poll1!.character_id)
      .first<{ retired_at: string | null }>();
    expect(char1?.retired_at).toBeTruthy();

    // For poll2: Ben and Chris vote keep (2/4 keep votes -> kept!)
    await handleUpdate(makeCtx(tg, FRI_NOON), tap(ben, `mp:${poll2!.id}:k`, msgId));
    await handleUpdate(makeCtx(tg, FRI_NOON), tap(chris, `mp:${poll2!.id}:k`, msgId));

    const poll2Db = await env.DB.prepare("SELECT status FROM matto_removal_polls WHERE id = ?")
      .bind(poll2!.id)
      .first<{ status: string }>();
    expect(poll2Db?.status).toBe("kept");

    const char2 = await env.DB.prepare("SELECT retired_at FROM matto_characters WHERE id = ?")
      .bind(poll2!.character_id)
      .first<{ retired_at: string | null }>();
    expect(char2?.retired_at).toBeNull();

    // Check statsit shows retired status
    const char1Row = await env.DB.prepare("SELECT name FROM matto_characters WHERE id = ?")
      .bind(poll1!.character_id)
      .first<{ name: string }>();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, `/statsit [[${char1Row!.name}]]`));
    const statsitMsg = tg.sentTo(GROUP).at(-1)?.params.text as string;
    expect(statsitMsg).toContain("poistettu pelistä");
  });

  it("handles testipeli (/testimatto) removals and posts removal poll with (testipelistä)", async () => {
    await register();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/testimatto"));

    const messageId = firstDraftMessageId(anna.id);
    await removeNext(anna, messageId);
    for (let i = 0; i < 3; i++) await keepNext(anna, messageId);
    for (const p of [ben, chris, dan]) await draftFive(p);

    // Vote in test matchups
    for (const p of PLAYERS) {
      const bId = firstBallotMessageId(p.id);
      for (let i = 0; i < 3; i++) {
        const ballot = latestKeyboard(p.id);
        const pick = (ballot.params.reply_markup.inline_keyboard as { callback_data: string }[][])
          .flat()
          .find((b) => b.callback_data.startsWith("mv:"));
        if (!pick) break;
        await handleUpdate(makeCtx(tg, FRI_NOON), tap(p, pick.callback_data, bId));
      }
    }

    // Removal poll posted to group with (testipelistä)
    const removalMsg = tg.sentTo(GROUP).find((c) => String(c.params.text).includes("poistoäänestys"));
    expect(removalMsg).toBeTruthy();
    expect(String(removalMsg?.params.text)).toContain("(testipelistä)");

    // Even though test game was wiped, personal removal and removal poll are kept!
    const removedCount = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM matto_removed_characters WHERE player_id = ?",
    )
      .bind(anna.id)
      .first<{ n: number }>();
    expect(removedCount?.n).toBe(1);

    const pollCount = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM matto_removal_polls",
    ).first<{ n: number }>();
    expect(pollCount?.n).toBe(1);
  });

  it("rejects removal votes from unregistered users", async () => {
    await register();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/matto"));
    const messageId = firstDraftMessageId(anna.id);
    await removeNext(anna, messageId);
    for (let i = 0; i < 3; i++) await keepNext(anna, messageId);
    for (const p of [ben, chris, dan]) await draftFive(p);

    // Close mättö by voting
    for (const p of PLAYERS) {
      const bId = firstBallotMessageId(p.id);
      for (let i = 0; i < 3; i++) {
        const ballot = latestKeyboard(p.id);
        const pick = (ballot.params.reply_markup.inline_keyboard as { callback_data: string }[][])
          .flat()
          .find((b) => b.callback_data.startsWith("mv:"));
        if (!pick) break;
        await handleUpdate(makeCtx(tg, FRI_NOON), tap(p, pick.callback_data, bId));
      }
    }

    const poll = await env.DB.prepare("SELECT id FROM matto_removal_polls LIMIT 1").first<{ id: number }>();
    expect(poll).toBeTruthy();

    const stranger: User = { id: 777777, is_bot: false, first_name: "Tuntematon" };
    await handleUpdate(makeCtx(tg, FRI_NOON), tap(stranger, `mp:${poll!.id}:r`, 9999));
    const answer = tg.calls.find(
      (c) => c.method === "answerCallbackQuery" && String(c.params.text).includes("Vain rekisteröityneet"),
    );
    expect(answer).toBeTruthy();
  });
});

describe("Daily Mättö stat analysis commands (/mattoranking & /topstat)", () => {
  const makeChar = (
    id: number,
    name: string,
    stats: Partial<Pick<CharacterRow, "str" | "dex" | "con" | "int" | "wis" | "cha">> = {},
    retired_at: string | null = null,
  ): CharacterRow => ({
    id,
    name,
    strength: "strong",
    str: stats.str ?? 10,
    dex: stats.dex ?? 10,
    con: stats.con ?? 10,
    int: stats.int ?? 10,
    wis: stats.wis ?? 10,
    cha: stats.cha ?? 10,
    retired_at,
  });

  beforeEach(async () => {
    await env.DB.prepare("UPDATE matto_characters SET str = 10, dex = 10, con = 10, int = 10, wis = 10, cha = 10").run();
  });

  it("parseStatArg supports English codes and Finnish names", () => {
    expect(parseStatArg("STR")).toBe("str");
    expect(parseStatArg("voima")).toBe("str");
    expect(parseStatArg("dex")).toBe("dex");
    expect(parseStatArg("ketteryys")).toBe("dex");
    expect(parseStatArg("con")).toBe("con");
    expect(parseStatArg("kestävyys")).toBe("con");
    expect(parseStatArg("kestavyys")).toBe("con");
    expect(parseStatArg("INT")).toBe("int");
    expect(parseStatArg("äly")).toBe("int");
    expect(parseStatArg("alykkyys")).toBe("int");
    expect(parseStatArg("wis")).toBe("wis");
    expect(parseStatArg("viisaus")).toBe("wis");
    expect(parseStatArg("cha")).toBe("cha");
    expect(parseStatArg("karisma")).toBe("cha");
    expect(parseStatArg("tuntematon")).toBeNull();
  });

  it("formatOtherStats lists the remaining 5 stats in order without repeating excluded stat", () => {
    const c = makeChar(1, "Test", { str: 12, dex: 11, con: 10, int: 9, wis: 13, cha: 8 });
    expect(formatOtherStats(c, "str")).toBe("DEX 11 · CON 10 · INT 9 · WIS 13 · CHA 8");
    expect(formatOtherStats(c, "wis")).toBe("STR 12 · DEX 11 · CON 10 · INT 9 · CHA 8");
  });

  it("rankStrongestWeakest separates strongest (>60) and weakest (<60), excludes retired/untouched, and tracks ties", () => {
    const chars: CharacterRow[] = [
      makeChar(1, "Vahva1", { str: 12, dex: 11 }), // 63
      makeChar(2, "Vahva2", { str: 12 }), // 62
      makeChar(3, "Vahva3", { dex: 11, con: 11 }), // 62 (max single 11 < Vahva2's 12)
      makeChar(4, "Vahva4", { int: 11 }), // 61
      makeChar(5, "Vahva5", { wis: 11 }), // 61
      makeChar(6, "Vahva6", { cha: 11 }), // 61 (tied at rank 5 total=61)
      makeChar(7, "Poistettu", { str: 15 }, "2026-11-30T00:00:00Z"), // retired, excluded
      makeChar(8, "Koskematon"), // 60, untouched
      makeChar(9, "NetNolla", { str: 11, dex: 9 }), // 60, changed but net 0
      makeChar(10, "Heikko1", { str: 8, con: 9 }), // 57
      makeChar(11, "Heikko2", { wis: 8 }), // 58
      makeChar(12, "Heikko3", { int: 9, cha: 9 }), // 58 (min single 9 > Heikko2's 8)
      makeChar(13, "Heikko4", { dex: 9 }), // 59
    ];

    const res = rankStrongestWeakest(chars, 5);
    expect(res.changedCount).toBe(11);
    expect(res.strongest.map((e) => e.character.name)).toEqual(["Vahva1", "Vahva2", "Vahva3", "Vahva4", "Vahva5"]);
    expect(res.strongestTiesAtCutoff).toBe(1);
    expect(res.weakest.map((e) => e.character.name)).toEqual(["Heikko1", "Heikko2", "Heikko3", "Heikko4"]);
    expect(res.weakestTiesAtCutoff).toBe(0);
  });

  it("rankByStat handles top and bottom modes, breaks ties by total, and excludes retired", () => {
    const chars: CharacterRow[] = [
      makeChar(1, "A", { str: 12, dex: 10 }), // STR 12, total 62
      makeChar(2, "B", { str: 12, dex: 11 }), // STR 12, total 63 -> beats A
      makeChar(3, "C", { str: 11, dex: 11 }), // STR 11, total 62
      makeChar(4, "D", { str: 11, dex: 10 }), // STR 11, total 61
      makeChar(5, "E", { str: 11, dex: 9 }), // STR 11, total 60
      makeChar(6, "F", { str: 11, dex: 9 }), // STR 11, total 60 (tied at cutoff)
      makeChar(7, "G", { str: 15 }, "2026-11-30T00:00:00Z"), // retired
      makeChar(8, "H", { str: 9, con: 9 }), // STR 9, total 58
      makeChar(9, "I", { str: 9, con: 10 }), // STR 9, total 59
    ];

    const top = rankByStat(chars, "str", "top", 5);
    expect(top.entries.map((e) => e.character.name)).toEqual(["B", "A", "C", "D", "E"]);
    expect(top.tiesAtCutoff).toBe(1);

    const bot = rankByStat(chars, "str", "bottom", 5);
    expect(bot.entries.map((e) => e.character.name)).toEqual(["H", "I"]);
    expect(bot.tiesAtCutoff).toBe(0);
  });

  it("/mattoranking reports baseline message when no stats have changed", async () => {
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/mattoranking"));
    const text = tg.lastTextTo(GROUP);
    expect(text).toContain("Daily Mättö · Hahmoranking");
    expect(text).toContain("eivät ole vielä muuttuneet");
  });

  it("/mattoranking renders separate Top 5 strongest and weakest lists, excludes retired, and formats ISO-8601 date", async () => {
    const { results: chars } = await env.DB.prepare("SELECT id, name FROM matto_characters ORDER BY id LIMIT 13").all<{
      id: number;
      name: string;
    }>();
    expect(chars.length).toBeGreaterThanOrEqual(13);

    // 6 strongest (>60), 1 retired high-stat char, 5 weakest (<60), 1 net-0
    await env.DB.batch([
      env.DB.prepare("UPDATE matto_characters SET str = 12, dex = 11 WHERE id = ?").bind(chars[0]!.id), // +3 (63)
      env.DB.prepare("UPDATE matto_characters SET con = 12 WHERE id = ?").bind(chars[1]!.id), // +2 (62)
      env.DB.prepare("UPDATE matto_characters SET wis = 11 WHERE id = ?").bind(chars[2]!.id), // +1 (61)
      env.DB.prepare("UPDATE matto_characters SET int = 11 WHERE id = ?").bind(chars[3]!.id), // +1 (61)
      env.DB.prepare("UPDATE matto_characters SET cha = 11 WHERE id = ?").bind(chars[4]!.id), // +1 (61)
      env.DB.prepare("UPDATE matto_characters SET dex = 11 WHERE id = ?").bind(chars[5]!.id), // +1 (61) -> 6th strongest
      env.DB.prepare("UPDATE matto_characters SET str = 18, retired_at = '2026-11-29T12:00:00Z' WHERE id = ?").bind(chars[6]!.id),
      env.DB.prepare("UPDATE matto_characters SET str = 8, con = 9 WHERE id = ?").bind(chars[7]!.id), // -3 (57)
      env.DB.prepare("UPDATE matto_characters SET dex = 8 WHERE id = ?").bind(chars[8]!.id), // -2 (58)
      env.DB.prepare("UPDATE matto_characters SET wis = 9 WHERE id = ?").bind(chars[9]!.id), // -1 (59)
      env.DB.prepare("UPDATE matto_characters SET int = 9 WHERE id = ?").bind(chars[10]!.id), // -1 (59)
      env.DB.prepare("UPDATE matto_characters SET cha = 9 WHERE id = ?").bind(chars[11]!.id), // -1 (59)
      env.DB.prepare("UPDATE matto_characters SET str = 11, dex = 9 WHERE id = ?").bind(chars[12]!.id), // net 0 (60)
      env.DB.prepare("INSERT INTO matto_stat_changes (day, character_id, stat, delta) VALUES ('2026-11-30', ?, 'str', 1)").bind(chars[0]!.id),
    ]);

    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/mattoranking"));
    const groupText = tg.lastTextTo(GROUP);
    expect(groupText).toContain("Top 5 vahvimmat");
    expect(groupText).toContain("Top 5 heikoimmat");
    expect(groupText).toContain("12 hahmoa muuttunut (1 mättö, viimeisin 2026-11-30)");
    expect(groupText).toContain("63</b> (+3)");
    expect(groupText).toContain("57</b> (-3)");
    expect(groupText).toContain("(+1 muuta tasoissa)");
    expect(groupText).not.toContain(chars[6]!.name);

    // Alias /mattotop works in private chat too
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, "/mattotop"));
    const dmText = tg.lastTextTo(anna.id);
    expect(dmText).toContain("Daily Mättö · Hahmoranking");
    expect(dmText).toContain("Top 5 vahvimmat");
  });

  it("/topstat handles overview, Finnish/English stat queries, pohja mode, and invalid input", async () => {
    const { results: chars } = await env.DB.prepare("SELECT id, name FROM matto_characters ORDER BY id LIMIT 4").all<{
      id: number;
      name: string;
    }>();

    await env.DB.batch([
      env.DB.prepare("UPDATE matto_characters SET str = 12, wis = 11 WHERE id = ?").bind(chars[0]!.id), // STR 12, total 63
      env.DB.prepare("UPDATE matto_characters SET str = 11, cha = 11 WHERE id = ?").bind(chars[1]!.id), // STR 11, total 62
      env.DB.prepare("UPDATE matto_characters SET str = 9, con = 9 WHERE id = ?").bind(chars[2]!.id), // STR 9, total 58
    ]);

    // No arguments -> 6-stat leader overview
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/topstat"));
    const overview = tg.lastTextTo(GROUP);
    expect(overview).toContain("Statsien kärkihahmot");
    expect(overview).toContain("STR</b> (Voima)");
    expect(overview).toContain("ei vielä yli 10");

    // /topstat str -> Top 5 STR with remaining 5 stats in <code>
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/topstat str"));
    const strTop = tg.lastTextTo(GROUP);
    expect(strTop).toContain("Top 5 STR (Voima)");
    expect(strTop).toContain("STR 12</b> (yht. 63, +3)");
    expect(strTop).toContain("<code>DEX 10 · CON 10 · INT 10 · WIS 11 · CHA 10</code>");
    expect(strTop).not.toContain("<code>STR ");

    // Finnish stat name + alias /statstop in DM
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, "/statstop viisaus"));
    const wisTop = tg.lastTextTo(anna.id);
    expect(wisTop).toContain("Top 5 WIS (Viisaus)");
    expect(wisTop).toContain("WIS 11</b> (yht. 63, +3)");
    expect(wisTop).toContain("<code>STR 12 · DEX 10 · CON 10 · INT 10 · CHA 10</code>");

    // Bottom mode (/topstat str pohja)
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/topstat str pohja"));
    const strBot = tg.lastTextTo(GROUP);
    expect(strBot).toContain("Pohja 5 STR (Voima)");
    expect(strBot).toContain("STR 9</b> (yht. 58, -2)");
    expect(strBot).toContain("<code>DEX 10 · CON 9 · INT 10 · WIS 10 · CHA 10</code>");

    // Bottom mode when no character < 10
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/topstat wis pohja"));
    expect(tg.lastTextTo(GROUP)).toContain("Ei vielä hahmoja alle lähtötason (10) statsissa WIS.");

    // Invalid stat
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/topstat höpö"));
    expect(tg.lastTextTo(GROUP)).toContain('Tuntematon statsi "höpö"');
  });
});

describe("Daily Mättö Christmas & New Year seasonal theme", () => {
  async function draftThreeAt(user: User, nowIso: string): Promise<void> {
    const messageId = firstDraftMessageId(user.id);
    for (let i = 0; i < 3; i++) {
      const card = latestKeyboard(user.id);
      const keep = (card.params.reply_markup.inline_keyboard as { callback_data: string }[][])
        .flat()
        .find((b) => b.callback_data.startsWith("mk:"))!;
      await handleUpdate(makeCtx(tg, nowIso), tap(user, keep.callback_data, messageId));
    }
  }

  async function voteAllAt(nowIso: string): Promise<void> {
    for (const p of PLAYERS) {
      const messageId = firstBallotMessageId(p.id);
      for (let i = 0; i < 3; i++) {
        const ballot = latestKeyboard(p.id);
        const pick = (ballot.params.reply_markup.inline_keyboard as { callback_data: string }[][])
          .flat()
          .find((b) => b.callback_data.startsWith("mv:"));
        if (!pick) break;
        await handleUpdate(makeCtx(tg, nowIso), tap(p, pick.callback_data, messageId));
      }
    }
  }

  it("detects seasonal periods and tags across calendar boundaries and test keys", () => {
    expect(mattoSeasonForDay("2026-10-23")).toBeNull();
    expect(mattoSeasonTagForDay("2026-10-23")).toBeNull();
    expect(mattoSeasonForDay("2026-11-30")).toBeNull();
    expect(mattoSeasonTagForDay("2026-11-30")).toBeNull();

    expect(mattoSeasonForDay("2026-12-01")).toBe("advent");
    expect(mattoSeasonTagForDay("2026-12-01")).toBe("12-01");
    expect(mattoSeasonTheme("2026-12-01")).toEqual({
      season: "advent",
      emoji: "🎄",
      label: "Jouluteema",
      themeEmoji: "🎄",
    });

    expect(mattoSeasonForDay("2026-12-23")).toBe("advent");
    expect(mattoSeasonTagForDay("2026-12-23")).toBe("12-23");

    expect(mattoSeasonForDay("2026-12-24")).toBe("christmas");
    expect(mattoSeasonTagForDay("2026-12-24")).toBe("12-24");
    expect(mattoSeasonForDay("test:2026-12-24")).toBe("christmas");
    expect(mattoSeasonTagForDay("test:2026-12-24")).toBe("12-24");
    expect(mattoSeasonTheme("2026-12-25")).toEqual({
      season: "christmas",
      emoji: "🎅",
      label: "Joulumättö",
      themeEmoji: "🎁",
    });
    expect(mattoSeasonForDay("2026-12-26")).toBe("christmas");

    expect(mattoSeasonForDay("2026-12-27")).toBe("valipaivat");
    expect(mattoSeasonForDay("2026-12-30")).toBe("valipaivat");
    expect(mattoSeasonTheme("2026-12-28")).toEqual({
      season: "valipaivat",
      emoji: "❄️",
      label: "Välipäivämättö",
      themeEmoji: "❄️",
    });

    expect(mattoSeasonForDay("2026-12-31")).toBe("new_year");
    expect(mattoSeasonTagForDay("2026-12-31")).toBe("12-31");
    expect(mattoSeasonForDay("2027-01-01")).toBe("new_year");
    expect(mattoSeasonTagForDay("2027-01-01")).toBe("01-01");
    expect(mattoSeasonTheme("2027-01-01")).toEqual({
      season: "new_year",
      emoji: "🎆",
      label: "Uudenvuodenmättö",
      themeEmoji: "🎆",
    });

    expect(mattoSeasonForDay("2027-01-02")).toBeNull();
    expect(mattoSeasonTagForDay("2027-01-02")).toBeNull();
  });

  it("seeds >= 3 unique valid Finnish themes per day for 12-01..12-31 and 01-01 without regional dates", async () => {
    const expectedTags: string[] = [];
    for (let d = 1; d <= 31; d++) {
      expectedTags.push(`12-${String(d).padStart(2, "0")}`);
    }
    expectedTags.push("01-01");

    const { results } = await env.DB.prepare(
      "SELECT text, kind, win_stat, lose_stat, season_tag FROM matto_themes WHERE season_tag IS NOT NULL",
    ).all<{ text: string; kind: string; win_stat: string; lose_stat: string; season_tag: string }>();

    const counts = new Map<string, number>();
    const validStats = new Set(["str", "dex", "con", "int", "wis", "cha"]);
    for (const row of results) {
      expect(["serious", "funny"]).toContain(row.kind);
      expect(validStats.has(row.win_stat)).toBe(true);
      expect(validStats.has(row.lose_stat)).toBe(true);
      expect(row.text).not.toMatch(/\b\d{1,2}\.\d{1,2}\./);
      counts.set(row.season_tag, (counts.get(row.season_tag) ?? 0) + 1);
    }

    for (const tag of expectedTags) {
      expect(counts.get(tag) ?? 0, `season_tag ${tag} should have at least 3 themes`).toBeGreaterThanOrEqual(3);
    }
  });

  it("uses the same stat for win and lose stakes in every theme, with the old values backed up", async () => {
    const mismatched = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM matto_themes WHERE lose_stat <> win_stat",
    ).first<{ n: number }>();
    expect(mismatched?.n).toBe(0);

    const backup = await env.DB.prepare(
      `SELECT COUNT(*) AS n, SUM(b.lose_stat <> b.win_stat) AS differed
       FROM matto_theme_stakes_backup b JOIN matto_themes t ON t.id = b.theme_id AND t.win_stat = b.win_stat`,
    ).first<{ n: number; differed: number }>();
    const themes = await env.DB.prepare("SELECT COUNT(*) AS n FROM matto_themes").first<{ n: number }>();
    expect(backup?.n).toBe(themes?.n);
    expect(backup?.differed).toBeGreaterThan(0);
  });

  it("runs seasonal games with matching day themes and festive emoji copy across periods", async () => {
    const cases = [
      { day: "2026-12-11", now: "2026-12-11T10:00:00Z", tag: "12-11", emoji: "🎄", label: "Jouluteema", cardEmoji: "🎁" },
      { day: "2026-12-24", now: "2026-12-24T10:00:00Z", tag: "12-24", emoji: "🎅", label: "Joulumättö", cardEmoji: "🎁" },
      { day: "2026-12-28", now: "2026-12-28T10:00:00Z", tag: "12-28", emoji: "❄️", label: "Välipäivämättö", cardEmoji: "🎁" },
      { day: "2026-12-31", now: "2026-12-31T10:00:00Z", tag: "12-31", emoji: "🎆", label: "Uudenvuodenmättö", cardEmoji: "🧨" },
      { day: "2027-01-01", now: "2027-01-01T10:00:00Z", tag: "01-01", emoji: "🎆", label: "Uudenvuodenmättö", cardEmoji: "🧨" },
    ];

    for (const c of cases) {
      await resetDb();
      tg = new FakeTelegram();
      await env.DB.prepare(
        "INSERT INTO settings (key, value) VALUES ('bot_username', ?), ('bot_id', '999'), ('command_menus', ?), ('group_chat_id', ?)",
      )
        .bind(BOT_USERNAME, COMMAND_MENUS, String(GROUP))
        .run();

      await register(c.now);
      await handleUpdate(makeCtx(tg, c.now), inGroup(anna, "/matto"));

      const picked = await env.DB.prepare(
        "SELECT t.season_tag FROM matto_days d JOIN matto_themes t ON t.id = d.theme_id WHERE d.day = ?",
      )
        .bind(c.day)
        .first<{ season_tag: string | null }>();
      expect(picked?.season_tag).toBe(c.tag);

      const announce = tg.sentTo(GROUP).map((m) => String(m.params.text)).find((t) => t.includes("alkaa!"));
      expect(announce).toContain(c.emoji);
      expect(announce).toContain(c.label);

      const draftCard = tg.sentTo(anna.id).filter((m) => m.params.reply_markup).at(-1);
      expect(String(draftCard?.params.text)).toContain(c.emoji);
      expect(String(draftCard?.params.text)).toContain(c.label);
      expect(String(draftCard?.params.text)).toContain(`${c.cardEmoji} Hahmo 1/8`);

      for (const p of PLAYERS) await draftThreeAt(p, c.now);

      const ballot = tg.sentTo(ben.id).find((m) => String(m.params.text).includes("äänestys"));
      expect(String(ballot?.params.text)).toContain(c.emoji);
      expect(String(ballot?.params.text)).toContain(c.label);
      expect(String(ballot?.params.text)).toContain("<b>Teema:</b>");

      await voteAllAt(c.now);

      const results = tg.sentTo(GROUP).map((m) => String(m.params.text)).find((t) => t.includes("tulokset"));
      expect(results).toContain(c.emoji);
      expect(results).toContain(c.label);
      expect(results).toContain("<b>Teema:</b>");
    }
  });

  it("strips test: prefix for /testimatto on Christmas Eve and excludes seasonal themes outside Dec 1–Jan 1", async () => {
    await register("2026-12-24T10:00:00Z");
    await handleUpdate(makeCtx(tg, "2026-12-24T10:00:00Z"), inGroup(anna, "/testimatto"));

    const testPicked = await env.DB.prepare(
      "SELECT t.season_tag FROM matto_days d JOIN matto_themes t ON t.id = d.theme_id WHERE d.day = ?",
    )
      .bind("test:2026-12-24")
      .first<{ season_tag: string | null }>();
    expect(testPicked?.season_tag).toBe("12-24");

    const announce = tg.sentTo(GROUP).map((m) => String(m.params.text)).find((t) => t.includes("(testipeli)"));
    expect(announce).toContain("🎅");
    expect(announce).toContain("Joulumättö");

    // Outside season (2026-10-23): standard theme (season_tag IS NULL) and standard copy
    await resetDb();
    tg = new FakeTelegram();
    await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES ('bot_username', ?), ('bot_id', '999'), ('command_menus', ?), ('group_chat_id', ?)",
    )
      .bind(BOT_USERNAME, COMMAND_MENUS, String(GROUP))
      .run();
    await register(FRI_NOON);
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/matto"));

    const regularPicked = await env.DB.prepare(
      "SELECT t.season_tag FROM matto_days d JOIN matto_themes t ON t.id = d.theme_id WHERE d.day = ?",
    )
      .bind(DAY)
      .first<{ season_tag: string | null }>();
    expect(regularPicked?.season_tag).toBeNull();

    const regularAnnounce = tg.sentTo(GROUP).map((m) => String(m.params.text)).find((t) => t.includes("alkaa!"));
    expect(regularAnnounce).toContain("⚔️ <b>Daily Mättö alkaa!</b>");
  });
});
