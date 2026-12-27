// Daily Mättö: each player drafts 3 characters from a personal deal of 8 (2 strong + 2 weak +
// 2 wise + 2 random, shuffled). Then anonymous round-robin 1v1 voting under one revealed day
// theme. You don't vote on matchups involving your own team. Contests start on a random weekday or via /matto.
// Placements use category "matto" and never feed the daily overall score.

import { dayIsClosed, isGroupMember, reply, sendToGroup, today, tryCall, type Ctx } from "./chat";
import { enqueueAiJob } from "./ai_bridge";
import { allPlayers, savePlacements, upsertPlayer, type Settings } from "./db";
import { displayNames, escapeHtml, fit, shamePlaceMark } from "./render";
import { placeMark, rank } from "./scoring";
import { isNotModified, type CallbackQuery, type InlineKeyboardButton, type Message, type User } from "./telegram";
import { addDays, daysBetween, localParts, weekMonday } from "./time";

export const DRAFT_TIME = "09:00";
export const DRAFT_DEADLINE = "21:00";
export const OFFER_COUNT = 8;
export const KEEP_COUNT = 3;
export const STRONG_PER_DEAL = 2;
export const WEAK_PER_DEAL = 2;
export const WISE_PER_DEAL = 2;
export const RANDOM_PER_DEAL = 2;

