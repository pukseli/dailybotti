// Weekly league. Every Monday-to-Sunday week is a season: the days' overall points add up, a day you skip counts
// as 0, and on Monday everyone starts from zero again. Showing up every day can win the week without winning many
// days, so the players at the bottom of the all-time table still have something to play for.
//
// A finished season is saved like any other placement (category "league", under the week's Monday), so /leaderboard
// and /me count the titles. Two settings keep track: league_since, the first week the group saw the league (seasons
// before it are worked out quietly, so the history fills in without a flood of posts), and league_closed_through,
// the Monday of the last season that has been closed.

import { dayIsClosed, sendToGroup, today, type Ctx } from "./chat";
import { allPlayers, getDay, resultsForDay, savePlacements, setSetting, type Settings } from "./db";
import { GAMES, gameById, type GameId } from "./games";
import { displayNames, escapeHtml, fit } from "./render";
import { overallValue, placeMark, rank, type DayResult } from "./scoring";
import { addDays, daysBetween, isoWeek, localParts, weekMonday } from "./time";

/** The most a single day can add: each game as a percentage of its max. */
export const DAY_MAX = GAMES.length * 100;

/** Local time when a double-point day is announced in the group (all 3 daily puzzles are unlocked by 07:00). */
export const DOUBLE_ANNOUNCE_TIME = "07:00";

export type DoubleDays = Partial<Record<GameId, string>>;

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

// ---------- double-point games ----------

