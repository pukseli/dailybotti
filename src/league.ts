// Weekly league. Every Monday-to-Sunday week is a season: the days' overall points add up, a day you skip counts
// as 0, and on Monday everyone starts from zero again. Showing up every day can win the week without winning many
// days, so the players at the bottom of the all-time table still have something to play for.
//
// A finished season is saved like any other placement (category "league", under the week's Monday), so /leaderboard
// and /me count the titles. Two settings keep track: league_since, the first week the group saw the league (seasons
// before it are worked out quietly, so the history fills in without a flood of posts), and league_closed_through,
// the Monday of the last season that has been closed.

import { enqueueAiJob } from "./ai_bridge";
import { dayIsClosed, sendToGroup, today, type Ctx } from "./chat";
import { allPlayers, getDay, resultsForDay, savePlacements, setSetting, type Settings } from "./db";
import { GAMES } from "./games";
import { displayNames, escapeHtml, fit } from "./render";
import { overallValue, placeMark, rank } from "./scoring";
import { addDays, daysBetween, isoWeek, weekMonday } from "./time";

/** The most a single day can add: each game as a percentage of its max. */
export const DAY_MAX = GAMES.length * 100;

export interface LeagueRow {
  playerId: number;
  points: number;
  days: number;
  wins: number;
  rank: number;
}

async function readSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Overall points, days played and daily wins of each player in the week, from the days already closed. */
async function weekTotals(db: D1Database, monday: string): Promise<Map<number, Omit<LeagueRow, "playerId" | "rank">>> {
  const { results } = await db
    .prepare(
      `SELECT player_id, SUM(value) AS points, COUNT(*) AS days, SUM(rank = 1) AS wins FROM placements
       WHERE category = 'overall' AND day BETWEEN ? AND ? GROUP BY player_id`,
    )
    .bind(monday, addDays(monday, 6))
    .all<{ player_id: number; points: number; days: number; wins: number }>();
  return new Map(results.map((r) => [r.player_id, { points: r.points, days: r.days, wins: r.wins }]));
}

function ranked(totals: Map<number, Omit<LeagueRow, "playerId" | "rank">>): LeagueRow[] {
  const standings = rank([...totals].map(([playerId, t]) => ({ playerId, value: round1(t.points) })));
  return standings.map((s) => ({ playerId: s.playerId, ...totals.get(s.playerId)!, points: s.value, rank: s.rank }));
}

/**
 * This week's table for /viikko: the closed days plus today's results so far, with everyone in the group listed,
 * so a player who hasn't played this week sees how far there is to go.
 */
export async function currentStandings(ctx: Ctx): Promise<{ rows: LeagueRow[]; withToday: boolean }> {
  const day = today(ctx);
  const monday = weekMonday(day);
  const totals = await weekTotals(ctx.db, monday);

  let withToday = false;
  if (!(await getDay(ctx.db, day))?.finalized_at) {
    const results = await resultsForDay(ctx.db, day);
    for (const id of new Set(results.map((r) => r.player_id))) {
      const points = overallValue(
        results.filter((r) => r.player_id === id).map((r) => ({ playerId: id, game: r.game, score: r.score, maxScore: r.max_score })),
      );
      const t = totals.get(id) ?? { points: 0, days: 0, wins: 0 };
      totals.set(id, { ...t, points: t.points + points, days: t.days + 1 });
      withToday = true;
    }
  }
  for (const p of await allPlayers(ctx.db)) if (!totals.has(p.id)) totals.set(p.id, { points: 0, days: 0, wins: 0 });
  return { rows: ranked(totals), withToday };
}

// ---------- texts ----------

function weekName(monday: string): string {
  return `viikko ${isoWeek(monday)}`;
}

function closesOnSunday(closeTime: string): string {
  return closeTime === "00:00" ? "sunnuntaina keskiyöllä" : `sunnuntaina klo ${closeTime}`;
}

function gap(rows: LeagueRow[], row: LeagueRow): string {
  const lead = rows[0]!.points - row.points;
  return lead > 0 ? `−${lead.toFixed(1)}` : "";
}

function line(rows: LeagueRow[], row: LeagueRow, names: Map<number, string>, extras: string[]): string {
  const name = escapeHtml(names.get(row.playerId) ?? `Pelaaja ${row.playerId}`);
  return [`${placeMark(row.rank)} ${name}`, row.points.toFixed(1), ...extras, gap(rows, row)].filter(Boolean).join(" · ");
}

function pointsLeft(daysLeft: number): string {
  if (daysLeft <= 0) return "Tämä oli kauden viimeinen päivä.";
  return `Jäljellä ${daysLeft} ${daysLeft === 1 ? "päivä" : "päivää"}, eli enintään ${daysLeft * DAY_MAX} pistettä kullekin.`;
}

/** The short table under each day's podium. */
export function renderLeagueBlock(monday: string, rows: LeagueRow[], names: Map<number, string>, daysLeft: number): string {
  return [
    `📅 <b>Viikkoliiga</b> · ${weekName(monday)}`,
    ...rows.map((r) => line(rows, r, names, [])),
    pointsLeft(daysLeft),
  ].join("\n");
}