const TEAM_LABELS = ["Alfa", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"];

export function isTestMattoDay(day: string): boolean {
  return day.startsWith("test:");
}

export function testMattoDayKey(day: string): string {
  return isTestMattoDay(day) ? day : `test:${day}`;
}

function displayDay(day: string): string {
  return day.replace(/^test:/, "");
}

export type MattoSeason = "advent" | "christmas" | "valipaivat" | "new_year" | null;

export function mattoSeasonForDay(day: string): MattoSeason {
  const mmdd = displayDay(day).slice(5);
  if (mmdd >= "12-01" && mmdd <= "12-23") return "advent";
  if (mmdd >= "12-24" && mmdd <= "12-26") return "christmas";
  if (mmdd >= "12-27" && mmdd <= "12-30") return "valipaivat";
  if (mmdd === "12-31" || mmdd === "01-01") return "new_year";
  return null;
}

export function mattoSeasonTagForDay(day: string): string | null {
  return mattoSeasonForDay(day) !== null ? displayDay(day).slice(5) : null;
}

export interface MattoSeasonTheme {
  season: MattoSeason;
  emoji: string;
  label: string | null;
  themeEmoji: string;
}

export function mattoSeasonTheme(day: string): MattoSeasonTheme {
  switch (mattoSeasonForDay(day)) {
    case "advent":
      return { season: "advent", emoji: "🎄", label: "Jouluteema", themeEmoji: "🎄" };
    case "christmas":
      return { season: "christmas", emoji: "🎅", label: "Joulumättö", themeEmoji: "🎁" };
    case "valipaivat":
      return { season: "valipaivat", emoji: "❄️", label: "Välipäivämättö", themeEmoji: "❄️" };
    case "new_year":
      return { season: "new_year", emoji: "🎆", label: "Uudenvuodenmättö", themeEmoji: "🎆" };
    default:
      return { season: null, emoji: "⚔️", label: null, themeEmoji: "" };
  }
}

function mattoTitle(day: string, suffix = ""): string {
  const t = mattoSeasonTheme(day);
  if (!t.label) return `⚔️ <b>Daily Mättö${suffix}</b>`;
  return `${t.emoji} <b>Daily Mättö · ${t.label}${suffix}</b>`;
}

// ---------- pure helpers (tested) ----------

/** Fisher–Yates shuffle; does not mutate the input. */
export function shuffled<T>(items: readonly T[], rand: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Remaining slots to fill vs how many offers are left including the current one. */
export function mustKeep(kept: number, remainingIncludingCurrent: number, target = KEEP_COUNT): boolean {
  return remainingIncludingCurrent <= target - kept;
}

export function canSkip(kept: number, remainingIncludingCurrent: number, target = KEEP_COUNT): boolean {
  return remainingIncludingCurrent - 1 >= target - kept;
}

export function canRemove(kept: number, remainingIncludingCurrent: number, replacementAvailable: boolean): boolean {
  return replacementAvailable || canSkip(kept, remainingIncludingCurrent);
}

/** Majority of registered players removes; 'kept' once removal can no longer win. */
export function removalOutcome(remove: number, keep: number, players: number): "retired" | "kept" | "open" {
  const needed = Math.floor(players / 2) + 1;
  if (remove >= needed) return "retired";
  if (players - keep < needed) return "kept";
  return "open";
}

/**
 * Build an 8-card deal: 2 strong + 2 weak + 2 wise + 2 random from remaining characters
 * (or 4 strong + 4 weak when wise is omitted), then shuffle into random order.
 */
export function buildDeal<S, W, Z = never>(
  strong: readonly S[],
  weak: readonly W[],
  wiseOrRand?: readonly Z[] | (() => number),
  rand: () => number = Math.random,
): (S | W | Z)[] {
  if (typeof wiseOrRand === "function" || wiseOrRand === undefined) {
    const r = typeof wiseOrRand === "function" ? wiseOrRand : rand;
    const half = OFFER_COUNT / 2;
    if (strong.length < half || weak.length < half) {
      throw new Error("Not enough characters to deal");
    }
    const pickStrong = shuffled(strong, r).slice(0, half);
    const pickWeak = shuffled(weak, r).slice(0, half);
    return shuffled([...pickStrong, ...pickWeak], r);
  }
  const wise = wiseOrRand;
  if (
    strong.length < STRONG_PER_DEAL ||
    weak.length < WEAK_PER_DEAL ||
    wise.length < WISE_PER_DEAL ||
    strong.length + weak.length + wise.length < OFFER_COUNT
  ) {
    throw new Error("Not enough characters to deal");
  }
  const shuffledStrong = shuffled(strong, rand);
  const shuffledWeak = shuffled(weak, rand);
  const shuffledWise = shuffled(wise, rand);
  const pickStrong = shuffledStrong.slice(0, STRONG_PER_DEAL);
  const pickWeak = shuffledWeak.slice(0, WEAK_PER_DEAL);
  const pickWise = shuffledWise.slice(0, WISE_PER_DEAL);
  const remainingPool = [
    ...shuffledStrong.slice(STRONG_PER_DEAL),
    ...shuffledWeak.slice(WEAK_PER_DEAL),
    ...shuffledWise.slice(WISE_PER_DEAL),
  ];
  const pickRandom = shuffled(remainingPool, rand).slice(0, RANDOM_PER_DEAL);
  return shuffled([...pickStrong, ...pickWeak, ...pickWise, ...pickRandom], rand);
}

/** Every unordered pair as matchups, in shuffled order. */
export function buildMatchups(playerIds: readonly number[], rand: () => number = Math.random): { teamA: number; teamB: number }[] {
  const pairs: { teamA: number; teamB: number }[] = [];
  for (let i = 0; i < playerIds.length; i++) {
    for (let j = i + 1; j < playerIds.length; j++) {
      const pair = shuffled([playerIds[i]!, playerIds[j]!], rand);
      pairs.push({ teamA: pair[0]!, teamB: pair[1]! });
    }
  }
  return shuffled(pairs, rand);
}

export interface MattoScore {
  points: number;
  max: number;
}

/** Matchups a voter may judge: round-robin pairs that don't include their own team. */
export function matchupsForVoter<T extends { teamA: number; teamB: number } | { team_a: number; team_b: number }>(
  matchups: readonly T[],
  voterId: number,
): T[] {
  return matchups.filter((m) => {
    if ("teamA" in m) return m.teamA !== voterId && m.teamB !== voterId;
    return m.team_a !== voterId && m.team_b !== voterId;
  });
}

/**
 * One point per vote received. Max = matchups involving the team × eligible voters per matchup
 * (everyone except the two teams playing).
 */
export function mattoScores(
  teams: readonly number[],
  matchups: readonly { id: number; teamA: number; teamB: number }[],
  votes: readonly { matchupId: number; choice: number }[],
  eligibleVotersPerMatchup?: number,
): Map<number, MattoScore> {
  const perMatchup = eligibleVotersPerMatchup ?? Math.max(0, teams.length - 2);
  const points = new Map<number, number>();
  for (const id of teams) points.set(id, 0);
  for (const v of votes) points.set(v.choice, (points.get(v.choice) ?? 0) + 1);
  const games = new Map<number, number>();
  for (const id of teams) games.set(id, 0);
  for (const m of matchups) {
    games.set(m.teamA, (games.get(m.teamA) ?? 0) + 1);
    games.set(m.teamB, (games.get(m.teamB) ?? 0) + 1);
  }
  const out = new Map<number, MattoScore>();
  for (const id of teams) {
    const max = (games.get(id) ?? 0) * perMatchup;
    out.set(id, { points: points.get(id) ?? 0, max });
  }
  return out;
}

export function mattoPercent(s: MattoScore): number {
  if (s.max <= 0) return 0;
  return Math.round((s.points / s.max) * 1000) / 10;
}

export function isBallotComplete(cursor: number, matchupCount: number): boolean {
  return matchupCount > 0 && cursor >= matchupCount;
}

export function isVoterBallotDone(cursor: number, allMatchups: MatchupRow[], voterId: number): boolean {
  return isBallotComplete(cursor, matchupsForVoter(allMatchups, voterId).length);
}

// ---------- data ----------

export type DndStat = "str" | "dex" | "con" | "int" | "wis" | "cha";
export const DND_STATS: readonly DndStat[] = ["str", "dex", "con", "int", "wis", "cha"];
export const STAT_BASELINE = 10;
export const TOTAL_BASELINE = 60;
export const STAT_LABELS: Record<DndStat, string> = {
  str: "Voima",
  dex: "Ketteryys",
  con: "Kestävyys",
  int: "Älykkyys",
  wis: "Viisaus",
  cha: "Karisma",
};

export interface CharacterStats {
  str: number;
  dex: number;
  con: number;
  int: number;
  wis: number;
  cha: number;
}

export interface StatChange {
  characterId: number;
  stat: DndStat;
  delta: number;
}

/**
 * Computes +1 (winStat) for rank 1 teams and -1 (loseStat) for last-place teams.
 * Middle ranks (e.g. 2–3 in a 4-player game) receive no stat changes.
 */
export function computeMattoStatChanges(
  standings: readonly { playerId: number; rank: number; value: number }[],
  teamCharacterIds: ReadonlyMap<number, readonly number[]>,
  winStat: DndStat,
  loseStat: DndStat,
): StatChange[] {
  if (standings.length === 0) return [];
  const maxRank = Math.max(...standings.map((s) => s.rank));
  const changes: StatChange[] = [];
  for (const s of standings) {
    const charIds = teamCharacterIds.get(s.playerId) ?? [];
    if (s.rank === 1) {
      for (const characterId of charIds) {
        changes.push({ characterId, stat: winStat, delta: 1 });
      }
    } else if (maxRank > 1 && s.rank === maxRank) {
      for (const characterId of charIds) {
        changes.push({ characterId, stat: loseStat, delta: -1 });
      }
    }
  }
  return changes;
}

export function formatStats(c: CharacterStats): string {
  return `STR ${c.str} · DEX ${c.dex} · CON ${c.con} · INT ${c.int} · WIS ${c.wis} · CHA ${c.cha}`;
}

export function statTotal(c: CharacterStats): number {
  return c.str + c.dex + c.con + c.int + c.wis + c.cha;
}

export function formatDelta(delta: number): string {
  if (delta > 0) return `+${delta}`;
  if (delta < 0) return String(delta);
  return "±0";
}

export function formatOtherStats(c: CharacterStats, exclude: DndStat): string {
  return DND_STATS.filter((s) => s !== exclude)
    .map((s) => `${s.toUpperCase()} ${c[s]}`)
    .join(" · ");
}

export function parseStatArg(token: string): DndStat | null {
  switch (normalizeMattoText(token)) {
    case "str":
    case "voima":
    case "strength":
      return "str";
    case "dex":
    case "ketteryys":
    case "dexterity":
      return "dex";
    case "con":
    case "kestavyys":
    case "constitution":
      return "con";
    case "int":
    case "aly":
    case "alykkyys":
    case "intelligence":
      return "int";
    case "wis":
    case "viisaus":
    case "wisdom":
      return "wis";
    case "cha":
    case "karisma":
    case "charisma":
      return "cha";
    default:
      return null;
  }
}

export function isBottomModifier(token: string): boolean {
  return [
    "pohja",
    "pohjat",
    "heikoin",
    "heikoimmat",
    "huonoin",
    "huonoimmat",
    "bot",
    "bottom",
    "min",
    "matalin",
    "matalimmat",
  ].includes(normalizeMattoText(token));
}

export function formatThemeStakes(winStat: DndStat, loseStat: DndStat): string {
  return `Voittajille +1 ${winStat.toUpperCase()} · Häviäjille -1 ${loseStat.toUpperCase()}`;
}

export interface MattoDay {
  day: string;
  theme_id: number;
  theme_text: string;
  win_stat: DndStat;
  lose_stat: DndStat;
  started_by: number | null;
  announce_message_id: number | null;
  vote_opened_at: string | null;
  vote_message_id: number | null;
  closed_at: string | null;
}

export type CharacterStrength = "strong" | "weak" | "wise";

export interface CharacterRow extends CharacterStats {
  id: number;
  name: string;
  strength: CharacterStrength;
  retired_at?: string | null;
}

export interface RankedCharacter {
  character: CharacterRow;
  total: number;
  delta: number;
}

export interface StrongestWeakestResult {
  strongest: RankedCharacter[];
  strongestTiesAtCutoff: number;
  weakest: RankedCharacter[];
  weakestTiesAtCutoff: number;
  changedCount: number;
}

export interface StatTopResult {
  entries: RankedCharacter[];
  tiesAtCutoff: number;
}

function maxSingleStat(c: CharacterStats): number {
  return Math.max(c.str, c.dex, c.con, c.int, c.wis, c.cha);
}

function minSingleStat(c: CharacterStats): number {
  return Math.min(c.str, c.dex, c.con, c.int, c.wis, c.cha);
}

export function rankStrongestWeakest(chars: readonly CharacterRow[], limit = 5): StrongestWeakestResult {
  const active = chars.filter((c) => !c.retired_at);
  const changedCount = active.filter((c) => DND_STATS.some((s) => c[s] !== STAT_BASELINE)).length;

  const toRanked = (c: CharacterRow): RankedCharacter => {
    const total = statTotal(c);
    return { character: c, total, delta: total - TOTAL_BASELINE };
  };

  const strongPool = active
    .filter((c) => statTotal(c) > TOTAL_BASELINE)
    .map(toRanked)
    .sort(
      (a, b) =>
        b.total - a.total ||
        maxSingleStat(b.character) - maxSingleStat(a.character) ||
        a.character.name.localeCompare(b.character.name, "fi"),
    );

  const strongest = strongPool.slice(0, limit);
  const strongestTiesAtCutoff =
    strongPool.length > limit && limit > 0
      ? strongPool.slice(limit).filter((e) => e.total === strongest[limit - 1]!.total).length
      : 0;

  const weakPool = active
    .filter((c) => statTotal(c) < TOTAL_BASELINE)
    .map(toRanked)
    .sort(
      (a, b) =>
        a.total - b.total ||
        minSingleStat(a.character) - minSingleStat(b.character) ||
        a.character.name.localeCompare(b.character.name, "fi"),
    );

  const weakest = weakPool.slice(0, limit);
  const weakestTiesAtCutoff =
    weakPool.length > limit && limit > 0
      ? weakPool.slice(limit).filter((e) => e.total === weakest[limit - 1]!.total).length
      : 0;

  return { strongest, strongestTiesAtCutoff, weakest, weakestTiesAtCutoff, changedCount };
}

export function rankByStat(
  chars: readonly CharacterRow[],
  stat: DndStat,
  mode: "top" | "bottom" = "top",
  limit = 5,
): StatTopResult {
  const active = chars.filter((c) => !c.retired_at);
  const pool = active
    .filter((c) => (mode === "top" ? c[stat] > STAT_BASELINE : c[stat] < STAT_BASELINE))
    .map((c) => {
      const total = statTotal(c);
      return { character: c, total, delta: total - TOTAL_BASELINE };
    })
    .sort((a, b) => {
      const statDiff = mode === "top" ? b.character[stat] - a.character[stat] : a.character[stat] - b.character[stat];
      const totalDiff = mode === "top" ? b.total - a.total : a.total - b.total;
      return statDiff || totalDiff || a.character.name.localeCompare(b.character.name, "fi");
    });

  const entries = pool.slice(0, limit);
  const tiesAtCutoff =
    pool.length > limit && limit > 0
      ? pool.slice(limit).filter((e) => e.character[stat] === entries[limit - 1]!.character[stat]).length
      : 0;

  return { entries, tiesAtCutoff };
}

interface OfferRow extends CharacterStats {
  day: string;
  player_id: number;
  position: number;
  character_id: number;
  name: string;
  strength: CharacterStrength;
  decision: "keep" | "skip" | "forced" | null;
  decided_at: string | null;
}

interface TeamRow {
  day: string;
  player_id: number;
  label: string | null;
  draft_message_id: number | null;
  completed_at: string | null;
}

interface MatchupRow {
  id: number;
  day: string;
  sort_order: number;
  team_a: number;
  team_b: number;
}

interface BallotRow {
  day: string;
  voter_id: number;
  ballot_message_id: number | null;
  cursor: number;
  updated_at: string | null;
}

const DAY_COLUMNS = `d.day, d.theme_id, t.text AS theme_text, t.win_stat, t.lose_stat, d.started_by, d.announce_message_id,
  d.vote_opened_at, d.vote_message_id, d.closed_at
  FROM matto_days d JOIN matto_themes t ON t.id = d.theme_id`;

export async function getMattoDay(db: D1Database, day: string): Promise<MattoDay | null> {
  return db.prepare(`SELECT ${DAY_COLUMNS} WHERE d.day = ?`).bind(day).first<MattoDay>();
}

async function openMattoDays(db: D1Database): Promise<MattoDay[]> {
  const { results } = await db
    .prepare(`SELECT ${DAY_COLUMNS} WHERE d.closed_at IS NULL ORDER BY d.day`)
    .all<MattoDay>();
  return results;
}

async function charactersByStrength(db: D1Database, strength: CharacterStrength): Promise<CharacterRow[]> {
  const { results } = await db
    .prepare(
      "SELECT id, name, strength, str, dex, con, int, wis, cha, retired_at FROM matto_characters WHERE strength = ? AND retired_at IS NULL",
    )
    .bind(strength)
    .all<CharacterRow>();
  return results;
}

async function removedCharacterIds(db: D1Database, playerId: number): Promise<Set<number>> {
  const { results } = await db
    .prepare("SELECT character_id FROM matto_removed_characters WHERE player_id = ?")
    .bind(playerId)
    .all<{ character_id: number }>();
  return new Set(results.map((r) => r.character_id));
}

async function pickReplacement(
  db: D1Database,
  day: string,
  playerId: number,
  strength: CharacterStrength,
): Promise<CharacterRow | null> {
  const query = `
    SELECT id, name, strength, str, dex, con, int, wis, cha, retired_at
    FROM matto_characters
    WHERE retired_at IS NULL
      AND strength = ?
      AND id NOT IN (SELECT character_id FROM matto_offers WHERE day = ? AND player_id = ?)
      AND id NOT IN (SELECT character_id FROM matto_removed_characters WHERE player_id = ?)
    ORDER BY RANDOM() LIMIT 1
  `;
  const preferred = await db.prepare(query).bind(strength, day, playerId, playerId).first<CharacterRow>();
  if (preferred) return preferred;

  const fallbackQuery = `
    SELECT id, name, strength, str, dex, con, int, wis, cha, retired_at
    FROM matto_characters
    WHERE retired_at IS NULL
      AND id NOT IN (SELECT character_id FROM matto_offers WHERE day = ? AND player_id = ?)
      AND id NOT IN (SELECT character_id FROM matto_removed_characters WHERE player_id = ?)
    ORDER BY RANDOM() LIMIT 1
  `;
  const fallback = await db.prepare(fallbackQuery).bind(day, playerId, playerId).first<CharacterRow>();
  return fallback ?? null;
}

async function nominateForRemoval(
  db: D1Database,
  day: string,
  playerId: number,
  characterId: number,
  nowIso: string,
): Promise<void> {
  let poll = await db
    .prepare("SELECT id FROM matto_removal_polls WHERE character_id = ? AND status = 'open'")
    .bind(characterId)
    .first<{ id: number }>();

  if (!poll) {
    await db
      .prepare(
        "INSERT INTO matto_removal_polls (character_id, day, message_id, status, resolved_at) VALUES (?, ?, NULL, 'open', NULL)",
      )
      .bind(characterId, day)
      .run();
    poll = await db
      .prepare("SELECT id FROM matto_removal_polls WHERE character_id = ? AND status = 'open'")
      .bind(characterId)
      .first<{ id: number }>();
  }

  if (poll) {
    await db
      .prepare(
        `INSERT INTO matto_removal_votes (poll_id, voter_id, choice, updated_at)
         VALUES (?, ?, 'remove', ?)
         ON CONFLICT(poll_id, voter_id) DO UPDATE SET choice = 'remove', updated_at = excluded.updated_at`,
      )
      .bind(poll.id, playerId, nowIso)
      .run();
  }
}

async function offersFor(db: D1Database, day: string, playerId: number): Promise<OfferRow[]> {
  const { results } = await db
    .prepare(
      `SELECT o.day, o.player_id, o.position, o.character_id, c.name, c.strength,
              c.str, c.dex, c.con, c.int, c.wis, c.cha, o.decision, o.decided_at
       FROM matto_offers o JOIN matto_characters c ON c.id = o.character_id
       WHERE o.day = ? AND o.player_id = ?
       ORDER BY o.position`,
    )
    .bind(day, playerId)
    .all<OfferRow>();
  return results;
}

async function teamsFor(db: D1Database, day: string): Promise<TeamRow[]> {
  const { results } = await db
    .prepare("SELECT day, player_id, label, draft_message_id, completed_at FROM matto_teams WHERE day = ?")
    .bind(day)
    .all<TeamRow>();
  return results;
}

async function getTeam(db: D1Database, day: string, playerId: number): Promise<TeamRow | null> {
  return db
    .prepare("SELECT day, player_id, label, draft_message_id, completed_at FROM matto_teams WHERE day = ? AND player_id = ?")
    .bind(day, playerId)
    .first<TeamRow>();
}

async function matchupsFor(db: D1Database, day: string): Promise<MatchupRow[]> {
  const { results } = await db
    .prepare("SELECT id, day, sort_order, team_a, team_b FROM matto_matchups WHERE day = ? ORDER BY sort_order")
    .bind(day)
    .all<MatchupRow>();
  return results;
}

async function votesForDay(db: D1Database, day: string): Promise<{ matchup_id: number; voter_id: number; choice: number }[]> {
  const { results } = await db
    .prepare(
      `SELECT v.matchup_id, v.voter_id, v.choice FROM matto_votes v
       JOIN matto_matchups m ON m.id = v.matchup_id WHERE m.day = ?`,
    )
    .bind(day)
    .all<{ matchup_id: number; voter_id: number; choice: number }>();
  return results;
}

async function ballotsFor(db: D1Database, day: string): Promise<BallotRow[]> {
  const { results } = await db
    .prepare("SELECT day, voter_id, ballot_message_id, cursor, updated_at FROM matto_ballots WHERE day = ?")
    .bind(day)
    .all<BallotRow>();
  return results;
}

async function getBallot(db: D1Database, day: string, voterId: number): Promise<BallotRow | null> {
  return db
    .prepare("SELECT day, voter_id, ballot_message_id, cursor, updated_at FROM matto_ballots WHERE day = ? AND voter_id = ?")
    .bind(day, voterId)
    .first<BallotRow>();
}

async function keptOffers(db: D1Database, day: string, playerId: number): Promise<OfferRow[]> {
  const offers = await offersFor(db, day, playerId);
  return offers.filter((o) => o.decision === "keep" || o.decision === "forced");
}

async function claimWeek(db: D1Database, day: string): Promise<void> {
  const monday = weekMonday(day);
  await db
    .prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(`matto_week:${monday}`, day)
    .run();
}

/**
 * Picks or returns this week's random contest day. Manual /matto also writes the same key so the
 * auto-draw does not start a second contest the same week.
 */
export async function weeklyMattoDay(db: D1Database, day: string): Promise<string> {
  const monday = weekMonday(day);
  const sunday = addDays(monday, 6);
  const key = `matto_week:${monday}`;
  const saved = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
  if (saved?.value) return saved.value;

  const existing = await db
    .prepare("SELECT day FROM matto_days WHERE day >= ? AND day <= ? ORDER BY day DESC LIMIT 1")
    .bind(monday, sunday)
    .first<{ day: string }>();
  if (existing) {
    await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind(key, existing.day).run();
    return existing.day;
  }

  // Never auto-pick "today" when first scheduling: the next tick would otherwise start a
  // contest in the middle of other evening deadlines (imitaatio etc.). /matto can still start today.
  const startDay = addDays(day, 1);
  if (startDay > sunday) {
    // No later day left this week — mark handled without an auto-start day.
    await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind(key, "none").run();
    return "none";
  }
  const remaining = daysBetween(startDay, sunday) + 1;
  const chosen = addDays(startDay, Math.floor(Math.random() * remaining));
  await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind(key, chosen).run();
  const final = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
  return final?.value ?? chosen;
}

// ---------- texts ----------

function nameOf(names: Map<number, string>, id: number): string {
  return escapeHtml(names.get(id) ?? `Pelaaja ${id}`);
}

function closesLabel(closeTime: string): string {
  return closeTime === "00:00" ? "keskiyöllä" : `klo ${closeTime}`;
}

function draftProgress(offers: OfferRow[]): { kept: number; index: number; remaining: number } {
  const decided = offers.filter((o) => o.decision !== null);
  const kept = offers.filter((o) => o.decision === "keep" || o.decision === "forced").length;
  const index = decided.length;
  return { kept, index, remaining: offers.length - decided.length };
}

function renderDraftCard(opts: {
  day: string;
  characterName: string;
  characterStats: CharacterStats;
  position: number;
  totalOffers: number;
  kept: number;
  remaining: number;
  forced: boolean;
  canRemove: boolean;
  keptOffers: OfferRow[];
}): { text: string; keyboard: InlineKeyboardButton[][] } {
  const testTag = isTestMattoDay(opts.day) ? " (testipeli)" : "";
  const season = mattoSeasonTheme(opts.day);
  const cardEmoji = season.season === "new_year" ? "🧨 " : season.season ? "🎁 " : "";
  const lines = [
    `${mattoTitle(opts.day, testTag)} · draft ${displayDay(opts.day)}`,
    "",
    `${cardEmoji}Hahmo ${opts.position + 1}/${opts.totalOffers}: <b>${escapeHtml(opts.characterName)}</b>`,
    `Valittu ${opts.kept}/${KEEP_COUNT} · tarjouksia jäljellä ${opts.remaining}`,
  ];
  if (opts.keptOffers.length) {
    lines.push("", `Joukkueesi: ${opts.keptOffers.map((c) => escapeHtml(c.name)).join(" · ")}`);
  }
  if (opts.forced) {
    if (opts.canRemove) {
      lines.push("", "Pakko ottaa tai poistaa — valittavia paikkoja on jäljellä yhtä monta kuin hahmoja.");
      lines.push("Vastaa: <code>pidä</code> tai <code>poista</code> (tai napeilla).");
      return {
        text: lines.join("\n"),
        keyboard: [
          [
            { text: "✅ Pidä", callback_data: `mk:${opts.day}:${opts.position}` },
            { text: "🗑️ Poista", callback_data: `mx:${opts.day}:${opts.position}` },
          ],
        ],
      };
    }
    lines.push("", "Pakko ottaa — valittavia paikkoja on jäljellä yhtä monta kuin hahmoja.");
    lines.push("Vastaa: <code>pidä</code> (tai napilla).");
    return {
      text: lines.join("\n"),
      keyboard: [[{ text: "✅ Pidä", callback_data: `mk:${opts.day}:${opts.position}` }]],
    };
  }
  lines.push("", "Pidä, ohita vai poista? Vastaa <code>pidä</code> / <code>ohita</code> / <code>poista</code> (tai <code>p</code> / <code>o</code> / <code>x</code>), tai käytä nappeja.");
  lines.push("<i>🗑️ Poista ohittaa hahmon, et saa sitä enää ja se menee poistoäänestykseen. Ensimmäinen poisto arpoo uuden hahmon tilalle.</i>");
  return {
    text: lines.join("\n"),
    keyboard: [
      [
        { text: "✅ Pidä", callback_data: `mk:${opts.day}:${opts.position}` },
        { text: "⏭️ Ohita", callback_data: `ms:${opts.day}:${opts.position}` },
        { text: "🗑️ Poista", callback_data: `mx:${opts.day}:${opts.position}` },
      ],
    ],
  };
}

function renderDraftDone(day: string, chars: OfferRow[]): string {
  const testTag = isTestMattoDay(day) ? " (testipeli)" : "";
  const season = mattoSeasonTheme(day);
  const doneLine =
    season.season === "new_year"
      ? "🎆 Äänestys alkaa, kun kaikki ovat valinneet (tai draftin deadline menee umpeen). Teema paljastuu äänestyksessä; et äänestä oman joukkueesi otteluita."
      : season.season
        ? "🎄 Joukkue on paketissa! Äänestys alkaa, kun kaikki ovat valinneet (tai draftin deadline menee umpeen). Teema paljastuu äänestyksessä; et äänestä oman joukkueesi otteluita."
        : "Äänestys alkaa, kun kaikki ovat valinneet (tai draftin deadline menee umpeen). Teema paljastuu äänestyksessä; et äänestä oman joukkueesi otteluita.";
  return [
    `${mattoTitle(day, testTag)} · draft valmis · ${displayDay(day)}`,
    "",
    `Joukkueesi (${KEEP_COUNT}):`,
    ...chars.map((c) => `• <b>${escapeHtml(c.name)}</b>`),
    "",
    doneLine,
  ].join("\n");
}

function renderAnnouncement(
  botUsername: string | null,
  startedByName: string | null,
  isTest = false,
  day = "",
): string {
  const bot = botUsername ? `@${escapeHtml(botUsername)}` : "minut";
  const who = startedByName ? `${escapeHtml(startedByName)} käynnisti` : "Viikon";
  const season = day ? mattoSeasonTheme(day) : { season: null, emoji: "⚔️", label: null, themeEmoji: "" };
  const testTag = isTest ? " (testipeli)" : "";

  if (!season.season) {
    const title = isTest ? `⚔️ <b>Daily Mättö (testipeli) alkaa!</b>` : `⚔️ <b>Daily Mättö alkaa!</b>`;
    const lines = [
      title,
      ...(isTest ? ["🧪 <i>Testipeli — tuloksia tai hahmojen statsimuutoksia ei tallenneta tietokantaan.</i>"] : []),
      "",
      `${who} mättö-pelin. Jokainen saa yksityisviestinä ${OFFER_COUNT} hahmoa yksi kerrallaan — pidä tai ohita, kunnes joukkueessa on ${KEEP_COUNT}.`,
      `Tarjouksissa on vahvoja, viisaita ja heikkoja hahmoja (järjestys sekoitettu).`,
      "",
      `Draft ja äänestys toimivat myös ilman nappeja: vastaa botille <code>pidä</code>/<code>ohita</code>/<code>poista</code>, äänestyksessä joukkueen nimellä (esim. <code>Alfa</code>).`,
      `🗑️ Poista-valinta ohittaa hahmon, arpoo tilalle yhden uuden hahmon ja vie sen mätön päättyessä ryhmän poistoäänestykseen.`,
      `Draft päättyy klo ${DRAFT_DEADLINE} (tai heti kun kaikki ovat valmiita). Äänestyksessä teema paljastuu; et äänestä oman joukkueesi otteluita.`,
      `Jos et ole avannut ${bot} yksityisesti, avaa ja paina Start.`,
    ];
    return lines.join("\n");
  }

  const flavorBySeason: Record<Exclude<MattoSeason, null>, string> = {
    advent: "✨ <i>Joulu lähestyy ja glögi höyryää — päivän salainen mättöteema avautuu joulukalenterin luukusta!</i>",
    christmas: "🎁 <i>Hyvää joulua! Tänään mitellään suomalaisen joulunhengen, herkkujen ja jouluperinteiden äärellä!</i>",
    valipaivat: "🧣 <i>Välipäivien rentoa mättöä kinkun sulattelun, pakkasten ja vuodenvaihteen odotuksen hengessä!</i>",
    new_year: "🥂 <i>Hyvää uutta vuotta! Tänään räjäytetään taivas ja kisaillaan uudenvuoden teemalla!</i>",
  };
  const title = `${season.emoji} <b>Daily Mättö · ${season.label}${testTag} alkaa!</b>`;
  const lines = [
    title,
    flavorBySeason[season.season],
    ...(isTest ? ["🧪 <i>Testipeli — tuloksia tai hahmojen statsimuutoksia ei tallenneta tietokantaan.</i>"] : []),
    "",
    `🎁 ${who} joulukauden mättö-pelin. Jokainen saa yksityisviestinä ${OFFER_COUNT} hahmoa yksi kerrallaan — pidä tai ohita, kunnes joukkueessa on ${KEEP_COUNT}.`,
    `✨ Tarjouksissa on vahvoja, viisaita ja heikkoja hahmoja (järjestys sekoitettu).`,
    "",
    `🕯️ Draft ja äänestys toimivat myös ilman nappeja: vastaa botille <code>pidä</code>/<code>ohita</code>/<code>poista</code>, äänestyksessä joukkueen nimellä (esim. <code>Alfa</code>).`,
    `🗑️ Poista-valinta ohittaa hahmon, arpoo tilalle yhden uuden hahmon ja vie sen mätön päättyessä ryhmän poistoäänestykseen.`,
    `⏰ Draft päättyy klo ${DRAFT_DEADLINE} (tai heti kun kaikki ovat valmiita). Äänestyksessä päivän teema paljastuu; et äänestä oman joukkueesi otteluita.`,
    `🎅 Jos et ole avannut ${bot} yksityisesti, avaa ja paina Start.`,
  ];
  return lines.join("\n");
}

function renderBallot(opts: {
  day: string;
  theme: string;
  winStat: DndStat;
  loseStat: DndStat;
  cursor: number;
  matchups: MatchupRow[];
  labels: Map<number, string>;
  roster: Map<number, OfferRow[]>;
}): { text: string; keyboard: InlineKeyboardButton[][] } {
  const testTag = isTestMattoDay(opts.day) ? " (testipeli)" : "";
  const season = mattoSeasonTheme(opts.day);
  const themePrefix = season.themeEmoji ? `${season.themeEmoji} ` : "";
  const lines = [
    `${mattoTitle(opts.day, testTag)} · äänestys · ${displayDay(opts.day)}`,
    `${themePrefix}<b>Teema:</b> ${escapeHtml(opts.theme)}`,
    "<i>Joukkueiden omistajat paljastetaan tuloksissa. Et äänestä otteluita, joissa oma joukkueesi on mukana.</i>",
    "",
    "<b>Joukkueet</b>",
  ];
  for (const [playerId, label] of [...opts.labels.entries()].sort((a, b) => a[1].localeCompare(b[1], "fi"))) {
    const chars = opts.roster.get(playerId) ?? [];
    lines.push(`• <b>${escapeHtml(label)}</b>: ${chars.map((c) => escapeHtml(c.name)).join(", ")}`);
  }

  if (opts.matchups.length === 0) {
    lines.push("", "Ei äänestettäviä otteluita (tarvitaan vähintään 3 joukkuetta).");
    return { text: lines.join("\n"), keyboard: [] };
  }

  if (isBallotComplete(opts.cursor, opts.matchups.length)) {
    lines.push("", "✅ Kaikki ottelut äänestetty. Voit muuttaa ääniäsi, kunnes äänestys päättyy.");
    lines.push("Vastaa <code>alusta</code> aloittaaksesi uudelleen (tai napilla).");
    return { text: lines.join("\n"), keyboard: [[{ text: "↩️ Aloita äänestys alusta", callback_data: `mr:${opts.day}` }]] };
  }

  const m = opts.matchups[opts.cursor]!;
  const labelA = opts.labels.get(m.team_a) ?? "?";
  const labelB = opts.labels.get(m.team_b) ?? "?";
  lines.push("", `<b>Ottelu ${opts.cursor + 1}/${opts.matchups.length}</b>: ${escapeHtml(labelA)} vs ${escapeHtml(labelB)}`);
  lines.push(`Kumpi pärjää paremmin: <i>${escapeHtml(opts.theme)}</i>`);
  lines.push(`Vastaa <code>${escapeHtml(labelA)}</code> tai <code>${escapeHtml(labelB)}</code> (tai <code>a</code>/<code>b</code>). Alusta: <code>alusta</code>.`);
  return {
    text: lines.join("\n"),
    keyboard: [
      [
        { text: labelA, callback_data: `mv:${opts.day}:${m.id}:${m.team_a}` },
        { text: labelB, callback_data: `mv:${opts.day}:${m.id}:${m.team_b}` },
      ],
      [{ text: "↩️ Aloita alusta", callback_data: `mr:${opts.day}` }],
    ],
  };
}

function renderVoteStatus(opts: {
  day: string;
  theme?: string | null;
  winStat?: DndStat | null;
  loseStat?: DndStat | null;
  voters: { id: number; done: boolean }[];
  unreachable: number[];
  names: Map<number, string>;
  closeTime: string;
  botUsername: string | null;
  closed: boolean;
  phase: "draft" | "vote";
  drafted: { id: number; done: boolean }[];
}): string {
  const test = isTestMattoDay(opts.day);
  const testTag = test ? " (testipeli)" : "";
  const cmd = test ? "/testimatto" : "/matto";
  const shownDay = displayDay(opts.day);
  const season = mattoSeasonTheme(opts.day);
  const header = mattoTitle(opts.day, testTag);
  const themePrefix = season.themeEmoji ? `${season.themeEmoji} ` : "";
  if (opts.phase === "draft") {
    const done = opts.drafted.filter((d) => d.done);
    const lines = [
      `${header} · draft käynnissä · ${shownDay}`,
      `${season.season ? `${season.themeEmoji} ` : ""}Valitse ${KEEP_COUNT} hahmoa yksityisviestissä. Draft päättyy klo ${DRAFT_DEADLINE} tai kun kaikki ovat valmiita.`,
      "",
      `Valmiit (${done.length}/${opts.drafted.length}): ${done.length ? done.map((d) => nameOf(opts.names, d.id)).join(", ") : "–"}`,
    ];
    if (opts.unreachable.length > 0) {
      const bot = opts.botUsername ? `@${escapeHtml(opts.botUsername)}` : "minut";
      lines.push(
        "",
        `⚠️ En saanut lähetettyä draftia: ${opts.unreachable.map((id) => nameOf(opts.names, id)).join(", ")}. Avaa ${bot}, paina Start ja lähetä ${cmd}.`,
      );
    }
    return lines.join("\n");
  }

  const done = opts.voters.filter((v) => v.done);
  const lines = opts.closed
    ? [`${header} · äänestys päättyi · ${shownDay}`]
    : [
        `${header} · äänestys käynnissä · ${shownDay}`,
        opts.theme ? `${themePrefix}<b>Teema:</b> ${escapeHtml(opts.theme)}` : "",
        `Joukkueet anonyymejä; et äänestä oman joukkueesi otteluita. Äänestys päättyy, kun kaikki ovat äänestäneet, viimeistään ${closesLabel(opts.closeTime)}.`,
      ].filter(Boolean);
  lines.push("", `Äänestäneet (${done.length}/${opts.voters.length}): ${done.length ? done.map((v) => nameOf(opts.names, v.id)).join(", ") : "–"}`);
  if (!opts.closed && opts.unreachable.length > 0) {
    const bot = opts.botUsername ? `@${escapeHtml(opts.botUsername)}` : "minut";
    lines.push(
      "",
      `⚠️ En saanut lähetettyä äänestyslippua: ${opts.unreachable.map((id) => nameOf(opts.names, id)).join(", ")}. Avaa ${bot}, paina Start ja lähetä ${cmd}.`,
    );
  }
  return lines.join("\n");
}

function renderResults(opts: {
  day: string;
  theme: string;
  winStat: DndStat;
  loseStat: DndStat;
  standings: { playerId: number; rank: number; value: number }[];
  scores: Map<number, MattoScore>;
  names: Map<number, string>;
  labels: Map<number, string>;
  roster: Map<number, OfferRow[]>;
}): string {
  const test = isTestMattoDay(opts.day);
  const testTag = test ? " (testipeli – ei tallenneta)" : "";
  const season = mattoSeasonTheme(opts.day);
  const celebrationBySeason: Record<Exclude<MattoSeason, null>, string> = {
    advent: "✨ <i>Joulutunnelma tiivistyy ja tontut kirjasivat tulokset muistiin!</i>",
    christmas: "🎁 <i>Joulupukki tarkasti tulokset ja jakoi lahjat joukkueille!</i>",
    valipaivat: "❄️ <i>Välipäivien taisto on ratkennut lumituiskun keskellä!</i>",
    new_year: "🥂 <i>Rakettien loisteessa ja kuohuviinin poksahtaessa voittajat ovat selvillä!</i>",
  };
  const themePrefix = season.themeEmoji ? `${season.themeEmoji} ` : "";
  const lines = [
    `${mattoTitle(opts.day, ` – tulokset${testTag}`)} · ${displayDay(opts.day)}`,
    ...(season.season ? [celebrationBySeason[season.season]] : []),
    "",
    `${themePrefix}<b>Teema:</b> ${escapeHtml(opts.theme)}`,
    `🎲 <b>Statsimuutokset${test ? " (ei tallennettu)" : ""}:</b> ${formatThemeStakes(opts.winStat, opts.loseStat)}`,
    "",
    "<b>Sijoitukset</b>",
  ];
  for (const s of opts.standings) {
    const score = opts.scores.get(s.playerId)!;
    const label = opts.labels.get(s.playerId);
    const labelBit = label ? ` (${escapeHtml(label)})` : "";
    lines.push(
      `${placeMark(s.rank)} ${nameOf(opts.names, s.playerId)}${labelBit} · ${score.points}/${score.max} ääntä (${s.value.toFixed(1)} %)`,
    );
  }
  const maxRank = opts.standings.length ? Math.max(...opts.standings.map((s) => s.rank)) : 0;
  lines.push("", "<b>Joukkueet</b>");
  for (const s of opts.standings) {
    const chars = opts.roster.get(s.playerId) ?? [];
    const deltaTag =
      s.rank === 1
        ? ` <b>(+1 ${opts.winStat.toUpperCase()})</b>`
        : maxRank > 1 && s.rank === maxRank
          ? ` <b>(-1 ${opts.loseStat.toUpperCase()})</b>`
          : "";
    lines.push(`• ${nameOf(opts.names, s.playerId)}${deltaTag}: ${chars.map((c) => escapeHtml(c.name)).join(", ")}`);
  }
  return fit(lines);
}

// ---------- contest lifecycle ----------

async function pickThemeId(db: D1Database, day: string): Promise<number | null> {
  const seasonTag = mattoSeasonTagForDay(day);
  try {
    if (seasonTag !== null) {
      const exact = await db
        .prepare("SELECT id FROM matto_themes WHERE season_tag = ? ORDER BY RANDOM() LIMIT 1")
        .bind(seasonTag)
        .first<{ id: number }>();
      if (exact) return exact.id;

      const anySeasonal = await db
        .prepare("SELECT id FROM matto_themes WHERE season_tag IS NOT NULL ORDER BY RANDOM() LIMIT 1")
        .first<{ id: number }>();
      if (anySeasonal) return anySeasonal.id;
    } else {
      const standard = await db
        .prepare("SELECT id FROM matto_themes WHERE season_tag IS NULL ORDER BY RANDOM() LIMIT 1")
        .first<{ id: number }>();
      if (standard) return standard.id;
    }
  } catch (err) {
    if (!(err instanceof Error) || !/no such column/i.test(err.message)) throw err;
  }

  const row = await db.prepare("SELECT id FROM matto_themes ORDER BY RANDOM() LIMIT 1").first<{ id: number }>();
  return row?.id ?? null;
}

async function ensurePlayerRows(ctx: Ctx, players: { id: number; first_name: string; last_name: string | null; username: string | null }[]): Promise<void> {
  const nowIso = ctx.now.toISOString();
  for (const p of players) {
    await upsertPlayer(ctx.db, { id: p.id, is_bot: false, first_name: p.first_name, last_name: p.last_name ?? undefined, username: p.username ?? undefined }, nowIso);
  }
}

async function dealForPlayer(
  db: D1Database,
  day: string,
  playerId: number,
  strong: CharacterRow[],
  weak: CharacterRow[],
  wise: CharacterRow[],
): Promise<void> {
  const removed = await removedCharacterIds(db, playerId);
  const filterRemoved = (list: CharacterRow[]) => list.filter((c) => !removed.has(c.id));

  let playerStrong = filterRemoved(strong);
  let playerWeak = filterRemoved(weak);
  let playerWise = filterRemoved(wise);

  if (playerStrong.length < STRONG_PER_DEAL) playerStrong = strong;
  if (playerWeak.length < WEAK_PER_DEAL) playerWeak = weak;
  if (playerWise.length < WISE_PER_DEAL) playerWise = wise;

  const deal = playerWise.length >= WISE_PER_DEAL
    ? buildDeal(playerStrong, playerWeak, playerWise)
    : buildDeal(playerStrong, playerWeak);
  const stmts = deal.map((c, position) =>
    db
      .prepare(
        `INSERT INTO matto_offers (day, player_id, position, character_id, decision, decided_at)
         VALUES (?, ?, ?, ?, NULL, NULL)`,
      )
      .bind(day, playerId, position, c.id),
  );
  stmts.unshift(
    db
      .prepare("INSERT INTO matto_teams (day, player_id, label, draft_message_id, completed_at) VALUES (?, ?, NULL, NULL, NULL)")
      .bind(day, playerId),
  );
  await db.batch(stmts);
}

/** Starts a contest for `day`. Returns an error message, or null on success. */
export async function startMatto(ctx: Ctx, settings: Settings, day: string, startedBy: number | null): Promise<string | null> {
  const isTest = isTestMattoDay(day);
  const existing = await getMattoDay(ctx.db, day);
  if (existing && !existing.closed_at) return "Daily Mättö on jo käynnissä tänään.";
  if (existing?.closed_at) return "Tämän päivän mättö on jo pelattu.";

  const players = await allPlayers(ctx.db);
  if (players.length < 2) return "Tarvitaan vähintään kaksi rekisteröitynyttä pelaajaa.";

  const themeId = await pickThemeId(ctx.db, day);
  if (themeId === null) return "Teemalista on tyhjä — lisää teemoja kantaan.";

  const [strong, weak, wise] = await Promise.all([
    charactersByStrength(ctx.db, "strong"),
    charactersByStrength(ctx.db, "weak"),
    charactersByStrength(ctx.db, "wise"),
  ]);
  if (
    strong.length < STRONG_PER_DEAL ||
    weak.length < WEAK_PER_DEAL ||
    strong.length + weak.length + wise.length < OFFER_COUNT
  ) {
    return "Hahmolista on liian lyhyt draftia varten.";
  }

  await ensurePlayerRows(ctx, players);
  await ctx.db
    .prepare(
      `INSERT INTO matto_days (day, theme_id, started_by, announce_message_id, vote_opened_at, vote_message_id, closed_at)
       VALUES (?, ?, ?, NULL, NULL, NULL, NULL)`,
    )
    .bind(day, themeId, startedBy)
    .run();
  if (!isTest) {
    await claimWeek(ctx.db, day);
  }

  for (const p of players) {
    await dealForPlayer(ctx.db, day, p.id, strong, weak, wise);
  }

  const names = displayNames(players);
  const starterName = startedBy !== null ? (names.get(startedBy) ?? null) : null;
  const sent = await sendToGroup(ctx, settings, renderAnnouncement(settings.botUsername, starterName, isTest, day));
  await ctx.db.prepare("UPDATE matto_days SET announce_message_id = ? WHERE day = ?").bind(sent.message_id, day).run();

  const unreachable: number[] = [];
  for (const p of players) {
    const ok = await sendDraftCard(ctx, day, p.id);
    if (!ok) unreachable.push(p.id);
  }

  const status = await sendToGroup(
    ctx,
    settings,
    renderVoteStatus({
      day,
      voters: [],
      unreachable,
      names,
      closeTime: ctx.closeTime,
      botUsername: settings.botUsername,
      closed: false,
      phase: "draft",
      drafted: players.map((p) => ({ id: p.id, done: false })),
    }),
  );
  await ctx.db.prepare("UPDATE matto_days SET vote_message_id = ? WHERE day = ?").bind(status.message_id, day).run();
  return null;
}

async function sendDraftCard(ctx: Ctx, day: string, playerId: number): Promise<boolean> {
  const offers = await offersFor(ctx.db, day, playerId);
  const team = await getTeam(ctx.db, day, playerId);
  if (team?.completed_at) {
    try {
      await ctx.tg.call("sendMessage", {
        chat_id: playerId,
        text: renderDraftDone(day, await keptOffers(ctx.db, day, playerId)),
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
      });
      return true;
    } catch (err) {
      console.warn("matto draft-done not delivered", err instanceof Error ? err.message : err);
      return false;
    }
  }

  const { kept, index, remaining } = draftProgress(offers);
  if (index >= offers.length) return true;
  const current = offers[index]!;
  const forced = mustKeep(kept, remaining);
  const replacementAvailable = offers.length <= OFFER_COUNT;
  const canRemoveCard = canRemove(kept, remaining, replacementAvailable);
  const keptList = offers.filter((o) => o.decision === "keep" || o.decision === "forced");
  const { text, keyboard } = renderDraftCard({
    day,
    characterName: current.name,
    characterStats: current,
    position: current.position,
    totalOffers: offers.length,
    kept,
    remaining,
    forced,
    canRemove: canRemoveCard,
    keptOffers: keptList,
  });

  try {
    if (team?.draft_message_id) {
      await ctx.tg.call("editMessageText", {
        chat_id: playerId,
        message_id: team.draft_message_id,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: keyboard },
      });
      return true;
    }
    const sent = await ctx.tg.call<Message>("sendMessage", {
      chat_id: playerId,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: keyboard },
    });
    await ctx.db
      .prepare("UPDATE matto_teams SET draft_message_id = ? WHERE day = ? AND player_id = ?")
      .bind(sent.message_id, day, playerId)
      .run();
    return true;
  } catch (err) {
    console.warn("matto draft not delivered", err instanceof Error ? err.message : err);
    return false;
  }
}

