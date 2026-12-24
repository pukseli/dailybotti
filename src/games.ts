import { addDays, daysBetween } from "./time";

export type GameId = "eraly" | "krillion" | "sizeitup";

export interface Game {
  id: GameId;
  name: string;
  max: number;
  /** Date of puzzle #1, for games that number their puzzles. */
  firstDay?: string;
}

// Formats and numbering come from each game's own share code:
// - Eraly #1 is 16 Oct 2026, counted from the player's local midnight.
// - Krillion #1 is 16 Jul 2026, counted from midnight New York time.
// - Size It Up's numbers come from Magnitudle's server and can't be turned into a date here, so a result belongs
//   to the day it arrives, unless the group's own results already place its number (see recordResults in bot.ts).
export const GAMES: readonly Game[] = [
  { id: "eraly", name: "Eraly", max: 700, firstDay: "2026-10-16" },
  { id: "krillion", name: "Krillion", max: 700, firstDay: "2026-07-16" },
  { id: "sizeitup", name: "Size It Up", max: 500 },
];

export function gameById(id: string): Game | undefined {
  return GAMES.find((g) => g.id === id);
}

export const KRILLION_SYMBOL_POINTS: Record<string, number> = {
  "⬛": 0,
  "🫧": 10,
  "🤡": 15,
  "🐟": 30,
  "🦑": 60,
  "🏮": 85,
  "🌟": 100,
};

export const ERALY_SYMBOL_POINTS: Record<string, number> = {
  "🟨": 100,
  "🟦": 85,
  "🟩": 60,
  "🟧": 30,
  "🟥": 10,
  "💤": 0,
};

export function matchGameArg(token: string): GameId | null {
  const clean = token.trim().toLowerCase().replace(/[-_\s]+/g, "");
  if (clean === "eraly") return "eraly";
  if (clean === "krillion" || clean === "krill") return "krillion";
  if (clean === "sizeitup" || clean === "size" || clean === "magnitudle") return "sizeitup";
  return null;
}

export interface ParsedResult {
  game: GameId;
  puzzle: number | null;
  score: number;
}

export interface ParseOutcome {
  results: ParsedResult[];
  /** Explanations for results that were recognised but don't count, e.g. an Unlimited game. */
  rejected: string[];
}

export interface RoundData {
  rounds: (number | string)[] | null;
  rawText: string | null;
}

// "Eraly #8 · I travelled to 1450 AD\n▰▰▰▰▰▰▱▱▱▱ 420/700\n🟨🟩🟦🟧🟥🟨💤\nhttps://eraly.io"
const ERALY = /Eraly\s*#\s*(\d+)[\s\S]{0,200}?(?<!\d)(\d+)\s*\/\s*700(?!\d)/;
const ERALY_BLOCK =
  /Eraly[ \t]+#\s*\d+[^\n]*\n[^\n]*?(?<!\d)\d+\s*\/\s*700(?!\d)(?:\n[ \t]*([^\sA-Za-z0-9]+))?(?:[ \t]*\n\s*https?:\/\/eraly\.io\S*)?/;