/** /viikko */
export function renderLeague(opts: {
  monday: string;
  rows: LeagueRow[];
  names: Map<number, string>;
  daysLeft: number;
  withToday: boolean;
  closeTime: string;
  lastChampion: string | null;
}): string {
  const { monday, rows, names } = opts;
  const lines = [
    `📅 <b>Viikkoliiga · ${weekName(monday)}</b>`,
    `${monday} – ${addDays(monday, 6)} · kausi päättyy ${closesOnSunday(opts.closeTime)}`,
    "",
    ...rows.map((r) => line(rows, r, names, [`${r.days} pv`])),
    "",
    pointsLeft(opts.daysLeft),
  ];
  if (opts.withToday) lines.push("<i>Mukana tämän päivän tähänastiset tulokset.</i>");
  lines.push(
    `Pisteet: päivien kokonaispisteet yhteen (enintään ${DAY_MAX} päivässä). Väliin jäänyt päivä on 0, joten jokainen pelattu päivä kuroo eroa kiinni.`,
  );
  if (opts.lastChampion) lines.push("", `Viime viikon mestari: <b>${escapeHtml(opts.lastChampion)}</b>`);
  return fit(lines);
}

function renderSeasonEnd(monday: string, rows: LeagueRow[], names: Map<number, string>): string {
  const champions = rows.filter((r) => r.rank === 1).map((r) => `<b>${escapeHtml(names.get(r.playerId) ?? `Pelaaja ${r.playerId}`)}</b>`);
  return fit([
    `🏆 <b>Viikkoliiga · ${weekName(monday)} päättyi</b>`,
    `${monday} – ${addDays(monday, 6)}`,
    "",
    ...rows.map((r) => line(rows, r, names, [`${r.days} pv`, `${r.wins} ${r.wins === 1 ? "päivävoitto" : "päivävoittoa"}`])),
    "",
    `Viikon ${champions.length > 1 ? "mestarit" : "mestari"}: ${champions.join(" ja ")} 🎉`,
    "Uusi kausi alkoi, ja kaikki aloittavat nollasta. Tilanne: /viikko",
  ]);
}

// ---------- the season's flow ----------

/** The table under a day's podium, or null on the season's last day once it has closed (the season post follows). */
export async function leagueBlockForDay(ctx: Ctx, day: string): Promise<string | null> {
  const monday = weekMonday(day);
  const sunday = addDays(monday, 6);
  if (day === sunday && dayIsClosed(ctx, day)) return null;
  const rows = ranked(await weekTotals(ctx.db, monday));
  if (rows.length === 0) return null;
  const names = displayNames(await allPlayers(ctx.db));
  return renderLeagueBlock(monday, rows, names, daysBetween(day, sunday));
}

/** /viikko and /liiga */
export async function leagueText(ctx: Ctx): Promise<string> {
  const day = today(ctx);
  const monday = weekMonday(day);
  const [{ rows, withToday }, players, dayRow] = await Promise.all([currentStandings(ctx), allPlayers(ctx.db), getDay(ctx.db, day)]);
  const names = displayNames(players);
  const todayDone = Boolean(dayRow?.finalized_at) || dayIsClosed(ctx, day);
  const lastWinner = await ctx.db
    .prepare("SELECT player_id FROM placements WHERE category = 'league' AND day = ? AND rank = 1 ORDER BY player_id LIMIT 1")
    .bind(addDays(monday, -7))
    .first<{ player_id: number }>();
  return renderLeague({
    monday,
    rows,
    names,
    daysLeft: daysBetween(day, addDays(monday, 6)) + (todayDone ? 0 : 1),
    withToday,
    closeTime: ctx.closeTime,
    lastChampion: lastWinner ? (names.get(lastWinner.player_id) ?? null) : null,
  });
}

/** Saves a finished season's standings and, for seasons the group played with the league, posts the champion. */
async function closeSeason(ctx: Ctx, settings: Settings, monday: string, announce: boolean): Promise<void> {
  const rows = ranked(await weekTotals(ctx.db, monday));
  await savePlacements(
    ctx.db,
    monday,
    rows.map((r) => ({ category: "league" as const, playerId: r.playerId, rank: r.rank, value: r.points })),
    ["league"],
  );
  if (!announce || rows.length === 0) return;
  const names = displayNames(await allPlayers(ctx.db));
  const sent = await sendToGroup(ctx, settings, renderSeasonEnd(monday, rows, names));
  try {
    await enqueueAiJob(ctx.db, {
      eventKey: `league_closed:${monday}`,
      kind: "league_closed",
      targetDay: monday,
      chatId: settings.groupChatId!,
      threadId: settings.groupThreadId,
      replyToMessageId: sent.message_id,
      nowIso: ctx.now.toISOString(),
    });
  } catch (err) {
    console.warn("league_closed ai job enqueue failed", err);
  }
}

/** Runs every minute after the podiums: closes each season once its Sunday has closed and has its podium. */
export async function leagueTick(ctx: Ctx, settings: Settings): Promise<void> {
  const thisWeek = weekMonday(today(ctx));
  let since = await readSetting(ctx.db, "league_since");
  if (!since) {
    since = thisWeek;
    await setSetting(ctx.db, "league_since", since);
  }

  const closedThrough = await readSetting(ctx.db, "league_closed_through");
  let next: string;
  if (closedThrough) {
    next = addDays(closedThrough, 7);
  } else {
    const first = await ctx.db.prepare("SELECT MIN(day) AS day FROM placements WHERE category = 'overall'").first<{ day: string | null }>();
    if (!first?.day) return;
    next = weekMonday(first.day);
  }

  // Oldest first; the cap only matters if the bot has been away for a very long time.
  for (let i = 0; i < 200 && next < thisWeek; i++) {
    const sunday = addDays(next, 6);
    if (!dayIsClosed(ctx, sunday)) return;
    const open = await ctx.db
      .prepare("SELECT COUNT(*) AS n FROM days WHERE day BETWEEN ? AND ? AND finalized_at IS NULL")
      .bind(next, sunday)
      .first<{ n: number }>();
    if (open && open.n > 0) return; // a podium is still to come
    await closeSeason(ctx, settings, next, next >= since);
    await setSetting(ctx.db, "league_closed_through", next);
    next = addDays(next, 7);
  }
}