async function refreshGroupStatus(ctx: Ctx, settings: Settings, day: string): Promise<void> {
  const row = await getMattoDay(ctx.db, day);
  if (!row || !row.vote_message_id || settings.groupChatId === null) return;
  const [players, teams, ballots, matchups] = await Promise.all([
    allPlayers(ctx.db),
    teamsFor(ctx.db, day),
    ballotsFor(ctx.db, day),
    matchupsFor(ctx.db, day),
  ]);
  const names = displayNames(players);
  const phase = row.vote_opened_at ? "vote" : "draft";
  const text = renderVoteStatus({
    day,
    theme: phase === "vote" ? row.theme_text : null,
    winStat: phase === "vote" ? row.win_stat : null,
    loseStat: phase === "vote" ? row.lose_stat : null,
    voters: ballots.map((b) => ({ id: b.voter_id, done: isVoterBallotDone(b.cursor, matchups, b.voter_id) })),
    unreachable:
      phase === "vote"
        ? ballots.filter((b) => b.ballot_message_id === null).map((b) => b.voter_id)
        : teams.filter((t) => t.draft_message_id === null && !t.completed_at).map((t) => t.player_id),
    names,
    closeTime: ctx.closeTime,
    botUsername: settings.botUsername,
    closed: row.closed_at !== null,
    phase,
    drafted: players.map((p) => ({ id: p.id, done: Boolean(teams.find((t) => t.player_id === p.id)?.completed_at) })),
  });
  try {
    await ctx.tg.call("editMessageText", {
      chat_id: settings.groupChatId,
      message_id: row.vote_message_id,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
  } catch (err) {
    if (!isNotModified(err)) console.warn("matto status not updated", err instanceof Error ? err.message : err);
  }
}

async function completeDraft(ctx: Ctx, settings: Settings, day: string, playerId: number): Promise<void> {
  const nowIso = ctx.now.toISOString();
  await ctx.db
    .prepare("UPDATE matto_teams SET completed_at = ? WHERE day = ? AND player_id = ? AND completed_at IS NULL")
    .bind(nowIso, day, playerId)
    .run();
  const chars = await keptOffers(ctx.db, day, playerId);
  const team = await getTeam(ctx.db, day, playerId);
  const text = renderDraftDone(day, chars);
  try {
    if (team?.draft_message_id) {
      await ctx.tg.call("editMessageText", {
        chat_id: playerId,
        message_id: team.draft_message_id,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
      });
    } else {
      await ctx.tg.call("sendMessage", { chat_id: playerId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } });
    }
  } catch (err) {
    console.warn("matto draft complete not delivered", err instanceof Error ? err.message : err);
  }

  await refreshGroupStatus(ctx, settings, day);
  const [players, teams] = await Promise.all([allPlayers(ctx.db), teamsFor(ctx.db, day)]);
  if (players.length >= 2 && players.every((p) => teams.some((t) => t.player_id === p.id && t.completed_at))) {
    await openMattoVote(ctx, settings, day);
  }
}

async function assignLabels(db: D1Database, day: string, playerIds: number[]): Promise<Map<number, string>> {
  const labels = shuffled(TEAM_LABELS).slice(0, playerIds.length);
  const order = shuffled(playerIds);
  const map = new Map<number, string>();
  const stmts = order.map((id, i) => {
    const label = labels[i]!;
    map.set(id, label);
    return db.prepare("UPDATE matto_teams SET label = ? WHERE day = ? AND player_id = ?").bind(label, day, id);
  });
  await db.batch(stmts);
  return map;
}

export async function openMattoVote(ctx: Ctx, settings: Settings, day: string): Promise<void> {
  const row = await getMattoDay(ctx.db, day);
  if (!row || row.vote_opened_at || row.closed_at) return;

  const claimed = await ctx.db
    .prepare(
      `UPDATE matto_days SET vote_opened_at = ?
       WHERE day = ? AND vote_opened_at IS NULL AND closed_at IS NULL`,
    )
    .bind(ctx.now.toISOString(), day)
    .run();
  if (claimed.meta.changes === 0) return;

  const teams = (await teamsFor(ctx.db, day)).filter((t) => t.completed_at);
  // Need 3+ teams: round-robin without voting on your own matchups leaves nothing with only 2.
  if (teams.length < 3) {
    await closeMatto(ctx, settings, day, true);
    await sendToGroup(
      ctx,
      settings,
      `${mattoSeasonTheme(day).emoji} Daily Mättö (${displayDay(day)}): äänestykseen tarvitaan vähintään 3 valmista joukkuetta (nyt ${teams.length}), joten äänestystä ei järjestetä.`,
    );
    return;
  }

  const playerIds = teams.map((t) => t.player_id);
  await assignLabels(ctx.db, day, playerIds);
  const pairs = buildMatchups(playerIds);
  await ctx.db.batch(
    pairs.map((p, i) =>
      ctx.db
        .prepare("INSERT INTO matto_matchups (day, sort_order, team_a, team_b) VALUES (?, ?, ?, ?)")
        .bind(day, i, p.teamA, p.teamB),
    ),
  );

  const players = await allPlayers(ctx.db);
  for (const p of players) {
    await ctx.db
      .prepare("INSERT INTO matto_ballots (day, voter_id, ballot_message_id, cursor, updated_at) VALUES (?, ?, NULL, 0, NULL) ON CONFLICT DO NOTHING")
      .bind(day, p.id)
      .run();
    await sendMattoBallot(ctx, settings, day, p.id);
  }

  await refreshGroupStatus(ctx, settings, day);
}

async function rosterMap(db: D1Database, day: string, playerIds: number[]): Promise<Map<number, OfferRow[]>> {
  const map = new Map<number, OfferRow[]>();
  for (const id of playerIds) map.set(id, await keptOffers(db, day, id));
  return map;
}

async function labelMap(teams: TeamRow[]): Promise<Map<number, string>> {
  return new Map(teams.filter((t) => t.label).map((t) => [t.player_id, t.label!]));
}

async function sendMattoBallot(ctx: Ctx, settings: Settings, day: string, voterId: number): Promise<boolean> {
  const [ballot, matchups, teams, dayRow] = await Promise.all([
    getBallot(ctx.db, day, voterId),
    matchupsFor(ctx.db, day),
    teamsFor(ctx.db, day),
    getMattoDay(ctx.db, day),
  ]);
  if (!ballot || !dayRow) return false;
  const finished = teams.filter((t) => t.completed_at);
  const labels = await labelMap(finished);
  const roster = await rosterMap(ctx.db, day, finished.map((t) => t.player_id));
  const mine = matchupsForVoter(matchups, voterId);
  const { text, keyboard } = renderBallot({
    day,
    theme: dayRow.theme_text,
    winStat: dayRow.win_stat,
    loseStat: dayRow.lose_stat,
    cursor: ballot.cursor,
    matchups: mine,
    labels,
    roster,
  });
  try {
    if (ballot.ballot_message_id) {
      await ctx.tg.call("editMessageText", {
        chat_id: voterId,
        message_id: ballot.ballot_message_id,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: keyboard },
      });
      return true;
    }
    const sent = await ctx.tg.call<Message>("sendMessage", {
      chat_id: voterId,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: keyboard },
    });
    await ctx.db
      .prepare("UPDATE matto_ballots SET ballot_message_id = ?, updated_at = ? WHERE day = ? AND voter_id = ?")
      .bind(sent.message_id, ctx.now.toISOString(), day, voterId)
      .run();
    return true;
  } catch (err) {
    console.warn("matto ballot not delivered", err instanceof Error ? err.message : err);
    return false;
  }
}