// "Krillion #100 🦐\n540\n\n🫧🐟🦑🏮🌟⬛🤡\n\nhttps://krillion.io"
// Unlimited and archive games read "Krillion ∞ #12" / "Krillion ⟲ #12", which this deliberately doesn't match.
const KRILLION = /Krillion[ \t]+#\s*(\d+)[^\n]*\n\s*(\d+)(?![\d.,])/;
const KRILLION_OTHER = /Krillion[ \t]+[^\s#][^\n#]*#\s*\d+/;
const KRILLION_BLOCK =
  /Krillion[ \t]+#\s*\d+[^\n]*\n[ \t]*\d+(?![\d.,])(?:\n[ \t]*\n[ \t]*([^\sA-Za-z0-9]+))?(?:\n[ \t]*\n?[ \t]*https?:\/\/krillion\.(?:io|me)\S*)?/;

// Old format:
// "Size It Up\nOverall Score 437\n\n🟥🟥🟥🟥⬜ 85\n...\nhttps://magnitudle.com/size-it-up"
// Desktop clipboard format (2026-11-04):
// "Magnitudle — Size It Up\n2026-11-04\n\nScore: 437/500\n\n🟥🟥🟥🟥⬜ 85\n...\n\nhttps://magnitudle.com/size-it-up"
// Next-line numbered format (2026-11-15):
// "Size It Up\n#98\n\nScore: 285/500\n\n🟥🟥⬜⬜⬜ 41\n...\n\nhttps://magnitudle.com/size-it-up"
// Current inline numbered format (2026-12):
// "Size It Up #137\n\nScore: 291/500\n\n🟥🟥🟥🟥⬜️ 75\n...\n\nhttps://magnitudle.com/size-it-up"
// Pop Culture, Geography, What If?, Unlimited, Practice and Archive are rejected.
const SIZE_IT_UP_DATE_OR_NUMBER =
  "(?:(?:[^\\S\\n]+|[^\\S\\n]*\\n[^\\S\\n]*)#[^\\S\\n]*(\\d+)|[^\\S\\n]*\\n[^\\S\\n]*\\d{4}-\\d{2}-\\d{2})?[^\\S\\n]*";
const SIZE_IT_UP_DATE_OR_NUMBER_NC =
  "(?:(?:[^\\S\\n]+|[^\\S\\n]*\\n[^\\S\\n]*)#[^\\S\\n]*\\d+|[^\\S\\n]*\\n[^\\S\\n]*\\d{4}-\\d{2}-\\d{2})?[^\\S\\n]*";
const SIZE_IT_UP = new RegExp(
  "(?:^|\\n)[^\\S\\n]*(?:Magnitudle[^\\S\\n]*[—–-][^\\S\\n]*)?Size It Up" +
    SIZE_IT_UP_DATE_OR_NUMBER +
    "\\n\\s*(?:Overall Score|Score:?)[^\\S\\n]*(\\d+(?:[.,]\\d+)?)(?:\\s*\\/\\s*500)?(?!\\d)",
);
const SIZE_IT_UP_OTHER =
  /(?:Size It Up[^\n]*\S[^\n]*\n(?:\s*#[^\S\n]*\d+[^\S\n]*\n)?\s*(?:Overall Score|Score:?)|Size It Up[^\n]*\n[^\S\n]*\d{4}-\d{2}-\d{2}[^\S\n]*·|Magnitudle[^\S\n]*[—–-][^\S\n]*Size It Up[^\n]*\S[^\n]*\n|Size It Up\s+(?:Archive|Unlimited)|(?:^|\n)[^\S\n]*(?:Pop Culture|Geography|What If\?)[^\n]*\n(?:[^\S\n]*#[^\S\n]*\d+[^\S\n]*\n)?\s*Score:?[^\S\n]*\d+\s*\/\s*500)/i;
const SIZE_IT_UP_ELEM = "(?:[🟥🔴⬜⚪◻◽▫]\\uFE0F?)";
const SIZE_IT_UP_ROW = `(?:[^\\S\\n]*${SIZE_IT_UP_ELEM}{5}[^\\S\\n]+(?:\\d+(?:[.,]\\d+)?)\\*?[^\\S\\n]*(?:\\n|$))`;
const SIZE_IT_UP_PRACTICE = new RegExp(
  `(?:^|\\n)[^\\S\\n]*(?:Magnitudle[^\\S\\n]*[—–-][^\\S\\n]*)?Size It Up${SIZE_IT_UP_DATE_OR_NUMBER_NC}\\n\\s*(?:Overall Score|Score:?)[^\\S\\n]*\\d+(?:[.,]\\d+)?(?:\\s*\\/\\s*500)?(?!\\d)(?:\\n(?:[^\\S\\n]*\\n)?${SIZE_IT_UP_ROW}+)?(?:\\n?[^\\S\\n]*Practice[^\\S\\n]*(?:\\n|$)|(?:\\n?[^\\S\\n]*\\*[^\\n]*)?\\n?[^\\S\\n]*\\n?[^\\S\\n]*https?:\\/\\/magnitudle\\.com\\/(?:de\\/)?archive\\/size-it-up\\b)`,
  "iu",
);
const SIZE_IT_UP_BLOCK = new RegExp(
  `(?:^|\\n)[^\\S\\n]*((?:(?:Magnitudle[^\\S\\n]*[—–-][^\\S\\n]*)?Size It Up${SIZE_IT_UP_DATE_OR_NUMBER_NC}\\n\\s*(?:Overall Score|Score:?)[^\\S\\n]*\\d+(?:[.,]\\d+)?(?:\\s*/\\s*500)?(?!\\d))` +
    `(?:\\n(?:[^\\S\\n]*\\n)?(${SIZE_IT_UP_ROW}+))?` +
    `(?:\\n?[^\\S\\n]*\\*[^\\n]*)?` +
    `(?:\\n?[^\\S\\n]*\\n?[^\\S\\n]*https?:\\/\\/magnitudle\\.com\\/(?:de\\/)?size-it-up\\S*)?)`,
  "u",
);

const graphemeSegmenter = new Intl.Segmenter();

export function parseResults(input: string): ParseOutcome {
  const text = input.replace(/\r\n?/g, "\n");
  const results: ParsedResult[] = [];
  const rejected: string[] = [];

  const eraly = ERALY.exec(text);
  if (eraly) {
    const puzzle = Number(eraly[1]);
    const score = Number(eraly[2]);
    if (puzzle >= 1 && score <= 700) results.push({ game: "eraly", puzzle, score });
    else rejected.push("That Eraly result doesn't look right, so I skipped it.");
  }

  const krillion = KRILLION.exec(text);
  if (krillion) {
    const puzzle = Number(krillion[1]);
    const score = Number(krillion[2]);
    if (puzzle >= 1 && score <= 700) results.push({ game: "krillion", puzzle, score });
    else rejected.push("That Krillion result doesn't look right, so I skipped it.");
  } else if (KRILLION_OTHER.test(text)) {
    rejected.push("Krillion Unlimited, archive and themed games don't count, only the daily dive.");
  }

  const sizeItUp = SIZE_IT_UP.exec(text);
  if (sizeItUp && !SIZE_IT_UP_PRACTICE.test(text)) {
    const puzzle = sizeItUp[1] ? Number(sizeItUp[1]) : null;
    const score = Math.round(Number(sizeItUp[2]!.replace(",", ".")));
    if (score <= 500 && puzzle !== 0) results.push({ game: "sizeitup", puzzle, score });
    else rejected.push("That Size It Up result doesn't look right, so I skipped it.");
  } else if (SIZE_IT_UP_OTHER.test(text) || (sizeItUp && SIZE_IT_UP_PRACTICE.test(text))) {
    rejected.push(
      "Only the regular daily Size It Up counts (not Pop Culture, Geography, What If?, Unlimited or Archive).",
    );
  }

  return { results, rejected };
}

/** Extracts the per-round breakdown and matched share block for a game. Never rejects a valid result if rounds are missing. */
export function parseRoundData(input: string, game: GameId): RoundData {
  const text = input.replace(/\r\n?/g, "\n");
  if (game === "eraly") {
    const m = ERALY_BLOCK.exec(text);
    if (!m) return { rounds: null, rawText: null };
    const symbols = m[1] ? [...graphemeSegmenter.segment(m[1].trim())].map((s) => s.segment) : null;
    return {
      rounds: symbols && symbols.length > 0 ? symbols : null,
      rawText: m[0].trim(),
    };
  }
  if (game === "krillion") {
    const m = KRILLION_BLOCK.exec(text);
    if (!m) return { rounds: null, rawText: null };
    const symbols = m[1] ? [...graphemeSegmenter.segment(m[1])].map((s) => s.segment) : null;
    return {
      rounds: symbols && symbols.length > 0 ? symbols : null,
      rawText: m[0].trim(),
    };
  }
  const m = SIZE_IT_UP_BLOCK.exec(text);
  if (!m) return { rounds: null, rawText: null };
  const roundsBlock = m[2];
  const rounds = roundsBlock
    ? [...roundsBlock.matchAll(new RegExp(`${SIZE_IT_UP_ELEM}{5}[^\\S\\n]+(\\d+(?:[.,]\\d+)?)\\*?`, "gu"))].map((r) =>
        Math.round(Number(r[1]!.replace(",", "."))),
      )
    : null;
  return {
    rounds: rounds && rounds.length > 0 ? rounds : null,
    rawText: m[1] ? m[1].trim() : null,
  };
}

/** The day a result belongs to. Size It Up's number has no fixed start date, so it uses the day it arrived. */
export function dayForResult(result: ParsedResult, today: string): string {
  const game = gameById(result.game)!;
  if (game.firstDay && result.puzzle !== null) return addDays(game.firstDay, result.puzzle - 1);
  return today;
}

/** Puzzle number of a game on a day, or null for games without numbers. */
export function puzzleNumberFor(game: Game, day: string): number | null {
  if (!game.firstDay) return null;
  const n = daysBetween(game.firstDay, day) + 1;
  return n >= 1 ? n : null;
}

/** "Eraly #8", "Size It Up" */
export function gameTitle(game: Game, day: string): string {
  const n = puzzleNumberFor(game, day);
  return n === null ? game.name : `${game.name} #${n}`;
}
