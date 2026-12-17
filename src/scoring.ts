import {
  ERALY_SYMBOL_POINTS,
  GAMES,
  KRILLION_SYMBOL_POINTS,
  gameById,
  parseRoundData,
  type GameId,
} from "./games";

export interface DayResult {
  playerId: number;
  game: GameId;
  score: number;
  maxScore: number;
}

export interface Standing {
  playerId: number;
  value: number;
  rank: number;
}

/** "league" is a weekly season, saved under its Monday. */
export type Category = GameId | "imitation" | "matto" | "league" | "overall";

/** Highest value first. Equal values share a rank and the next rank is skipped (1, 1, 3). */
export function rank(entries: { playerId: number; value: number }[]): Standing[] {
  const sorted = [...entries].sort((a, b) => b.value - a.value || a.playerId - b.playerId);
  return sorted.map((e) => ({ ...e, rank: 1 + sorted.filter((o) => o.value > e.value).length }));
}

/** Lowest value first. Equal values share a rank and the next rank is skipped (1, 1, 3). */
export function shameRank(entries: { playerId: number; value: number }[]): Standing[] {
  const sorted = [...entries].sort((a, b) => a.value - b.value || a.playerId - b.playerId);
  return sorted.map((e) => ({ ...e, rank: 1 + sorted.filter((o) => o.value < e.value).length }));
}

/**
 * Overall score: each game as a percentage of its maximum, summed (out of 300). A skipped game counts as 0.
 */
export function overallValue(results: DayResult[]): number {
  const sum = results.reduce((acc, r) => acc + (r.score / r.maxScore) * 100, 0);
  return Math.round(sum * 10) / 10;
}

/** Standings for each game and overall. Everyone who played at least one game appears in overall. */
export function dayStandings(results: DayResult[]): Map<Category, Standing[]> {
  const standings = new Map<Category, Standing[]>();
  for (const game of GAMES) {
    standings.set(
      game.id,
      rank(results.filter((r) => r.game === game.id).map((r) => ({ playerId: r.playerId, value: r.score }))),
    );
  }
  const byPlayer = new Map<number, DayResult[]>();
  for (const r of results) byPlayer.set(r.playerId, [...(byPlayer.get(r.playerId) ?? []), r]);
  standings.set(
    "overall",
    rank([...byPlayer].map(([playerId, rs]) => ({ playerId, value: overallValue(rs) }))),
  );
  return standings;
}

export const MEDALS = ["🥇", "🥈", "🥉"] as const;

export function placeMark(rank: number): string {
  return MEDALS[rank - 1] ?? `${rank}.`;
}

export interface TheoreticalRound {
  round: number;
  points: number;
  symbol?: string;
  day: string;
  puzzle: number | null;
}

export interface TheoreticalGameRow {
  game: GameId;
  total: number;
  maxScore: number;
  expectedRounds: number;
  rounds: TheoreticalRound[];
  sourceResultsCount: number;
}

export const EXPECTED_ROUNDS: Record<GameId, number> = {
  eraly: 7,
  krillion: 7,
  sizeitup: 5,
};

type RoundResultInput = {
  game: GameId;
  day: string;
  puzzle: number | null;
  rounds_json?: string | null;
  raw_text?: string | null;
};

function extractRounds(game: GameId, r: RoundResultInput): (number | string)[] | null {
  if (r.rounds_json) {
    try {
      const parsed = JSON.parse(r.rounds_json);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      // fall through to raw_text
    }
  }
  if (r.raw_text) {
    return parseRoundData(r.raw_text, game).rounds;
  }
  return null;
}

/**
 * Computes a player's theoretical best row for a game by picking their all-time
 * highest score in each round slot across all provided results.
 */
export function computeTheoreticalGameRow(
  game: GameId,
  results: ReadonlyArray<RoundResultInput>,
): TheoreticalGameRow | null {
  const expectedRounds = EXPECTED_ROUNDS[game];
  const bestSlots = new Map<number, TheoreticalRound>();
  let sourceResultsCount = 0;

  for (const r of results) {
    if (r.game !== game) continue;
    const rawRounds = extractRounds(game, r);
    if (!rawRounds || rawRounds.length === 0) continue;

    let usedThisResult = false;
    const limit = Math.min(rawRounds.length, expectedRounds);
    for (let i = 0; i < limit; i++) {
      const val = rawRounds[i];
      let points: number | undefined;
      let symbol: string | undefined;

      if (game === "sizeitup") {
        const num = typeof val === "number" ? val : Number(String(val).replace(",", "."));
        if (!Number.isFinite(num) || num < 0 || num > 100) continue;
        points = num;
      } else {
        const rawSym = String(val).trim();
        const normalizedSym = rawSym.replace(/\uFE0F/g, "");
        const table = game === "eraly" ? ERALY_SYMBOL_POINTS : KRILLION_SYMBOL_POINTS;
        const pts = table[rawSym] ?? table[normalizedSym];
        if (pts === undefined) continue;
        points = pts;
        symbol = rawSym in table ? rawSym : normalizedSym;
      }

      usedThisResult = true;
      const existing = bestSlots.get(i);
      if (!existing || points > existing.points || (points === existing.points && r.day > existing.day)) {
        bestSlots.set(i, {
          round: i + 1,
          points,
          ...(symbol !== undefined ? { symbol } : {}),
          day: r.day,
          puzzle: r.puzzle,
        });
      }
    }

    if (usedThisResult) sourceResultsCount++;
  }

  if (bestSlots.size === 0) return null;

  const rounds = [...bestSlots.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, round]) => round);
  const total = rounds.reduce((sum, r) => sum + r.points, 0);

  return {
    game,
    total,
    maxScore: gameById(game)!.max,
    expectedRounds,
    rounds,
    sourceResultsCount,
  };
}