async function revertMattoStatChanges(db: D1Database, day: string): Promise<void> {
  const { results } = await db
    .prepare("SELECT character_id, stat, delta FROM matto_stat_changes WHERE day = ?")
    .bind(day)
    .all<{ character_id: number; stat: DndStat; delta: number }>();
  if (results.length === 0) return;
  const stmts: D1PreparedStatement[] = [];
  for (const r of results) {
    if (!DND_STATS.includes(r.stat)) continue;
    stmts.push(
      db
        .prepare(`UPDATE matto_characters SET ${r.stat} = MAX(1, ${r.stat} - ?) WHERE id = ?`)
        .bind(r.delta, r.character_id),
    );
  }
  stmts.push(db.prepare("DELETE FROM matto_stat_changes WHERE day = ?").bind(day));
  await db.batch(stmts);
}

async function applyMattoStatChanges(
  db: D1Database,
  day: string,
  standings: readonly { playerId: number; rank: number; value: number }[],
  roster: ReadonlyMap<number, readonly OfferRow[]>,
  winStat: DndStat,
  loseStat: DndStat,
): Promise<void> {
  await revertMattoStatChanges(db, day);
  const teamCharIds = new Map<number, number[]>();
  for (const [playerId, chars] of roster) {
    teamCharIds.set(
      playerId,
      chars.map((c) => c.character_id),
    );
  }
  const changes = computeMattoStatChanges(standings, teamCharIds, winStat, loseStat);
  if (changes.length === 0) return;
  const stmts: D1PreparedStatement[] = [];
  for (const ch of changes) {
    if (!DND_STATS.includes(ch.stat)) continue;
    stmts.push(
      db
        .prepare(
          `INSERT INTO matto_stat_changes (day, character_id, stat, delta) VALUES (?, ?, ?, ?)
           ON CONFLICT(day, character_id, stat) DO UPDATE SET delta = matto_stat_changes.delta + excluded.delta`,
        )
        .bind(day, ch.characterId, ch.stat, ch.delta),
    );
    stmts.push(
      db
        .prepare(`UPDATE matto_characters SET ${ch.stat} = MAX(1, ${ch.stat} + ?) WHERE id = ?`)
        .bind(ch.delta, ch.characterId),
    );
  }
  await db.batch(stmts);
}