function formatGameList(games: readonly GameId[]): string {
  const names = games.map((id) => gameById(id)?.name ?? id);
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} ja ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} ja ${names[names.length - 1]}`;
}

/**
 * Draws one random double-point day per game in [max(monday, todayDay), sunday].
 * Days are sampled without replacement so games never share a day (whenever enough days remain in the week).
 */
export function drawDoubleDays(
  monday: string,
  todayDay: string,
  rand: () => number = Math.random,
): Record<GameId, string> {
  const sunday = addDays(monday, 6);
  const startDay = todayDay > monday && todayDay <= sunday ? todayDay : monday;
  const span = daysBetween(startDay, sunday) + 1;
  const pool = Array.from({ length: span }, (_, i) => addDays(startDay, i));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  const out = {} as Record<GameId, string>;
  GAMES.forEach((game, idx) => {
    out[game.id] = pool[idx % pool.length]!;
  });
  return out;
}

function parseDoubleDays(raw: string | null): DoubleDays | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const validGames = new Set<string>(GAMES.map((g) => g.id));
  const out: DoubleDays = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (validGames.has(k) && typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
      out[k as GameId] = v;
    }
  }
  return out;
}

export function doubleGamesOnDay(doubleDays: DoubleDays | null, day: string): GameId[] {
  if (!doubleDays) return [];
  return GAMES.filter((g) => doubleDays[g.id] === day).map((g) => g.id);
}

/** Extra weekly-league points earned from double-point games on a day (1× bonus added on top of base overall). */
export function leagueDayBonus(
  results: readonly Pick<DayResult, "game" | "score" | "maxScore">[],
  doubleGames: ReadonlySet<GameId>,
): number {
  if (doubleGames.size === 0) return 0;
  let sum = 0;
  for (const r of results) {
    if (doubleGames.has(r.game)) sum += (r.score / r.maxScore) * 100;
  }
  return round1(sum);
}

function renderDoubleDayAnnouncement(day: string, games: readonly GameId[]): string {
  const label = games.length === 1 ? "pelistä" : "peleistä";
  return [
    `⚡ <b>Viikkoliigan tuplapistepäivä!</b> (${day})`,
    "",
    `Tänään ${label} <b>${escapeHtml(formatGameList(games))}</b> saa <b>2× pisteet</b> viikkoliigaan!`,
    "<i>Tuplapisteet vaikuttavat vain viikkoliigapisteisiin, eivät muihin tilastoihin.</i>",
  ].join("\n");
}

async function readDoubleDays(db: D1Database, monday: string): Promise<DoubleDays | null> {
  return parseDoubleDays(await readSetting(db, `league_double_days:${monday}`));
}

/** Returns the week's double-point schedule, drawing and persisting one atomically if not yet set. */
export async function ensureWeeklyDoubleDays(
  db: D1Database,
  monday: string,
  todayDay: string,
  rand: () => number = Math.random,
): Promise<DoubleDays> {
  const existing = await readDoubleDays(db, monday);
  if (existing !== null) return existing;
  const drawn = drawDoubleDays(monday, todayDay, rand);
  const key = `league_double_days:${monday}`;
  await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind(key, JSON.stringify(drawn)).run();
  const final = await readDoubleDays(db, monday);
  return final ?? drawn;
}

async function doubleDaysForWeek(db: D1Database, monday: string, nowDay: string): Promise<DoubleDays | null> {
  const since = await readSetting(db, "league_since");
  const canDraw = monday === weekMonday(nowDay) && (!since || monday >= since);
  return canDraw ? ensureWeeklyDoubleDays(db, monday, nowDay) : readDoubleDays(db, monday);
}

/** Double-point games to show on a day's live board. Never reveals future days. */
export async function doubleGamesForBoard(ctx: Ctx, day: string): Promise<GameId[]> {
  const nowDay = today(ctx);
  if (day > nowDay) return [];
  const monday = weekMonday(day);
  const doubleDays = await doubleDaysForWeek(ctx.db, monday, nowDay);
  return doubleGamesOnDay(doubleDays, day);
}

// ---------- scoring ----------

/** Overall points (plus double-point bonuses), days played and daily wins in the week, from days already in placements. */
async function weekTotals(
  db: D1Database,
  monday: string,
): Promise<{ totals: Map<number, Omit<LeagueRow, "playerId" | "rank">>; closedDays: Set<string> }> {
  const sunday = addDays(monday, 6);
  const { results } = await db
    .prepare(
      `SELECT day, player_id, value, rank FROM placements
       WHERE category = 'overall' AND day BETWEEN ? AND ?`,
    )
    .bind(monday, sunday)
    .all<{ day: string; player_id: number; value: number; rank: number }>();

  const totals = new Map<number, Omit<LeagueRow, "playerId" | "rank">>();
  const closedDays = new Set<string>();
  for (const r of results) {
    closedDays.add(r.day);
    const t = totals.get(r.player_id) ?? { points: 0, days: 0, wins: 0 };
    totals.set(r.player_id, {
      points: t.points + r.value,
      days: t.days + 1,
      wins: t.wins + (r.rank === 1 ? 1 : 0),
    });
  }

  const doubleDays = await readDoubleDays(db, monday);
  const hasClosedDouble = doubleDays !== null && GAMES.some((g) => doubleDays[g.id] && closedDays.has(doubleDays[g.id]!));
  if (hasClosedDouble && doubleDays) {
    const { results: weekResults } = await db
      .prepare(
        `SELECT player_id, game, day, score, max_score FROM results
         WHERE day BETWEEN ? AND ?`,
      )
      .bind(monday, sunday)
      .all<{ player_id: number; game: GameId; day: string; score: number; max_score: number }>();

    const grouped = new Map<string, { playerId: number; games: { game: GameId; score: number; maxScore: number }[] }>();
    for (const r of weekResults) {
      if (!closedDays.has(r.day) || doubleDays[r.game] !== r.day) continue;
      const gKey = `${r.player_id}:${r.day}`;
      const entry = grouped.get(gKey) ?? { playerId: r.player_id, games: [] };
      entry.games.push({ game: r.game, score: r.score, maxScore: r.max_score });
      grouped.set(gKey, entry);
    }
    for (const { playerId, games } of grouped.values()) {
      const t = totals.get(playerId);
      if (!t) continue;
      const bonus = leagueDayBonus(games, new Set(games.map((g) => g.game)));
      t.points += bonus;
    }
  }

  return { totals, closedDays };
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
  const [{ totals, closedDays }, doubleDays] = await Promise.all([
    weekTotals(ctx.db, monday),
    doubleDaysForWeek(ctx.db, monday, day),
  ]);

  let withToday = false;
  if (!closedDays.has(day) && !(await getDay(ctx.db, day))?.finalized_at) {
    const results = await resultsForDay(ctx.db, day);
    const todayDoubles = new Set(doubleGamesOnDay(doubleDays, day));
    for (const id of new Set(results.map((r) => r.player_id))) {
      const dayResults = results
        .filter((r) => r.player_id === id)
        .map((r) => ({ playerId: id, game: r.game, score: r.score, maxScore: r.max_score }));
      const points = overallValue(dayResults) + leagueDayBonus(dayResults, todayDoubles);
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

function pointsLeft(daysLeft: number, remainingDoubles = 0): string {
  if (daysLeft <= 0) return "Tämä oli kauden viimeinen päivä.";
  const maxLeft = daysLeft * DAY_MAX + remainingDoubles * 100;
  if (remainingDoubles > 0) {
    return `Jäljellä ${daysLeft} ${daysLeft === 1 ? "päivä" : "päivää"}, eli enintään ${maxLeft} pistettä kullekin (sis. ${remainingDoubles} ${remainingDoubles === 1 ? "tuplapistepeli" : "tuplapistepeliä"}).`;
  }
  return `Jäljellä ${daysLeft} ${daysLeft === 1 ? "päivä" : "päivää"}, eli enintään ${maxLeft} pistettä kullekin.`;
}

/** The short table under each day's podium. */
export function renderLeagueBlock(
  monday: string,
  rows: LeagueRow[],
  names: Map<number, string>,
  daysLeft: number,
  opts?: { dayDoubles?: GameId[]; remainingDoubles?: number },
): string {
  const lines = [`📅 <b>Viikkoliiga</b> · ${weekName(monday)}`];
  if (opts?.dayDoubles && opts.dayDoubles.length > 0) {
    lines.push(`⚡ Tänään 2× viikkoliigapisteet: ${escapeHtml(formatGameList(opts.dayDoubles))}`);
  }
  lines.push(...rows.map((r) => line(rows, r, names, [])), pointsLeft(daysLeft, opts?.remainingDoubles ?? 0));
  return lines.join("\n");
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
  remainingDoubles?: number;
  todayDoubles?: GameId[];
  pastDoubles?: { game: GameId; day: string }[];
}): string {
  const { monday, rows, names } = opts;
  const lines = [
    `📅 <b>Viikkoliiga · ${weekName(monday)}</b>`,
    `${monday} – ${addDays(monday, 6)} · kausi päättyy ${closesOnSunday(opts.closeTime)}`,
  ];
  if (opts.todayDoubles && opts.todayDoubles.length > 0) {
    lines.push(`⚡ <b>Tänään 2× viikkoliigapisteet:</b> ${escapeHtml(formatGameList(opts.todayDoubles))}`);
  }
  lines.push("", ...rows.map((r) => line(rows, r, names, [`${r.days} pv`])), "", pointsLeft(opts.daysLeft, opts.remainingDoubles ?? 0));
  if (opts.withToday) lines.push("<i>Mukana tämän päivän tähänastiset tulokset.</i>");
  if (opts.pastDoubles && opts.pastDoubles.length > 0) {
    const past = opts.pastDoubles.map((d) => `${gameById(d.game)?.name ?? d.game} (${d.day})`).join(", ");
    lines.push(`<i>Viikon pelatut tuplapistepelit: ${escapeHtml(past)}.</i>`);
  }
  lines.push(
    `Pisteet: päivien kokonaispisteet yhteen (enintään ${DAY_MAX} päivässä). Jokaiselle pelille on viikossa yksi salainen tuplapistepäivä (2× vain viikkoliigapisteisiin), joka ilmoitetaan pelipäivänä. Väliin jäänyt päivä on 0, joten jokainen pelattu päivä kuroo eroa kiinni.`,
  );
  if (opts.lastChampion) lines.push("", `Viime viikon mestari: <b>${escapeHtml(opts.lastChampion)}</b>`);
  return fit(lines);
}

function renderSeasonEnd(monday: string, rows: LeagueRow[], names: Map<number, string>): string {
  const nextMonday = addDays(monday, 7);
  const nextSunday = addDays(nextMonday, 6);
  const champions = rows.filter((r) => r.rank === 1).map((r) => `<b>${escapeHtml(names.get(r.playerId) ?? `Pelaaja ${r.playerId}`)}</b>`);
  return fit([
    `🏆 <b>Viikkoliiga · ${weekName(monday)} päättyi</b>`,
    `${monday} – ${addDays(monday, 6)}`,
    "",
    ...rows.map((r) => line(rows, r, names, [`${r.days} pv`, `${r.wins} ${r.wins === 1 ? "päivävoitto" : "päivävoittoa"}`])),
    "",
    `Viikon ${champions.length > 1 ? "mestarit" : "mestari"}: ${champions.join(" ja ")} 🎉`,
    "",
    `📅 <b>Uusi kausi alkoi · ${weekName(nextMonday)}</b> (${nextMonday} – ${nextSunday})`,
    "Kaikki aloittavat nollasta. Jokaiselle pelille on arvottu viikolle yksi salainen tuplapistepäivä (2× vain viikkoliigapisteisiin), joka ilmoitetaan pelipäivänä! Tilanne: /viikko",
  ]);
}

// ---------- the season's flow ----------

/** The table under a day's podium, or null on the season's last day once it has closed (the season post follows). */
export async function leagueBlockForDay(ctx: Ctx, day: string): Promise<string | null> {
  const monday = weekMonday(day);
  const sunday = addDays(monday, 6);
  if (day === sunday && dayIsClosed(ctx, day)) return null;
  const nowDay = today(ctx);
  const doubleDays = await doubleDaysForWeek(ctx.db, monday, nowDay);
  const { totals } = await weekTotals(ctx.db, monday);
  const rows = ranked(totals);
  if (rows.length === 0) return null;
  const names = displayNames(await allPlayers(ctx.db));
  const dayDoubles = doubleGamesOnDay(doubleDays, day);
  const remainingDoubles = GAMES.filter((g) => doubleDays?.[g.id] && doubleDays[g.id]! > day && doubleDays[g.id]! <= sunday).length;
  return renderLeagueBlock(monday, rows, names, daysBetween(day, sunday), { dayDoubles, remainingDoubles });
}

/** /viikko and /liiga */
export async function leagueText(ctx: Ctx): Promise<string> {
  const day = today(ctx);
  const monday = weekMonday(day);
  const sunday = addDays(monday, 6);
  const [{ rows, withToday }, players, dayRow, doubleDays] = await Promise.all([
    currentStandings(ctx),
    allPlayers(ctx.db),
    getDay(ctx.db, day),
    doubleDaysForWeek(ctx.db, monday, day),
  ]);
  const names = displayNames(players);
  const todayDone = Boolean(dayRow?.finalized_at) || dayIsClosed(ctx, day);
  const todayDoubles = doubleGamesOnDay(doubleDays, day);
  const pastDoubles = GAMES.filter((g) => doubleDays?.[g.id] && doubleDays[g.id]! >= monday && doubleDays[g.id]! < day)
    .map((g) => ({ game: g.id, day: doubleDays![g.id]! }))
    .sort((a, b) => a.day.localeCompare(b.day));
  const remainingDoubles = GAMES.filter(
    (g) => doubleDays?.[g.id] && (todayDone ? doubleDays[g.id]! > day : doubleDays[g.id]! >= day) && doubleDays[g.id]! <= sunday,
  ).length;
  const lastWinner = await ctx.db
    .prepare("SELECT player_id FROM placements WHERE category = 'league' AND day = ? AND rank = 1 ORDER BY player_id LIMIT 1")
    .bind(addDays(monday, -7))
    .first<{ player_id: number }>();
  return renderLeague({
    monday,
    rows,
    names,
    daysLeft: daysBetween(day, sunday) + (todayDone ? 0 : 1),
    withToday,
    closeTime: ctx.closeTime,
    lastChampion: lastWinner ? (names.get(lastWinner.player_id) ?? null) : null,
    remainingDoubles,
    todayDoubles,
    pastDoubles,
  });
}

/** Saves a finished season's standings and, for seasons the group played with the league, posts the champion. */
async function closeSeason(ctx: Ctx, settings: Settings, monday: string, announce: boolean): Promise<void> {
  const { totals } = await weekTotals(ctx.db, monday);
  const rows = ranked(totals);
  await savePlacements(
    ctx.db,
    monday,
    rows.map((r) => ({ category: "league" as const, playerId: r.playerId, rank: r.rank, value: r.points })),
    ["league"],
  );
  if (!announce || rows.length === 0) return;
  const names = displayNames(await allPlayers(ctx.db));
  await sendToGroup(ctx, settings, renderSeasonEnd(monday, rows, names));
}

async function maybeAnnounceDoubleDay(ctx: Ctx, settings: Settings, day: string, doubleDays: DoubleDays): Promise<void> {
  const games = doubleGamesOnDay(doubleDays, day);
  if (games.length === 0) return;
  if (localParts(ctx.now, ctx.timeZone).time < DOUBLE_ANNOUNCE_TIME) return;
  if (dayIsClosed(ctx, day) || (await getDay(ctx.db, day))?.finalized_at) return;

  const key = `league_double_announced:${day}`;
  const claim = await ctx.db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, 'pending')").bind(key).run();
  if (claim.meta.changes === 0) return;

  try {
    const sent = await sendToGroup(ctx, settings, renderDoubleDayAnnouncement(day, games));
    await setSetting(ctx.db, key, String(sent.message_id));
  } catch (err) {
    await ctx.db.prepare("DELETE FROM settings WHERE key = ? AND value = 'pending'").bind(key).run();
    throw err;
  }
}

/** Runs every minute after the podiums: closes finished seasons, ensures this week's double-point days, and announces today's. */
export async function leagueTick(ctx: Ctx, settings: Settings): Promise<void> {
  const day = today(ctx);
  const thisWeek = weekMonday(day);
  let since = await readSetting(ctx.db, "league_since");
  if (!since) {
    since = thisWeek;
    await setSetting(ctx.db, "league_since", since);
  }

  const closedThrough = await readSetting(ctx.db, "league_closed_through");
  let next: string | null = null;
  if (closedThrough) {
    next = addDays(closedThrough, 7);
  } else {
    const first = await ctx.db.prepare("SELECT MIN(day) AS day FROM placements WHERE category = 'overall'").first<{ day: string | null }>();
    if (first?.day) next = weekMonday(first.day);
  }

  let blockedOnPendingSeason = false;
  if (next !== null) {
    // Oldest first; the cap only matters if the bot has been away for a very long time.
    for (let i = 0; i < 200 && next < thisWeek; i++) {
      const sunday = addDays(next, 6);
      if (!dayIsClosed(ctx, sunday)) {
        blockedOnPendingSeason = true;
        break;
      }
      const open = await ctx.db
        .prepare("SELECT COUNT(*) AS n FROM days WHERE day BETWEEN ? AND ? AND finalized_at IS NULL")
        .bind(next, sunday)
        .first<{ n: number }>();
      if (open && open.n > 0) {
        blockedOnPendingSeason = true;
        break; // a podium is still to come
      }
      await closeSeason(ctx, settings, next, next >= since);
      await setSetting(ctx.db, "league_closed_through", next);
      next = addDays(next, 7);
    }
  }

  if (thisWeek >= since) {
    const doubleDays = await ensureWeeklyDoubleDays(ctx.db, thisWeek, day);
    if (!blockedOnPendingSeason) {
      await maybeAnnounceDoubleDay(ctx, settings, day, doubleDays);
    }
  }
}