interface RemovalPollRow {
  id: number;
  character_id: number;
  day: string;
  message_id: number | null;
  status: "open" | "retired" | "kept";
  resolved_at: string | null;
  character_name: string;
  remove_count: number;
  keep_count: number;
}

function renderRemovalPollMessage(
  day: string,
  polls: RemovalPollRow[],
  playerCount: number,
): { text: string; keyboard: InlineKeyboardButton[][] } {
  const isTest = isTestMattoDay(day);
  const testTag = isTest ? " (testipelistä)" : "";
  const isoDay = displayDay(day);
  const needed = Math.floor(playerCount / 2) + 1;

  const lines = [
    `🗳️ <b>Daily Mättö${testTag} · poistoäänestys · ${isoDay}</b>`,
    `Poistuu kaikilta, jos vähintään ${needed}/${playerCount} äänestää 🗑️.`,
    "",
  ];

  const keyboard: InlineKeyboardButton[][] = [];

  for (const p of polls) {
    if (p.status === "retired") {
      lines.push(`🗑️ <b><s>${escapeHtml(p.character_name)}</s></b> — poistettu pelistä (🗑️ ${p.remove_count} · ✅ ${p.keep_count})`);
    } else if (p.status === "kept") {
      lines.push(`✅ <b>${escapeHtml(p.character_name)}</b> — pysyy pelissä (🗑️ ${p.remove_count} · ✅ ${p.keep_count})`);
    } else {
      lines.push(`• <b>${escapeHtml(p.character_name)}</b> — 🗑️ ${p.remove_count} · ✅ ${p.keep_count}`);
      const shortName = p.character_name.length > 22 ? p.character_name.slice(0, 20) + "…" : p.character_name;
      keyboard.push([
        { text: `🗑️ ${shortName}`, callback_data: `mp:${p.id}:r` },
        { text: "✅ Pidä", callback_data: `mp:${p.id}:k` },
      ]);
    }
  }

  return { text: fit(lines), keyboard };
}

async function pollsForMessage(db: D1Database, messageId: number): Promise<RemovalPollRow[]> {
  const { results } = await db
    .prepare(
      `SELECT p.id, p.character_id, p.day, p.message_id, p.status, p.resolved_at,
              c.name AS character_name,
              COALESCE(SUM(CASE WHEN v.choice = 'remove' THEN 1 ELSE 0 END), 0) AS remove_count,
              COALESCE(SUM(CASE WHEN v.choice = 'keep' THEN 1 ELSE 0 END), 0) AS keep_count
       FROM matto_removal_polls p
       JOIN matto_characters c ON c.id = p.character_id
       LEFT JOIN matto_removal_votes v ON v.poll_id = p.id
       WHERE p.message_id = ?
       GROUP BY p.id
       ORDER BY p.id`,
    )
    .bind(messageId)
    .all<RemovalPollRow>();
  return results;
}

async function unpostedPollsForDay(db: D1Database, day: string): Promise<RemovalPollRow[]> {
  const { results } = await db
    .prepare(
      `SELECT p.id, p.character_id, p.day, p.message_id, p.status, p.resolved_at,
              c.name AS character_name,
              COALESCE(SUM(CASE WHEN v.choice = 'remove' THEN 1 ELSE 0 END), 0) AS remove_count,
              COALESCE(SUM(CASE WHEN v.choice = 'keep' THEN 1 ELSE 0 END), 0) AS keep_count
       FROM matto_removal_polls p
       JOIN matto_characters c ON c.id = p.character_id
       LEFT JOIN matto_removal_votes v ON v.poll_id = p.id
       WHERE p.day = ? AND p.message_id IS NULL
       GROUP BY p.id
       ORDER BY p.id`,
    )
    .bind(day)
    .all<RemovalPollRow>();
  return results;
}

export async function postRemovalVote(ctx: Ctx, settings: Settings, day: string): Promise<void> {
  const unposted = await unpostedPollsForDay(ctx.db, day);
  if (unposted.length === 0) return;

  const players = await allPlayers(ctx.db);
  const { text, keyboard } = renderRemovalPollMessage(day, unposted, players.length);

  try {
    const sent = await sendToGroup(
      ctx,
      settings,
      text,
      keyboard.length > 0 ? { replyMarkup: { inline_keyboard: keyboard } } : {},
    );
    const pollIds = unposted.map((p) => p.id);
    await ctx.db.batch(
      pollIds.map((id) =>
        ctx.db.prepare("UPDATE matto_removal_polls SET message_id = ? WHERE id = ?").bind(sent.message_id, id),
      ),
    );
  } catch (err) {
    console.warn("failed to post matto removal vote", err instanceof Error ? err.message : err);
  }
}

async function closeMatto(ctx: Ctx, settings: Settings, day: string, cancelled: boolean): Promise<void> {
  const isTest = isTestMattoDay(day);
  const closed = await ctx.db
    .prepare(
      `UPDATE matto_days SET closed_at = ?, vote_opened_at = CASE WHEN ? THEN NULL ELSE vote_opened_at END
       WHERE day = ? AND closed_at IS NULL`,
    )
    .bind(ctx.now.toISOString(), cancelled ? 1 : 0, day)
    .run();
  if (closed.meta.changes === 0) return;

  if (cancelled) {
    await refreshGroupStatus(ctx, settings, day);
    await postRemovalVote(ctx, settings, day);
    if (isTest) await wipeMattoDay(ctx.db, day, { keepRemovals: true });
    return;
  }

  await refreshGroupStatus(ctx, settings, day);
  const [row, teams, matchups, votes, players] = await Promise.all([
    getMattoDay(ctx.db, day),
    teamsFor(ctx.db, day),
    matchupsFor(ctx.db, day),
    votesForDay(ctx.db, day),
    allPlayers(ctx.db),
  ]);
  if (!row) return;

  const finished = teams.filter((t) => t.completed_at && t.label);
  const teamIds = finished.map((t) => t.player_id);
  const scores = mattoScores(
    teamIds,
    matchups.map((m) => ({ id: m.id, teamA: m.team_a, teamB: m.team_b })),
    votes.map((v) => ({ matchupId: v.matchup_id, choice: v.choice })),
  );
  const counted = new Map([...scores].filter(([, s]) => s.max > 0));
  if (counted.size === 0) {
    await sendToGroup(ctx, settings, `${mattoSeasonTheme(day).emoji} Daily Mättö (${displayDay(day)}): äänestys päättyi, mutta ääniä ei tullut.`);
    await postRemovalVote(ctx, settings, day);
    if (isTest) await wipeMattoDay(ctx.db, day, { keepRemovals: true });
    return;
  }

  const standings = rank([...counted].map(([playerId, s]) => ({ playerId, value: mattoPercent(s) })));
  if (!isTest) {
    await savePlacements(
      ctx.db,
      day,
      standings.map((s) => ({ category: "matto" as const, playerId: s.playerId, rank: s.rank, value: s.value })),
      ["matto"],
    );
  }

  const initialRoster = await rosterMap(ctx.db, day, teamIds);
  if (!isTest) {
    await applyMattoStatChanges(ctx.db, day, standings, initialRoster, row.win_stat, row.lose_stat);
  }
  const updatedRoster = isTest ? initialRoster : await rosterMap(ctx.db, day, teamIds);

  const names = displayNames(players);
  const labels = await labelMap(finished);
  const sent = await sendToGroup(
    ctx,
    settings,
    renderResults({
      day,
      theme: row.theme_text,
      winStat: row.win_stat,
      loseStat: row.lose_stat,
      standings,
      scores: counted,
      names,
      labels,
      roster: updatedRoster,
    }),
  );

  if (!isTest) {
    try {
      await enqueueAiJob(ctx.db, {
        eventKey: `matto_closed:${day}`,
        kind: "matto_closed",
        targetDay: day,
        chatId: settings.groupChatId!,
        threadId: settings.groupThreadId,
        replyToMessageId: sent.message_id,
        nowIso: ctx.now.toISOString(),
      });
    } catch (err) {
      console.warn("matto_closed ai job enqueue failed", err);
    }
  }

  await postRemovalVote(ctx, settings, day);

  if (isTest) {
    await wipeMattoDay(ctx.db, day, { keepRemovals: true });
  }
}

// ---------- tick ----------

export async function mattoTick(ctx: Ctx, settings: Settings): Promise<void> {
  for (const row of await openMattoDays(ctx.db)) {
    if (!dayIsClosed(ctx, displayDay(row.day))) continue;
    if (row.vote_opened_at) await closeMatto(ctx, settings, row.day, false);
    else await closeMatto(ctx, settings, row.day, true);
  }

  const { date: day, time } = localParts(ctx.now, ctx.timeZone);
  if (dayIsClosed(ctx, day)) return;

  for (const candidateDay of [day, testMattoDayKey(day)]) {
    const open = await getMattoDay(ctx.db, candidateDay);
    if (open && !open.closed_at && !open.vote_opened_at && time >= DRAFT_DEADLINE) {
      await openMattoVote(ctx, settings, candidateDay);
    }
  }

  if (time < DRAFT_TIME) return;
  // Schedule the week's day on a tick of its own. Starting in the same tick would surprise
  // other contests/tests the first time the key is written; the next minute starts if needed.
  const monday = weekMonday(day);
  const weekKey = `matto_week:${monday}`;
  const scheduled = await ctx.db.prepare("SELECT value FROM settings WHERE key = ?").bind(weekKey).first<{ value: string }>();
  if (!scheduled) {
    await weeklyMattoDay(ctx.db, day);
    return;
  }
  if (scheduled.value !== day) return;
  if (await getMattoDay(ctx.db, day)) return;
  await startMatto(ctx, settings, day, null);
}

// ---------- callbacks ----------

export async function handleMattoTap(ctx: Ctx, settings: Settings, cq: CallbackQuery): Promise<void> {
  const answer = (text: string) => tryCall(ctx, "answerCallbackQuery", { callback_query_id: cq.id, text });
  const data = cq.data ?? "";

  const draft = /^m([ksx]):((?:test:)?\d{4}-\d{2}-\d{2}):(\d+)$/.exec(data);
  if (draft) {
    await handleDraftTap(ctx, settings, cq, draft[1] as "k" | "s" | "x", draft[2]!, Number(draft[3]), answer);
    return;
  }

  const pollVote = /^mp:(\d+):([rk])$/.exec(data);
  if (pollVote) {
    await handleRemovalPollVote(ctx, settings, cq, Number(pollVote[1]), pollVote[2] as "r" | "k", answer);
    return;
  }

  const reset = /^mr:((?:test:)?\d{4}-\d{2}-\d{2})$/.exec(data);
  if (reset) {
    await handleVoteReset(ctx, settings, cq, reset[1]!, answer);
    return;
  }

  const vote = /^mv:((?:test:)?\d{4}-\d{2}-\d{2}):(\d+):(\d+)$/.exec(data);
  if (vote) {
    await handleVotePick(ctx, settings, cq, vote[1]!, Number(vote[2]), Number(vote[3]), answer);
    return;
  }

  await answer("");
}

/** Shared draft keep/skip/remove. `expectedPosition` is set for button taps; text replies use the current card. */
async function applyDraftChoice(
  ctx: Ctx,
  settings: Settings,
  playerId: number,
  day: string,
  kind: "k" | "s" | "x",
  expectedPosition: number | null,
): Promise<{ ok: boolean; note: string }> {
  const row = await getMattoDay(ctx.db, day);
  if (!row || row.closed_at || row.vote_opened_at) return { ok: false, note: "Draft on jo päättynyt." };
  const offers = await offersFor(ctx.db, day, playerId);
  if (offers.length === 0) return { ok: false, note: "Sinulla ei ole draftia tähän peliin." };
  const team = await getTeam(ctx.db, day, playerId);
  if (team?.completed_at) return { ok: false, note: "Joukkueesi on jo valmis." };

  const { kept, index, remaining } = draftProgress(offers);
  const current = offers[index];
  if (!current) return { ok: false, note: "Draft on jo päättynyt." };
  if (expectedPosition !== null && current.position !== expectedPosition) {
    return { ok: false, note: "Tämä tarjous ei ole enää voimassa. Katso uusin draft-viesti tai lähetä /matto." };
  }

  const replacementAvailable = offers.length <= OFFER_COUNT;

  let decision: "keep" | "skip" | "forced";
  if (kind === "s") {
    if (!canSkip(kept, remaining) || mustKeep(kept, remaining)) {
      return { ok: false, note: "Et voi ohittaa — tämä hahmo on pakko ottaa. Vastaa: pidä" };
    }
    decision = "skip";
  } else if (kind === "x") {
    if (!canRemove(kept, remaining, replacementAvailable)) {
      return { ok: false, note: "Et voi poistaa — tämä hahmo on pakko ottaa (korvaava hahmo on jo käytetty). Vastaa: pidä" };
    }
    decision = "skip";
  } else {
    decision = mustKeep(kept, remaining) ? "forced" : "keep";
  }

  await ctx.db
    .prepare("UPDATE matto_offers SET decision = ?, decided_at = ? WHERE day = ? AND player_id = ? AND position = ? AND decision IS NULL")
    .bind(decision, ctx.now.toISOString(), day, playerId, current.position)
    .run();

  let replaced = false;
  if (kind === "x") {
    const isoDay = displayDay(day);
    const nowIso = ctx.now.toISOString();
    await ctx.db
      .prepare(
        `INSERT INTO matto_removed_characters (player_id, character_id, day, removed_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(player_id, character_id) DO NOTHING`,
      )
      .bind(playerId, current.character_id, isoDay, nowIso)
      .run();

    await nominateForRemoval(ctx.db, day, playerId, current.character_id, nowIso);

    if (replacementAvailable) {
      const repl = await pickReplacement(ctx.db, day, playerId, current.strength);
      if (repl) {
        const nextPos = offers.length;
        await ctx.db
          .prepare(
            `INSERT INTO matto_offers (day, player_id, position, character_id, decision, decided_at)
             VALUES (?, ?, ?, ?, NULL, NULL)`,
          )
          .bind(day, playerId, nextPos, repl.id)
          .run();
        replaced = true;
      }
    }
  }

  const nextOffers = await offersFor(ctx.db, day, playerId);
  const nextKept = nextOffers.filter((o) => o.decision === "keep" || o.decision === "forced").length;
  let note: string;
  if (kind === "x") {
    note = replaced ? "Poistettu — uusi hahmo arvottu tilalle." : "Poistettu.";
  } else if (decision === "skip") {
    note = "Ohitettu.";
  } else {
    note = "Pidetty!";
  }

  if (nextKept >= KEEP_COUNT) {
    const leftovers = nextOffers.filter((o) => o.decision === null);
    if (leftovers.length) {
      await ctx.db.batch(
        leftovers.map((o) =>
          ctx.db
            .prepare("UPDATE matto_offers SET decision = 'skip', decided_at = ? WHERE day = ? AND player_id = ? AND position = ?")
            .bind(ctx.now.toISOString(), day, playerId, o.position),
        ),
      );
    }
    await completeDraft(ctx, settings, day, playerId);
    return { ok: true, note };
  }

  let working = await offersFor(ctx.db, day, playerId);
  let prog = draftProgress(working);
  const repAvail = working.length <= OFFER_COUNT;
  while (!repAvail && prog.remaining > 0 && mustKeep(prog.kept, prog.remaining) && prog.kept < KEEP_COUNT) {
    const card = working[prog.index]!;
    await ctx.db
      .prepare("UPDATE matto_offers SET decision = 'forced', decided_at = ? WHERE day = ? AND player_id = ? AND position = ?")
      .bind(ctx.now.toISOString(), day, playerId, card.position)
      .run();
    working = await offersFor(ctx.db, day, playerId);
    prog = draftProgress(working);
    if (prog.kept >= KEEP_COUNT) {
      await completeDraft(ctx, settings, day, playerId);
      return { ok: true, note };
    }
  }

  await sendDraftCard(ctx, day, playerId);
  return { ok: true, note };
}

async function applyVoteReset(ctx: Ctx, settings: Settings, voterId: number, day: string): Promise<{ ok: boolean; note: string }> {
  const row = await getMattoDay(ctx.db, day);
  if (!row?.vote_opened_at || row.closed_at) return { ok: false, note: "Äänestys ei ole käynnissä." };
  const matchups = await matchupsFor(ctx.db, day);
  if (matchups.length) {
    await ctx.db
      .prepare(`DELETE FROM matto_votes WHERE voter_id = ? AND matchup_id IN (SELECT id FROM matto_matchups WHERE day = ?)`)
      .bind(voterId, day)
      .run();
  }
  await ctx.db
    .prepare("UPDATE matto_ballots SET cursor = 0, ballot_message_id = NULL, updated_at = ? WHERE day = ? AND voter_id = ?")
    .bind(ctx.now.toISOString(), day, voterId)
    .run();
  await sendMattoBallot(ctx, settings, day, voterId);
  await refreshGroupStatus(ctx, settings, day);
  return { ok: true, note: "Äänestys aloitettu alusta." };
}

async function applyVoteChoice(
  ctx: Ctx,
  settings: Settings,
  voterId: number,
  day: string,
  choice: number,
  expectedMatchupId: number | null,
): Promise<{ ok: boolean; note: string }> {
  const row = await getMattoDay(ctx.db, day);
  if (!row?.vote_opened_at || row.closed_at) return { ok: false, note: "Äänestys ei ole käynnissä." };
  const ballot = await getBallot(ctx.db, day, voterId);
  if (!ballot) return { ok: false, note: "Sinulla ei ole äänestyslippua. Lähetä /matto." };
  const matchups = await matchupsFor(ctx.db, day);
  const mine = matchupsForVoter(matchups, voterId);
  if (isBallotComplete(ballot.cursor, mine.length)) {
    return { ok: false, note: "Äänesi on jo tallessa. Vastaa <code>alusta</code>, jos haluat vaihtaa." };
  }
  const current = mine[ballot.cursor];
  if (!current) return { ok: false, note: "Äänestys on jo päättynyt." };
  if (expectedMatchupId !== null && current.id !== expectedMatchupId) {
    return { ok: false, note: "Tämä ottelu ei ole vuorossa. Katso uusin äänestysviesti tai lähetä /matto." };
  }
  if (choice !== current.team_a && choice !== current.team_b) {
    return { ok: false, note: "Virheellinen valinta." };
  }

  await ctx.db
    .prepare(
      `INSERT INTO matto_votes (matchup_id, voter_id, choice, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(matchup_id, voter_id) DO UPDATE SET choice = excluded.choice, updated_at = excluded.updated_at`,
    )
    .bind(current.id, voterId, choice, ctx.now.toISOString())
    .run();
  const nextCursor = ballot.cursor + 1;
  await ctx.db
    .prepare("UPDATE matto_ballots SET cursor = ?, updated_at = ? WHERE day = ? AND voter_id = ?")
    .bind(nextCursor, ctx.now.toISOString(), day, voterId)
    .run();

  await sendMattoBallot(ctx, settings, day, voterId);

  const wasComplete = isBallotComplete(ballot.cursor, mine.length);
  const nowComplete = isBallotComplete(nextCursor, mine.length);
  if (wasComplete !== nowComplete) {
    await refreshGroupStatus(ctx, settings, day);
    if (nowComplete) {
      const ballots = await ballotsFor(ctx.db, day);
      if (ballots.every((b) => isVoterBallotDone(b.cursor, matchups, b.voter_id))) {
        await closeMatto(ctx, settings, day, false);
      }
    }
  }
  return { ok: true, note: "Ääni tallessa." };
}

async function handleRemovalPollVote(
  ctx: Ctx,
  settings: Settings,
  cq: CallbackQuery,
  pollId: number,
  choice: "r" | "k",
  answer: (text: string) => Promise<boolean>,
): Promise<void> {
  const players = await allPlayers(ctx.db);
  const isRegistered = players.some((p) => p.id === cq.from.id);
  if (!isRegistered) {
    await answer("Vain rekisteröityneet pelaajat voivat äänestää.");
    return;
  }

  const poll = await ctx.db
    .prepare(
      `SELECT p.id, p.character_id, p.day, p.message_id, p.status, p.resolved_at, c.name AS character_name
       FROM matto_removal_polls p
       JOIN matto_characters c ON c.id = p.character_id
       WHERE p.id = ?`,
    )
    .bind(pollId)
    .first<{ id: number; character_id: number; day: string; message_id: number | null; status: "open" | "retired" | "kept"; resolved_at: string | null; character_name: string }>();

  if (!poll) {
    await answer("Äänestystä ei löytynyt.");
    return;
  }
  if (poll.status !== "open") {
    await answer("Tämä äänestys on jo ratkennut.");
    return;
  }

  const choiceDb = choice === "r" ? "remove" : "keep";
  await ctx.db
    .prepare(
      `INSERT INTO matto_removal_votes (poll_id, voter_id, choice, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(poll_id, voter_id) DO UPDATE SET choice = excluded.choice, updated_at = excluded.updated_at`,
    )
    .bind(pollId, cq.from.id, choiceDb, ctx.now.toISOString())
    .run();

  const votes = await ctx.db
    .prepare("SELECT choice, COUNT(*) AS count FROM matto_removal_votes WHERE poll_id = ? GROUP BY choice")
    .bind(pollId)
    .all<{ choice: string; count: number }>();
  const removeCount = votes.results.find((v) => v.choice === "remove")?.count ?? 0;
  const keepCount = votes.results.find((v) => v.choice === "keep")?.count ?? 0;

  const outcome = removalOutcome(removeCount, keepCount, players.length);
  let note = choice === "r" ? "Ääni annettu: 🗑️ Poista" : "Ääni annettu: ✅ Pidä";
  if (outcome === "retired") {
    const nowIso = ctx.now.toISOString();
    await ctx.db
      .prepare("UPDATE matto_removal_polls SET status = 'retired', resolved_at = ? WHERE id = ?")
      .bind(nowIso, pollId)
      .run();
    await ctx.db
      .prepare("UPDATE matto_characters SET retired_at = ? WHERE id = ?")
      .bind(nowIso, poll.character_id)
      .run();
    note = `🗑️ ${poll.character_name} poistettu pelistä!`;
  } else if (outcome === "kept") {
    const nowIso = ctx.now.toISOString();
    await ctx.db
      .prepare("UPDATE matto_removal_polls SET status = 'kept', resolved_at = ? WHERE id = ?")
      .bind(nowIso, pollId)
      .run();
    note = `✅ ${poll.character_name} pysyy pelissä!`;
  }

  await answer(note);

  const messageId = poll.message_id ?? cq.message?.message_id;
  if (messageId && settings.groupChatId) {
    const allInMessage = await pollsForMessage(ctx.db, messageId);
    if (allInMessage.length > 0) {
      const { text, keyboard } = renderRemovalPollMessage(poll.day, allInMessage, players.length);
      try {
        await ctx.tg.call("editMessageText", {
          chat_id: settings.groupChatId,
          message_id: messageId,
          text,
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          reply_markup: keyboard.length > 0 ? { inline_keyboard: keyboard } : undefined,
        });
      } catch (err) {
        if (!isNotModified(err)) {
          console.warn("failed to edit removal poll message", err instanceof Error ? err.message : err);
        }
      }
    }
  }
}

async function handleDraftTap(
  ctx: Ctx,
  settings: Settings,
  cq: CallbackQuery,
  kind: "k" | "s" | "x",
  day: string,
  position: number,
  answer: (text: string) => Promise<boolean>,
): Promise<void> {
  const result = await applyDraftChoice(ctx, settings, cq.from.id, day, kind, position);
  await answer(result.note.replace(/<[^>]+>/g, ""));
}

async function handleVoteReset(
  ctx: Ctx,
  settings: Settings,
  cq: CallbackQuery,
  day: string,
  answer: (text: string) => Promise<boolean>,
): Promise<void> {
  if (cq.message) {
    await ctx.db
      .prepare("UPDATE matto_ballots SET ballot_message_id = ? WHERE day = ? AND voter_id = ?")
      .bind(cq.message.message_id, day, cq.from.id)
      .run();
  }
  const result = await applyVoteReset(ctx, settings, cq.from.id, day);
  await answer(result.note.replace(/<[^>]+>/g, ""));
}

async function handleVotePick(
  ctx: Ctx,
  settings: Settings,
  cq: CallbackQuery,
  day: string,
  matchupId: number,
  choice: number,
  answer: (text: string) => Promise<boolean>,
): Promise<void> {
  if (cq.message) {
    await ctx.db
      .prepare("UPDATE matto_ballots SET ballot_message_id = ? WHERE day = ? AND voter_id = ?")
      .bind(cq.message.message_id, day, cq.from.id)
      .run();
  }
  const result = await applyVoteChoice(ctx, settings, cq.from.id, day, choice, matchupId);
  await answer(result.note.replace(/<[^>]+>/g, ""));
}

function normalizeMattoText(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/^\/+/, "");
}

export function parseDraftTextChoice(text: string): "k" | "s" | "x" | null {
  const t = normalizeMattoText(text);
  if (["pida", "keep", "p", "+"].includes(t)) return "k";
  if (["ohita", "skip", "o", "-"].includes(t)) return "s";
  if (["poista", "remove", "x", "del", "delete"].includes(t)) return "x";
  return null;
}

export function parseVoteResetText(text: string): boolean {
  const t = normalizeMattoText(text);
  return ["alusta", "reset", "uudestaan", "uudelleen"].includes(t);
}

/**
 * Resolves the active Mättö day for today: prefers an open real contest (`today`),
 * falling back to an open `/testimatto` contest (`test:${today}`) if one is running.
 */
async function resolveOpenMattoDay(db: D1Database, baseDay: string): Promise<{ day: string; row: MattoDay | null }> {
  const realRow = await getMattoDay(db, baseDay);
  if (realRow && !realRow.closed_at) return { day: baseDay, row: realRow };
  const testDay = testMattoDayKey(baseDay);
  const testRow = await getMattoDay(db, testDay);
  if (testRow && !testRow.closed_at) return { day: testDay, row: testRow };
  return { day: baseDay, row: realRow };
}

/**
 * Private-chat text for draft/vote when inline buttons aren't available (e.g. some Telegram clients).
 * Returns true if the message was handled as a Mättö action.
 */
export async function handleMattoText(ctx: Ctx, msg: Message, user: User, text: string, settings: Settings): Promise<boolean> {
  const { day, row } = await resolveOpenMattoDay(ctx.db, today(ctx));
  if (!row || row.closed_at) return false;

  if (!row.vote_opened_at) {
    const choice = parseDraftTextChoice(text);
    if (!choice) return false;
    const team = await getTeam(ctx.db, day, user.id);
    if (!team) {
      await reply(ctx, msg, "Sinulla ei ole draftia tähän mättöön. Odota botin viestiä tai lähetä /matto.");
      return true;
    }
    const result = await applyDraftChoice(ctx, settings, user.id, day, choice, null);
    await reply(ctx, msg, result.note);
    return true;
  }

  if (parseVoteResetText(text)) {
    await ctx.db
      .prepare("INSERT INTO matto_ballots (day, voter_id, ballot_message_id, cursor, updated_at) VALUES (?, ?, NULL, 0, NULL) ON CONFLICT DO NOTHING")
      .bind(day, user.id)
      .run();
    const result = await applyVoteReset(ctx, settings, user.id, day);
    await reply(ctx, msg, result.note);
    return true;
  }

  const ballot = await getBallot(ctx.db, day, user.id);
  const matchups = await matchupsFor(ctx.db, day);
  const mine = matchupsForVoter(matchups, user.id);
  if (!ballot || matchups.length === 0) return false;
  if (isBallotComplete(ballot.cursor, mine.length)) {
    const t = normalizeMattoText(text);
    if (TEAM_LABELS.some((l) => l.toLowerCase() === t) || ["a", "b", "1", "2"].includes(t)) {
      await reply(ctx, msg, "Äänesi on jo tallessa. Vastaa <code>alusta</code>, jos haluat vaihtaa.");
      return true;
    }
    return false;
  }

  const current = mine[ballot.cursor]!;
  const teams = await teamsFor(ctx.db, day);
  const labels = await labelMap(teams.filter((t) => t.completed_at));
  const labelA = labels.get(current.team_a)?.toLowerCase() ?? "";
  const labelB = labels.get(current.team_b)?.toLowerCase() ?? "";
  const t = normalizeMattoText(text);

  let choice: number | null = null;
  if (t === labelA || t === "a" || t === "1") choice = current.team_a;
  else if (t === labelB || t === "b" || t === "2") choice = current.team_b;
  else {
    for (const [, label] of labels) {
      if (label.toLowerCase() === t) {
        await reply(
          ctx,
          msg,
          `Tässä ottelussa ovat <b>${escapeHtml(labels.get(current.team_a) ?? "?")}</b> ja <b>${escapeHtml(labels.get(current.team_b) ?? "?")}</b>.`,
        );
        return true;
      }
    }
    return false;
  }

  const result = await applyVoteChoice(ctx, settings, user.id, day, choice, null);
  await reply(ctx, msg, result.note);
  return true;
}

/** Wipe votes/ballots/matchups and reopen the day for a fresh vote (teams kept). */
async function clearMattoVotePhase(db: D1Database, day: string): Promise<void> {
  await revertMattoStatChanges(db, day);
  await db.batch([
    db
      .prepare(
        `DELETE FROM matto_votes WHERE matchup_id IN (SELECT id FROM matto_matchups WHERE day = ?)`,
      )
      .bind(day),
    db.prepare("DELETE FROM matto_ballots WHERE day = ?").bind(day),
    db.prepare("DELETE FROM matto_matchups WHERE day = ?").bind(day),
    db.prepare("UPDATE matto_teams SET label = NULL WHERE day = ?").bind(day),
    db
      .prepare(
        `UPDATE matto_days SET vote_opened_at = NULL, closed_at = NULL WHERE day = ?`,
      )
      .bind(day),
    db.prepare("DELETE FROM placements WHERE day = ? AND category = 'matto'").bind(day),
  ]);
}

/** Delete today's entire contest so /matto can start from scratch. */
async function wipeMattoDay(db: D1Database, day: string, opts?: { keepRemovals?: boolean }): Promise<void> {
  await revertMattoStatChanges(db, day);
  const stmts = [
    db
      .prepare(
        `DELETE FROM matto_votes WHERE matchup_id IN (SELECT id FROM matto_matchups WHERE day = ?)`,
      )
      .bind(day),
    db.prepare("DELETE FROM matto_ballots WHERE day = ?").bind(day),
    db.prepare("DELETE FROM matto_matchups WHERE day = ?").bind(day),
    db.prepare("DELETE FROM matto_offers WHERE day = ?").bind(day),
    db.prepare("DELETE FROM matto_teams WHERE day = ?").bind(day),
    db.prepare("DELETE FROM matto_days WHERE day = ?").bind(day),
    db.prepare("DELETE FROM placements WHERE day = ? AND category = 'matto'").bind(day),
  ];
  if (!opts?.keepRemovals) {
    stmts.push(
      db.prepare(`DELETE FROM matto_removal_votes WHERE poll_id IN (SELECT id FROM matto_removal_polls WHERE day = ?)`).bind(day),
      db.prepare(`DELETE FROM matto_removal_polls WHERE day = ?`).bind(day),
      db.prepare(`DELETE FROM matto_removed_characters WHERE day = ?`).bind(displayDay(day)),
    );
  }
  await db.batch(stmts);
}

// ---------- commands ----------

/**
 * /mattonollaa in the group resets today's contest.
 * Default: if voting has started (or finished), keep drafts and reopen the vote; otherwise wipe the day.
 * `/mattonollaa kaikki` always wipes draft + vote so /matto can start fresh.
 */
export async function mattoResetCommand(ctx: Ctx, msg: Message, settings: Settings): Promise<void> {
  if (msg.chat.type === "private") {
    await reply(ctx, msg, "Nollaa päivän mättö ryhmässä: <code>/mattonollaa</code> (tai <code>/mattonollaa kaikki</code>).");
    return;
  }
  if (msg.chat.id !== settings.groupChatId) return;

  const baseDay = today(ctx);
  const { day, row } = await resolveOpenMattoDay(ctx.db, baseDay);
  const shownDay = displayDay(day);
  if (!row) {
    await reply(ctx, msg, `⚔️ Ei nollattavaa: Daily Mättöä ei ole käynnissä ${shownDay}.`);
    return;
  }

  const raw = (msg.text ?? msg.caption ?? "").trim();
  const fullWipe = /\bkaikki\b/i.test(raw) || isTestMattoDay(day);

  if (fullWipe || !row.vote_opened_at) {
    await wipeMattoDay(ctx.db, day);
    const restartCmd = isTestMattoDay(day) ? "/testimatto" : "/matto";
    await reply(
      ctx,
      msg,
      `⚔️ Daily Mättö (${shownDay}) nollattu kokonaan (draft + äänestys). Käynnistä uudelleen: <code>${restartCmd}</code>.`,
    );
    return;
  }

  const finished = (await teamsFor(ctx.db, day)).filter((t) => t.completed_at);
  await clearMattoVotePhase(ctx.db, day);
  if (finished.length < 3) {
    await reply(
      ctx,
      msg,
      `⚔️ Äänestys nollattu (${shownDay}), mutta valmiita joukkueita on vain ${finished.length}. Tarvitaan 3+ — nollaa koko peli (<code>/mattonollaa kaikki</code>) tai odota draftia.`,
    );
    return;
  }

  await openMattoVote(ctx, settings, day);
  await reply(
    ctx,
    msg,
    `⚔️ Äänestys nollattu ja avattu uudelleen (${shownDay}). Draftit säilyivät; teema näkyy äänestyslipussa. Pyydä uusi lippu: <code>/matto</code> tai <code>/mattoaanesta</code>.`,
  );
}

async function resendPrivateMattoCardOrBallot(ctx: Ctx, msg: Message, user: User, settings: Settings, day: string): Promise<void> {
  if (settings.groupChatId === null || !(await isGroupMember(ctx, settings.groupChatId, user.id))) {
    await reply(ctx, msg, "Vain ryhmän jäsenet voivat pelata Daily Mättöä.");
    return;
  }
  const row = await getMattoDay(ctx.db, day);
  if (!row || row.closed_at) {
    const startCmd = isTestMattoDay(day) ? "/testimatto" : "/matto";
    await reply(ctx, msg, `Daily Mättö ei ole käynnissä. Käynnistä se ryhmässä komennolla ${startCmd}.`);
    return;
  }
  if (!row.vote_opened_at) {
    // Always send a new card: editing the old one can leave a buttonless message stuck.
    await ctx.db
      .prepare("UPDATE matto_teams SET draft_message_id = NULL WHERE day = ? AND player_id = ?")
      .bind(day, user.id)
      .run();
    const ok = await sendDraftCard(ctx, day, user.id);
    await reply(
      ctx,
      msg,
      ok
        ? "Lähetin draft-viestin. Jos et näe nappeja, vastaa <code>pidä</code> tai <code>ohita</code>."
        : "En saanut lähetettyä draftia. Paina Start ja yritä uudelleen.",
    );
    return;
  }
  await ctx.db
    .prepare("INSERT INTO matto_ballots (day, voter_id, ballot_message_id, cursor, updated_at) VALUES (?, ?, NULL, 0, NULL) ON CONFLICT DO NOTHING")
    .bind(day, user.id)
    .run();
  // Fresh ballot message
  await ctx.db
    .prepare("UPDATE matto_ballots SET ballot_message_id = NULL WHERE day = ? AND voter_id = ?")
    .bind(day, user.id)
    .run();
  const ok = await sendMattoBallot(ctx, settings, day, user.id);
  if (ok) await refreshGroupStatus(ctx, settings, day);
  await reply(ctx, msg, ok ? "Lähetin äänestyslipun." : "En saanut lähetettyä äänestyslippua. Paina Start ja yritä uudelleen.");
}

/** /matto in the group starts (or reports) today's contest. Privately resends draft/ballot. */
export async function mattoCommand(ctx: Ctx, msg: Message, user: User, settings: Settings): Promise<void> {
  const baseDay = today(ctx);

  if (msg.chat.type === "private") {
    const { day } = await resolveOpenMattoDay(ctx.db, baseDay);
    await resendPrivateMattoCardOrBallot(ctx, msg, user, settings, day);
    return;
  }

  if (msg.chat.id !== settings.groupChatId) return;
  const row = await getMattoDay(ctx.db, baseDay);
  if (row && !row.closed_at) {
    await challengeMattoCommand(ctx, msg);
    return;
  }
  if (row?.closed_at) {
    await reply(ctx, msg, "Tämän päivän Daily Mättö on jo pelattu. Seuraava arvotaan ensi viikolla, tai odota uutta päivää.");
    return;
  }

  const err = await startMatto(ctx, settings, baseDay, user.id);
  if (err) await reply(ctx, msg, err);
}

/**
 * /testimatto in the group starts an ephemeral test Mättö contest that does not save placements
 * or character D&D stat changes to the database, and wipes its own temporary state when finished.
 * Privately resends the test contest's draft card or ballot.
 */
export async function testMattoCommand(ctx: Ctx, msg: Message, user: User, settings: Settings): Promise<void> {
  const testDay = testMattoDayKey(today(ctx));

  if (msg.chat.type === "private") {
    await resendPrivateMattoCardOrBallot(ctx, msg, user, settings, testDay);
    return;
  }

  if (msg.chat.id !== settings.groupChatId) return;
  await wipeMattoDay(ctx.db, testDay);
  const err = await startMatto(ctx, settings, testDay, user.id);
  if (err) await reply(ctx, msg, err);
}

/** /mattoaanesta privately requests a fresh ballot. */
export async function mattoBallotCommand(ctx: Ctx, msg: Message, user: User, settings: Settings): Promise<void> {
  if (msg.chat.type !== "private") {
    const bot = settings.botUsername ? `@${escapeHtml(settings.botUsername)}` : "minut";
    await reply(ctx, msg, `Äänestys käydään yksityisesti: avaa ${bot} ja lähetä /mattoaanesta.`);
    return;
  }
  const { day, row } = await resolveOpenMattoDay(ctx.db, today(ctx));
  if (!row?.vote_opened_at || row.closed_at) {
    await reply(ctx, msg, "Mättö-äänestys ei ole nyt käynnissä.");
    return;
  }
  await ctx.db
    .prepare("INSERT INTO matto_ballots (day, voter_id, ballot_message_id, cursor, updated_at) VALUES (?, ?, NULL, 0, NULL) ON CONFLICT DO NOTHING")
    .bind(day, user.id)
    .run();
  await ctx.db.prepare("UPDATE matto_ballots SET ballot_message_id = NULL WHERE day = ? AND voter_id = ?").bind(day, user.id).run();
  const ok = await sendMattoBallot(ctx, settings, day, user.id);
  if (ok) await refreshGroupStatus(ctx, settings, day);
  await reply(ctx, msg, ok ? "Lähetin äänestyslipun." : "En saanut lähetettyä äänestyslippua.");
}

/** /mattotilanne shows draft/vote progress or final results. */
export async function challengeMattoCommand(ctx: Ctx, msg: Message): Promise<void> {
  const baseDay = today(ctx);
  const { day, row } = await resolveOpenMattoDay(ctx.db, baseDay);
  if (!row) {
    const season = mattoSeasonTheme(baseDay);
    const seasonNote = season.label ? ` (${season.label} käynnistyy!)` : "";
    const monday = weekMonday(baseDay);
    const saved = await ctx.db
      .prepare("SELECT value FROM settings WHERE key = ?")
      .bind(`matto_week:${monday}`)
      .first<{ value: string }>();
    if (saved?.value && saved.value < baseDay) {
      await reply(ctx, msg, `${season.emoji} Tämän viikon Daily Mättö pelattiin ${saved.value}. Seuraava arvotaan ensi viikolla, tai käynnistä /matto uutena päivänä.`);
      return;
    }
    await reply(
      ctx,
      msg,
      `${season.emoji} Daily Mättö ei ole käynnissä. Käynnistä ryhmässä /matto${seasonNote}, tai odota viikon satunnaista päivää (klo ${DRAFT_TIME}).`,
    );
    return;
  }

  if (row.closed_at) {
    const [teams, matchups, votes, players] = await Promise.all([
      teamsFor(ctx.db, day),
      matchupsFor(ctx.db, day),
      votesForDay(ctx.db, day),
      allPlayers(ctx.db),
    ]);
    const finished = teams.filter((t) => t.completed_at && t.label);
    const teamIds = finished.map((t) => t.player_id);
    const scores = mattoScores(
      teamIds,
      matchups.map((m) => ({ id: m.id, teamA: m.team_a, teamB: m.team_b })),
      votes.map((v) => ({ matchupId: v.matchup_id, choice: v.choice })),
    );
    const counted = new Map([...scores].filter(([, s]) => s.max > 0));
    if (counted.size === 0) {
      await reply(ctx, msg, "⚔️ Päivän mättö päättyi ilman ääniä.");
      return;
    }
    const standings = rank([...counted].map(([playerId, s]) => ({ playerId, value: mattoPercent(s) })));
    await reply(
      ctx,
      msg,
      renderResults({
        day,
        theme: row.theme_text,
        winStat: row.win_stat,
        loseStat: row.lose_stat,
        standings,
        scores: counted,
        names: displayNames(players),
        labels: await labelMap(finished),
        roster: await rosterMap(ctx.db, day, teamIds),
      }),
    );
    return;
  }

  const [players, teams, ballots, matchups] = await Promise.all([
    allPlayers(ctx.db),
    teamsFor(ctx.db, day),
    ballotsFor(ctx.db, day),
    matchupsFor(ctx.db, day),
  ]);
  await reply(
    ctx,
    msg,
    renderVoteStatus({
      day,
      theme: row.vote_opened_at ? row.theme_text : null,
      winStat: row.vote_opened_at ? row.win_stat : null,
      loseStat: row.vote_opened_at ? row.lose_stat : null,
      voters: ballots.map((b) => ({ id: b.voter_id, done: isVoterBallotDone(b.cursor, matchups, b.voter_id) })),
      unreachable: [],
      names: displayNames(players),
      closeTime: ctx.closeTime,
      botUsername: null,
      closed: false,
      phase: row.vote_opened_at ? "vote" : "draft",
      drafted: players.map((p) => ({ id: p.id, done: Boolean(teams.find((t) => t.player_id === p.id)?.completed_at) })),
    }),
  );
}

/** /statsit [nimi] shows a character's D&D stats. */
export async function statsitCommand(ctx: Ctx, msg: Message, rawText: string): Promise<void> {
  const query = rawText
    .replace(/^[/!][a-zA-Z0-9_-]+(@[a-zA-Z0-9_]+)?\s*/i, "")
    .replace(/^\[+|\]+$/g, "")
    .trim();

  if (!query) {
    await reply(ctx, msg, "Käyttö: <code>/statsit [nimi]</code> (esim. <code>/statsit Väinämöinen</code>)");
    return;
  }

  const { results } = await ctx.db
    .prepare("SELECT id, name, strength, str, dex, con, int, wis, cha, retired_at FROM matto_characters ORDER BY name")
    .all<CharacterRow>();

  const norm = (s: string) =>
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{M}/gu, "");

  const qLower = query.toLowerCase();
  const qNorm = norm(query);

  const exact = results.filter((c) => c.name.toLowerCase() === qLower || norm(c.name) === qNorm);
  const matches =
    exact.length > 0
      ? exact
      : results.filter((c) => c.name.toLowerCase().includes(qLower) || norm(c.name).includes(qNorm));

  if (matches.length === 0) {
    await reply(ctx, msg, `Hahmoa "${escapeHtml(query)}" ei löytynyt.`);
    return;
  }

  if (matches.length === 1) {
    const c = matches[0]!;
    const retiredNote = c.retired_at ? " <i>(poistettu pelistä)</i>" : "";
    await reply(ctx, msg, `🎲 <b>${escapeHtml(c.name)}</b>${retiredNote}\n📊 <code>${formatStats(c)}</code>`);
    return;
  }

  const limit = 8;
  const shown = matches.slice(0, limit);
  const lines = shown.map((c) => {
    const retiredNote = c.retired_at ? " <i>(poistettu)</i>" : "";
    return `• <b>${escapeHtml(c.name)}</b>${retiredNote}: <code>${formatStats(c)}</code>`;
  });
  if (matches.length > limit) {
    lines.push("", `<i>…ja ${matches.length - limit} muuta osumaa (tarkenna hakua).</i>`);
  }
  await reply(ctx, msg, fit(lines));
}

async function activeMattoCharacters(db: D1Database): Promise<CharacterRow[]> {
  const { results } = await db
    .prepare("SELECT id, name, strength, str, dex, con, int, wis, cha, retired_at FROM matto_characters WHERE retired_at IS NULL")
    .all<CharacterRow>();
  return results;
}

async function statChangeMeta(db: D1Database): Promise<{ days: number; lastDay: string | null }> {
  const row = await db
    .prepare("SELECT COUNT(DISTINCT day) AS days, MAX(day) AS last_day FROM matto_stat_changes")
    .first<{ days: number | null; last_day: string | null }>();
  return { days: row?.days ?? 0, lastDay: row?.last_day ?? null };
}

export function renderMattoRanking(
  result: StrongestWeakestResult,
  meta: { days: number; lastDay: string | null },
): string {
  const lines = ["⚔️ <b>Daily Mättö · Hahmoranking</b>"];

  if (result.changedCount === 0) {
    lines.push(
      "<i>Lähtötaso 60 (6×10) · Yhdenkään aktiivisen hahmon statsit eivät ole vielä muuttuneet.</i>",
    );
    return fit(lines);
  }

  const metaBit =
    meta.days > 0
      ? ` (${meta.days} ${meta.days === 1 ? "mättö" : "mättöä"}${meta.lastDay ? `, viimeisin ${meta.lastDay}` : ""})`
      : "";
  lines.push(`<i>Lähtötaso 60 (6×10) · ${result.changedCount} hahmoa muuttunut${metaBit}</i>`);

  lines.push("", "💪 <b>Top 5 vahvimmat</b>");
  if (result.strongest.length === 0) {
    lines.push("<i>Ei vielä lähtötason (60) yläpuolelle nousseita hahmoja.</i>");
  } else {
    result.strongest.forEach((e, i) => {
      lines.push(
        `${placeMark(i + 1)} <b>${escapeHtml(e.character.name)}</b> · <b>${e.total}</b> (${formatDelta(e.delta)})`,
      );
      lines.push(`<code>${formatStats(e.character)}</code>`);
    });
    if (result.strongestTiesAtCutoff > 0) {
      lines.push(`<i>(+${result.strongestTiesAtCutoff} muuta tasoissa)</i>`);
    }
  }

  lines.push("", "🩹 <b>Top 5 heikoimmat</b>");
  if (result.weakest.length === 0) {
    lines.push("<i>Ei vielä lähtötason (60) alapuolelle pudonneita hahmoja.</i>");
  } else {
    result.weakest.forEach((e, i) => {
      lines.push(
        `${shamePlaceMark(i + 1)} <b>${escapeHtml(e.character.name)}</b> · <b>${e.total}</b> (${formatDelta(e.delta)})`,
      );
      lines.push(`<code>${formatStats(e.character)}</code>`);
    });
    if (result.weakestTiesAtCutoff > 0) {
      lines.push(`<i>(+${result.weakestTiesAtCutoff} muuta tasoissa)</i>`);
    }
  }

  return fit(lines);
}

export function renderStatTop(stat: DndStat, mode: "top" | "bottom", result: StatTopResult): string {
  const statCode = stat.toUpperCase();
  const label = `${statCode} (${STAT_LABELS[stat]})`;
  const lines = [
    mode === "top"
      ? `📊 <b>Daily Mättö · Top 5 ${label}</b>`
      : `📉 <b>Daily Mättö · Pohja 5 ${label}</b>`,
    "",
  ];

  if (result.entries.length === 0) {
    lines.push(
      mode === "top"
        ? `<i>Ei vielä hahmoja yli lähtötason (10) statsissa ${statCode}.</i>`
        : `<i>Ei vielä hahmoja alle lähtötason (10) statsissa ${statCode}.</i>`,
    );
    return fit(lines);
  }

  result.entries.forEach((e, i) => {
    const mark = mode === "top" ? placeMark(i + 1) : shamePlaceMark(i + 1);
    lines.push(
      `${mark} <b>${escapeHtml(e.character.name)}</b> — <b>${statCode} ${e.character[stat]}</b> (yht. ${e.total}, ${formatDelta(e.delta)})`,
    );
    lines.push(`<code>${formatOtherStats(e.character, stat)}</code>`);
  });

  if (result.tiesAtCutoff > 0) {
    lines.push(`<i>(+${result.tiesAtCutoff} muuta tasoissa)</i>`);
  }

  return fit(lines);
}

export function renderStatTopOverview(chars: readonly CharacterRow[]): string {
  const lines = ["📊 <b>Daily Mättö · Statsien kärkihahmot</b>", ""];

  for (const stat of DND_STATS) {
    const statCode = stat.toUpperCase();
    const { entries, tiesAtCutoff } = rankByStat(chars, stat, "top", 1);
    if (entries.length === 0) {
      lines.push(`• <b>${statCode}</b> (${STAT_LABELS[stat]}): <i>ei vielä yli 10</i>`);
    } else {
      const top = entries[0]!;
      const tieNote = tiesAtCutoff > 0 ? ` (+${tiesAtCutoff} tasoissa)` : "";
      lines.push(
        `• <b>${statCode}</b> (${STAT_LABELS[stat]}): <b>${escapeHtml(top.character.name)}</b> (${top.character[stat]}, yht. ${top.total})${tieNote}`,
      );
    }
  }

  lines.push(
    "",
    "Top 5 tietylle statsille: <code>/topstat str</code> (<code>dex</code>, <code>con</code>, <code>int</code>, <code>wis</code>, <code>cha</code>)",
    "Heikoimmat: <code>/topstat str pohja</code>",
  );

  return fit(lines);
}

/** /mattoranking shows Top 5 strongest and Top 5 weakest active characters by overall stat sum. */
export async function mattoRankingCommand(ctx: Ctx, msg: Message): Promise<void> {
  const [chars, meta] = await Promise.all([activeMattoCharacters(ctx.db), statChangeMeta(ctx.db)]);
  const result = rankStrongestWeakest(chars, 5);
  await reply(ctx, msg, renderMattoRanking(result, meta));
}

/** /topstat [stat] [pohja] shows Top 5 (or Bottom 5) for one stat along with all other stats. */
export async function topStatCommand(ctx: Ctx, msg: Message, rawText: string): Promise<void> {
  const argStr = rawText
    .replace(/^[/!][a-zA-Z0-9_-]+(@[a-zA-Z0-9_]+)?\s*/i, "")
    .replace(/^\[+|\]+$/g, "")
    .trim();

  if (!argStr) {
    const chars = await activeMattoCharacters(ctx.db);
    await reply(ctx, msg, renderStatTopOverview(chars));
    return;
  }

  const tokens = argStr.split(/\s+/);
  let stat: DndStat | null = null;
  let mode: "top" | "bottom" = "top";
  for (const tok of tokens) {
    const parsed = parseStatArg(tok);
    if (parsed && !stat) {
      stat = parsed;
      continue;
    }
    if (isBottomModifier(tok)) {
      mode = "bottom";
    }
  }

  if (!stat) {
    await reply(
      ctx,
      msg,
      `Tuntematon statsi "${escapeHtml(argStr)}".\nKäyttö: <code>/topstat &lt;str|dex|con|int|wis|cha&gt; [pohja]</code> (myös suomeksi, esim. <code>/topstat viisaus</code>)`,
    );
    return;
  }

  const chars = await activeMattoCharacters(ctx.db);
  const result = rankByStat(chars, stat, mode, 5);
  await reply(ctx, msg, renderStatTop(stat, mode, result));
}
