// Message texts. Everything is sent with parse_mode HTML, so user-provided text goes through escapeHtml.

import type { BestOverallRow, PlayerRow, ResultRow, StatsRow, VoteState, WorstOverallRow } from "./db";
import { ERALY_SYMBOL_POINTS, GAMES, KRILLION_SYMBOL_POINTS, gameById, gameTitle, parseRoundData, type Game, type GameId } from "./games";
import type { BlowoutReport, RegressioReport } from "./regressio";
import {
  MEDALS,
  computeTheoreticalGameRow,
  overallValue,
  placeMark,
  rank,
  shameRank,
  type Category,
  type Standing,
} from "./scoring";
import type { InlineKeyboardMarkup } from "./telegram";
import { dayLabel, localParts } from "./time";

const MAX_LENGTH = 4000; // Telegram allows 4096 characters per message

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Keeps a message under Telegram's limit by dropping whole lines, so no HTML tag is cut in half. */
export function fit(lines: string[]): string {
  const out: string[] = [];
  let length = 0;
  for (const line of lines) {
    if (length + line.length + 1 > MAX_LENGTH - 2) {
      out.push("…");
      break;
    }
    out.push(line);
    length += line.length + 1;
  }
  return out.join("\n");
}

/**
 * The name chosen with /name, otherwise the Telegram first name. A last-name initial or username is added only
 * where two players would show the same name.
 */
export function displayNames(players: PlayerRow[]): Map<number, string> {
  const base = (p: PlayerRow) => p.display_name?.trim() || p.first_name.trim() || p.username || `Player ${p.id}`;
  const names = new Map<number, string>();
  const groups = new Map<string, PlayerRow[]>();
  for (const p of players) {
    const key = base(p).toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  for (const group of groups.values()) {
    if (group.length === 1) {
      names.set(group[0]!.id, base(group[0]!));
      continue;
    }
    const initials = group.map((p) => (p.last_name?.trim() ? `${base(p)} ${p.last_name.trim()[0]}.` : base(p)));
    group.forEach((p, i) => {
      const unique = initials.filter((n) => n === initials[i]).length === 1;
      names.set(p.id, unique ? initials[i]! : `${base(p)} (${p.username ? `@${p.username}` : `#${p.id % 1000}`})`);
    });
  }
  return names;
}

function nameOf(names: Map<number, string>, id: number): string {
  return escapeHtml(names.get(id) ?? `Player ${id}`);
}

export function closeLabel(closeTime: string): string {
  return closeTime === "00:00" ? "midnight" : closeTime;
}

export function renderBoard(opts: {
  day: string;
  results: ResultRow[];
  names: Map<number, string>;
  closed: boolean;
  closeTime: string;
  botUsername: string | null;
  doubleGames?: GameId[];
}): string {
  const { day, results, names } = opts;
  const doubleSet = new Set(opts.doubleGames ?? []);
  const titles = GAMES.map((g) => (doubleSet.has(g.id) ? `${gameTitle(g, day)} (⚡2×)` : gameTitle(g, day)));
  const lines = [
    opts.closed ? `🔒 <b>${dayLabel(day)}</b> · closed` : `📋 <b>${dayLabel(day)}</b> · today's board`,
    titles.join(" · "),
  ];
  if (doubleSet.size > 0) {
    const doubleNames = GAMES.filter((g) => doubleSet.has(g.id)).map((g) => g.name);
    const formattedNames =
      doubleNames.length <= 1
        ? (doubleNames[0] ?? "")
        : doubleNames.length === 2
          ? `${doubleNames[0]} ja ${doubleNames[1]}`
          : `${doubleNames.slice(0, -1).join(", ")} ja ${doubleNames[doubleNames.length - 1]}`;
    lines.push(`⚡ <i>Viikkoliigan tuplapisteet tänään: ${escapeHtml(formattedNames)}</i>`);
  }
  lines.push("");
  const players = [...new Set(results.map((r) => r.player_id))]
    .map((id) => ({
      id,
      done: GAMES.map((g) => results.some((r) => r.player_id === id && r.game === g.id)),
    }))
    .sort((a, b) => b.done.filter(Boolean).length - a.done.filter(Boolean).length || nameOf(names, a.id).localeCompare(nameOf(names, b.id)));
  if (players.length === 0) lines.push("<i>Nobody has played yet.</i>");
  for (const p of players) lines.push(`${p.done.map((d) => (d ? "✅" : "⬜")).join("")} ${nameOf(names, p.id)}`);
  lines.push("");
  if (opts.closed) {
    lines.push("Final results are posted below.");
  } else {
    const bot = opts.botUsername ? `@${escapeHtml(opts.botUsername)}` : "me";
    lines.push(`Paste your results here or send them privately to ${bot}. Podiums at ${closeLabel(opts.closeTime)}.`);
  }
  return fit(lines);
}

export interface NewWorstScoreAlert {
  playerId: number;
  playerName: string;
  records: {
    game: GameId;
    gameName: string;
    score: number;
    maxScore: number;
    prevMinScore: number;
  }[];
}

export type WorstAlertTemplate = (
  name: string,
  gameStr: string,
  isPlural: boolean,
  details: string,
  hasKrillion: boolean,
) => string[];

export const WORST_ALERT_TEMPLATES: WorstAlertTemplate[] = [
  // Tyyli A: Sarkastisen juhlallinen onnittelu
  (name, gameStr, isPlural) => [
    "🪠 <b>UUSI POHJANOTEERAUS!</b>",
    `Onnittelut ${escapeHtml(name)} uudesta pohjanoteerauksesta! Tuloksesi ${gameStr} ${isPlural ? "olivat elämäsi huonoimmat" : "oli elämäsi huonoin"}.`,
  ],
  // Tyyli B: Urheiluselostus & aiempi pohja
  (name, gameStr, _isPlural, details) => [
    "📉 <b>POHJANOTEERAUS-HÄLYTYS:</b>",
    `Uusi ennätys pohjamudissa! ${escapeHtml(name)} alitti aiemman rimansa ${gameStr} (${details}).`,
  ],
  // Tyyli C: Häpeäpaalu & Paskapysti
  (name, gameStr) => [
    "💩 <b>HENKILÖKOHTAINEN POHJAKOSKETUS:</b>",
    `Lämpimät onnittelut ${escapeHtml(name)}! Päivän suoritus ${gameStr} kirjataan virallisesti pelaajahistoriasi synkimmäksi hetkeksi.`,
  ],
  // Tyyli D: Kaveriporukan kuittailu / Sukellus-teema huomioiden Krillion
  (name, gameStr, _isPlural, _details, hasKrillion) => [
    hasKrillion ? "🤿 <b>SUKELLUS TYSSÄSI PINNAN ALLE:</b>" : "🤿 <b>RIMANALITUS:</b>",
    hasKrillion
      ? `Krillionissa piti sukeltaa syvälle valtamereen, mutta ${escapeHtml(name)} jäi räpylät pystyssä pintavesiin kellumaan! Tulos ${gameStr} on virallisesti uusi henkilökohtainen pohjanoteeraus.`
      : `${escapeHtml(name)} teki sen taas – mutta väärään suuntaan! Tulos ${gameStr} on virallisesti uusi henkilökohtainen pohjakosketus.`,
  ],
];

export function formatWorstAlert(alert: NewWorstScoreAlert, templateIndex?: number): string[] {
  const { playerName, records } = alert;
  if (records.length === 0) return [];
  const isPlural = records.length > 1;
  const hasKrillion = records.some((r) => r.game === "krillion");

  let gameStr: string;
  let details: string;

  if (!isPlural) {
    const r = records[0]!;
    gameStr = `pelissä ${escapeHtml(r.gameName)} (${r.score}/${r.maxScore})`;
    details = `aiempi pohja: ${r.prevMinScore}/${r.maxScore}`;
  } else {
    const parts = records.map((r) => `${escapeHtml(r.gameName)} (${r.score}/${r.maxScore})`);
    gameStr = `peleissä ${parts.slice(0, -1).join(", ")} ja ${parts[parts.length - 1]}`;
    details = `aiemmat pohjat: ` + records.map((r) => `${escapeHtml(r.gameName)} ${r.prevMinScore}/${r.maxScore}`).join(", ");
  }

  const idx =
    templateIndex !== undefined && templateIndex >= 0 && templateIndex < WORST_ALERT_TEMPLATES.length
      ? templateIndex
      : Math.floor(Math.random() * WORST_ALERT_TEMPLATES.length);

  const tpl = WORST_ALERT_TEMPLATES[idx]!;
  return tpl(playerName, gameStr, isPlural, details, hasKrillion);
}

export function renderSummary(opts: {
  day: string;
  standings: Map<Category, Standing[]>;
  results: ResultRow[];
  names: Map<number, string>;
  blowoutReport?: BlowoutReport | null;
  interim?: boolean;
  newWorstAlerts?: NewWorstScoreAlert[];
  alertTemplateIndex?: number;
}): string {
  const { day, standings, results, names, blowoutReport, interim, newWorstAlerts, alertTemplateIndex } = opts;
  const lines = [interim ? `⏱️ <b>Väliaikatilanne · ${dayLabel(day)}</b>` : `🏁 <b>Results · ${dayLabel(day)}</b>`];
  for (const game of GAMES) {
    lines.push("", `<b>${escapeHtml(gameTitle(game, day))}</b>`);
    const rows = standings.get(game.id) ?? [];
    if (rows.length === 0) lines.push("<i>Nobody played.</i>");
    for (const s of rows) lines.push(`${placeMark(s.rank)} ${nameOf(names, s.playerId)} · ${s.value}`);
  }
  const events = GAMES.length;
  lines.push("", `🏆 <b>Overall</b> (out of ${events * 100})`);
  for (const s of standings.get("overall") ?? []) {
    const played = new Set(results.filter((r) => r.player_id === s.playerId).map((r) => r.game)).size;
    const note = played < events ? ` · ${played}/${events} games` : "";
    lines.push(`${placeMark(s.rank)} ${nameOf(names, s.playerId)} · ${s.value.toFixed(1)}${note}`);
  }
  if (blowoutReport) {
    lines.push(
      "",
      "🚨 <b>TILASTOVALVONTA: Epäilyttävä ylivoima havaittu!</b>",
      `Voittaja ${escapeHtml(blowoutReport.winnerName)} oli ${blowoutReport.marginPercent.toFixed(1)}% parempi kuin toiseksi tullut.`,
      `Karsimalla päivän kovin suonenveto regressoitu tulos on ${blowoutReport.regressedScore.toFixed(1)} pistettä.`,
      `<i>"${escapeHtml(blowoutReport.explanation)}"</i>`,
    );
  }
  if (newWorstAlerts && newWorstAlerts.length > 0) {
    for (const alert of newWorstAlerts) {
      lines.push("", ...formatWorstAlert(alert, alertTemplateIndex));
    }
  }
  if (interim) {
    lines.push(
      "",
      '<i>Päivän kisa on vielä auki. Vastaa tähän viestiin "finalize" käynnistääksesi äänestyksen päivän lopullisesta sulkemisesta.</i>',
    );
  } else {
    lines.push("", "/leaderboard for all-time standings");
  }
  return fit(lines);
}

export function renderVoteMessage(state: VoteState, threshold = 4): string {
  const yesNames = Object.values(state.yes);
  const noNames = Object.values(state.no);
  const header = state.completed
    ? state.mode === "finalize"
      ? `✅ <b>Äänestys hyväksytty (${yesNames.length}/${threshold}) – suljetaan päivän kisa ja julkaistaan lopulliset tulokset!</b>`
      : `✅ <b>Äänestys hyväksytty (${yesNames.length}/${threshold}) – julkaistaan väliaikatilanne!</b>`
    : state.mode === "finalize"
      ? `🗳️ <b>Äänestys: Suljetaanko päivän kisa ja julkaistaan lopulliset tulokset? (${dayLabel(state.day)})</b>\nVaaditaan ${threshold} Joo-ääntä.`
      : `🗳️ <b>Äänestys: Julkaistaanko päivän väliaikatilanne? (${dayLabel(state.day)})</b>\nVaaditaan ${threshold} Joo-ääntä.`;

  return [
    header,
    "",
    `👍 <b>Joo (${yesNames.length}/${threshold}):</b> ${yesNames.length ? yesNames.map(escapeHtml).join(", ") : "–"}`,
    `👎 <b>Ei (${noNames.length}):</b> ${noNames.length ? noNames.map(escapeHtml).join(", ") : "–"}`,
  ].join("\n");
}

export function renderVoteKeyboard(state: VoteState, threshold = 4): InlineKeyboardMarkup {
  const yesCount = Object.keys(state.yes).length;
  const noCount = Object.keys(state.no).length;
  return {
    inline_keyboard: [
      [
        { text: `👍 Joo (${yesCount}/${threshold})`, callback_data: `vote:${state.mode}:yes` },
        { text: `👎 Ei (${noCount})`, callback_data: `vote:${state.mode}:no` },
      ],
    ],
  };
}

export function renderRegressio(report: RegressioReport): string {
  const { playerName, stats, explanation, subtitle, outlierLabel, conclusion } = report;
  if (stats.totalPlayed === 0) {
    return `📊 <b>REGRESSIOANALYYSI: ${escapeHtml(playerName)}</b>\n\nEi tallennettuja pelejä. Pelaa ensin päivän pelejä, jotta tilastoja voidaan karsia.`;
  }

  const sub = subtitle ?? "[Hajontakomissio] Kun tilastoista karsitaan epärealistiset poikkeamat";
  const puzzleList = stats.outlierPuzzles.length > 0 ? ` (${stats.outlierPuzzles.slice(0, 3).join(", ")}${stats.outlierPuzzles.length > 3 ? "..." : ""})` : "";
  const outlierQuip = outlierLabel
    ? `${stats.outlierCount} kpl${puzzleList} – ${escapeHtml(outlierLabel)}`
    : `${stats.outlierCount} kpl${puzzleList}`;
  const conclusionQuip = conclusion ? escapeHtml(conclusion) : "Taantuu sarjan harmaaseen perusmassaan.";

  const lines = [
    `📊 <b>REGRESSIOANALYYSI: ${escapeHtml(playerName)}</b>`,
    `<i>${escapeHtml(sub)}</i>`,
    "",
    "📉 <b>Tilastokorjaus:</b>",
    `• Alkuperäinen keskiarvo: ${stats.rawAverage.toFixed(1)} / 5.0 (${stats.totalPlayed} ${stats.totalPlayed === 1 ? "tulos" : "peliä"})`,
    `• Karsitut suonenvedot: ${outlierQuip}`,
    `• <b>Regressoitu taso:</b> ${stats.regressedAverage.toFixed(1)} / 5.0 (📉 -${stats.dropPercent.toFixed(1)}%)`,
    `• <b>Johtopäätös:</b> ${conclusionQuip}`,
    "",
    "🧠 <b>Asiantuntijalausunto:</b>",
    `<i>"${escapeHtml(explanation)}"</i>`,
  ];
  return fit(lines);
}

function medalCounts(s: Pick<StatsRow, "gold" | "silver" | "bronze">): string {
  return `${MEDALS[0]}${s.gold} ${MEDALS[1]}${s.silver} ${MEDALS[2]}${s.bronze}`;
}

export const SHAME_MARKS = ["💩", "🪠", "🥔"] as const;

export function shamePlaceMark(rank: number): string {
  return SHAME_MARKS[rank - 1] ?? `${rank}.`;
}

function formatWorstGameRows(gameResults: ResultRow[], names: Map<number, string>): string[] {
  const standings = shameRank(gameResults.map((r) => ({ playerId: r.player_id, value: r.score })));
  return standings.map((s) => {
    const r = gameResults.find((x) => x.player_id === s.playerId)!;
    const puzzleInfo = r.puzzle !== null ? ` #${r.puzzle}` : "";
    return `${shamePlaceMark(s.rank)} ${nameOf(names, s.playerId)} · ${r.score}/${r.max_score} (${dayLabel(r.day)}${puzzleInfo})`;
  });
}

function formatWorstOverallRows(worstOverall: WorstOverallRow[], names: Map<number, string>): string[] {
  const overallStandings = shameRank(worstOverall.map((o) => ({ playerId: o.player_id, value: o.score })));
  return overallStandings.map((s) => {
    const o = worstOverall.find((x) => x.player_id === s.playerId)!;
    return `${shamePlaceMark(s.rank)} ${nameOf(names, s.playerId)} · ${o.score.toFixed(1)} (${dayLabel(o.day)})`;
  });
}

export function renderWorstSummary(opts: {
  worstResults: ResultRow[];
  worstOverall: WorstOverallRow[];
  names: Map<number, string>;
  categoryFilter?: BestCategoryFilter | null;
}): string {
  const { worstResults, worstOverall, names, categoryFilter } = opts;

  if (categoryFilter === "overall") {
    const lines = [
      "🪠 <b>POHJANOTEERAUKSET · Overall (Mustin päivä)</b>",
      "<i>Kunkin pelaajan kaikkien aikojen mustin päivä (out of 300)</i>",
    ];
    if (worstOverall.length === 0) {
      lines.push("", "<i>Ei vielä tallennettuja tuloksia suljetuilta päiviltä.</i>");
      return fit(lines);
    }
    lines.push("", ...formatWorstOverallRows(worstOverall, names));
    return fit(lines);
  }

  if (categoryFilter) {
    const game = gameById(categoryFilter)!;
    const gameResults = worstResults.filter((r) => r.game === game.id);
    const lines = [
      `🪠 <b>POHJANOTEERAUKSET · ${escapeHtml(game.name)}</b>`,
      "<i>Kunkin pelaajan synkimmät hetket ja historialliset rimanalitukset</i>",
    ];
    if (gameResults.length === 0) {
      lines.push("", "<i>Ei vielä tallennettuja tuloksia suljetuilta päiviltä.</i>");
      return fit(lines);
    }
    lines.push("", ...formatWorstGameRows(gameResults, names));
    return fit(lines);
  }

  const lines = [
    "🪠 <b>POHJANOTEERAUKSET · Hall of Shame</b>",
    "<i>Kunkin pelaajan synkimmät hetket ja historialliset rimanalitukset</i>",
  ];

  if (worstResults.length === 0 && worstOverall.length === 0) {
    lines.push("", "<i>Ei vielä tallennettuja tuloksia suljetuilta päiviltä.</i>");
    return fit(lines);
  }

  for (const game of GAMES) {
    lines.push("", `<b>${escapeHtml(game.name)}</b>`);
    const gameResults = worstResults.filter((r) => r.game === game.id);
    if (gameResults.length === 0) {
      lines.push("<i>Ei tuloksia.</i>");
    } else {
      lines.push(...formatWorstGameRows(gameResults, names));
    }
  }

  lines.push("", "🥄 <b>Overall (Mustin päivä)</b> (out of 300)");
  if (worstOverall.length === 0) {
    lines.push("<i>Ei vielä suljettuja päiviä.</i>");
  } else {
    lines.push(...formatWorstOverallRows(worstOverall, names));
  }

  return fit(lines);
}

export function renderPlayerWorstStats(opts: {
  playerName: string;
  results: ResultRow[];
  overall?: WorstOverallRow | null;
  categoryFilter?: BestCategoryFilter | null;
}): string {
  const { playerName, results, overall, categoryFilter } = opts;

  if (categoryFilter === "overall") {
    const header = `🪠 <b>POHJANOTEERAUS · ${escapeHtml(playerName)} · Overall</b>`;
    if (!overall) {
      return `${header}\n\n<i>Ei vielä tallennettua kokonaistulosta suljetuilta päiviltä.</i>`;
    }
    return fit([
      header,
      "",
      `🥄 <b>Mustin päivä (Overall)</b>: ${overall.score.toFixed(1)} / 300 (${dayLabel(overall.day)})`,
    ]);
  }

  if (categoryFilter) {
    const game = gameById(categoryFilter)!;
    const header = `🪠 <b>POHJANOTEERAUS · ${escapeHtml(playerName)} · ${escapeHtml(game.name)}</b>`;
    const res = results.find((r) => r.game === categoryFilter);
    if (!res) {
      return `${header}\n\n<i>Ei vielä tallennettua tulosta pelistä ${escapeHtml(game.name)} suljetuilta päiviltä.</i>`;
    }
    const title = res.puzzle !== null ? `${game.name} #${res.puzzle}` : gameTitle(game, res.day);
    return fit([
      header,
      "",
      `<b>${escapeHtml(title)}</b> · ${res.score}/${res.max_score} (${dayLabel(res.day)})`,
      ...formatRoundLines(game, res),
    ]);
  }

  const lines = [
    `🪠 <b>POHJANOTEERAUKSET · ${escapeHtml(playerName)}</b>`,
    "<i>Pelaajan synkimmät hetket ja historialliset rimanalitukset</i>",
  ];

  if (results.length === 0 && !overall) {
    lines.push("", "<i>Ei vielä tallennettuja tuloksia suljetuilta päiviltä.</i>");
    return fit(lines);
  }

  lines.push("");
  for (const game of GAMES) {
    const r = results.find((x) => x.game === game.id);
    if (!r) {
      lines.push(`<b>${escapeHtml(game.name)}</b>: <i>ei tulosta</i>`);
    } else {
      const puzzleInfo = r.puzzle !== null ? ` #${r.puzzle}` : "";
      lines.push(`<b>${escapeHtml(game.name)}</b>: ${r.score}/${r.max_score} (${dayLabel(r.day)}${puzzleInfo})`);
    }
  }

  if (overall) {
    lines.push("", `🥄 <b>Mustin päivä (Overall)</b>: ${overall.score.toFixed(1)} / 300 (${dayLabel(overall.day)})`);
  }

  return fit(lines);
}

export type BestCategoryFilter = GameId | "overall";

function formatBestGameRows(gameResults: ResultRow[], names: Map<number, string>): string[] {
  const standings = rank(gameResults.map((r) => ({ playerId: r.player_id, value: r.score })));
  return standings.map((s) => {
    const r = gameResults.find((x) => x.player_id === s.playerId)!;
    const puzzleInfo = r.puzzle !== null ? ` #${r.puzzle}` : "";
    return `${placeMark(s.rank)} ${nameOf(names, s.playerId)} · ${r.score}/${r.max_score} (${dayLabel(r.day)}${puzzleInfo})`;
  });
}

function formatBestOverallRows(bestOverall: BestOverallRow[], names: Map<number, string>): string[] {
  const overallStandings = rank(bestOverall.map((o) => ({ playerId: o.player_id, value: o.score })));
  return overallStandings.map((s) => {
    const o = bestOverall.find((x) => x.player_id === s.playerId)!;
    return `${placeMark(s.rank)} ${nameOf(names, s.playerId)} · ${o.score.toFixed(1)} (${dayLabel(o.day)})`;
  });
}

export function renderBestSummary(opts: {
  bestResults: ResultRow[];
  bestOverall: BestOverallRow[];
  names: Map<number, string>;
  categoryFilter?: BestCategoryFilter | null;
}): string {
  const { bestResults, bestOverall, names, categoryFilter } = opts;

  if (categoryFilter === "overall") {
    const lines = [
      "🏆 <b>HUIPPUTULOKSET · Overall (Paras päivä)</b>",
      "<i>Kunkin pelaajan kaikkien aikojen paras päivä (out of 300)</i>",
    ];
    if (bestOverall.length === 0) {
      lines.push("", "<i>Ei vielä tallennettuja tuloksia suljetuilta päiviltä.</i>");
      return fit(lines);
    }
    lines.push("", ...formatBestOverallRows(bestOverall, names));
    return fit(lines);
  }

  if (categoryFilter) {
    const game = gameById(categoryFilter)!;
    const gameResults = bestResults.filter((r) => r.game === game.id);
    const lines = [
      `🏆 <b>HUIPPUTULOKSET · ${escapeHtml(game.name)}</b>`,
      "<i>Kunkin pelaajan kaikkien aikojen parhaat tulokset</i>",
    ];
    if (gameResults.length === 0) {
      lines.push("", "<i>Ei vielä tallennettuja tuloksia suljetuilta päiviltä.</i>");
      return fit(lines);
    }
    lines.push("", ...formatBestGameRows(gameResults, names));
    return fit(lines);
  }

  const lines = [
    "🏆 <b>HUIPPUTULOKSET · Hall of Fame</b>",
    "<i>Kunkin pelaajan kaikkien aikojen parhaat tulokset</i>",
  ];

  if (bestResults.length === 0 && bestOverall.length === 0) {
    lines.push("", "<i>Ei vielä tallennettuja tuloksia suljetuilta päiviltä.</i>");
    return fit(lines);
  }

  for (const game of GAMES) {
    lines.push("", `<b>${escapeHtml(game.name)}</b>`);
    const gameResults = bestResults.filter((r) => r.game === game.id);
    if (gameResults.length === 0) {
      lines.push("<i>Ei tuloksia.</i>");
    } else {
      lines.push(...formatBestGameRows(gameResults, names));
    }
  }

  lines.push("", "🌟 <b>Overall (Paras päivä)</b> (out of 300)");
  if (bestOverall.length === 0) {
    lines.push("<i>Ei vielä suljettuja päiviä.</i>");
  } else {
    lines.push(...formatBestOverallRows(bestOverall, names));
  }

  return fit(lines);
}

export function renderPlayerBestStats(opts: {
  playerName: string;
  results: ResultRow[];
  overall?: BestOverallRow | null;
  categoryFilter?: BestCategoryFilter | null;
}): string {
  const { playerName, results, overall, categoryFilter } = opts;

  if (categoryFilter === "overall") {
    const header = `🏆 <b>HUIPPUTULOS · ${escapeHtml(playerName)} · Overall</b>`;
    if (!overall) {
      return `${header}\n\n<i>Ei vielä tallennettua kokonaistulosta suljetuilta päiviltä.</i>`;
    }
    return fit([
      header,
      "",
      `🌟 <b>Paras päivä (Overall)</b>: ${overall.score.toFixed(1)} / 300 (${dayLabel(overall.day)})`,
    ]);
  }

  if (categoryFilter) {
    const game = gameById(categoryFilter)!;
    const header = `🏆 <b>HUIPPUTULOS · ${escapeHtml(playerName)} · ${escapeHtml(game.name)}</b>`;
    const res = results.find((r) => r.game === categoryFilter);
    if (!res) {
      return `${header}\n\n<i>Ei vielä tallennettua tulosta pelistä ${escapeHtml(game.name)} suljetuilta päiviltä.</i>`;
    }
    const title = res.puzzle !== null ? `${game.name} #${res.puzzle}` : gameTitle(game, res.day);
    return fit([
      header,
      "",
      `<b>${escapeHtml(title)}</b> · ${res.score}/${res.max_score} (${dayLabel(res.day)})`,
      ...formatRoundLines(game, res),
    ]);
  }

  const lines = [
    `🏆 <b>HUIPPUTULOKSET · ${escapeHtml(playerName)}</b>`,
    "<i>Pelaajan kaikkien aikojen parhaat tulokset</i>",
  ];

  if (results.length === 0 && !overall) {
    lines.push("", "<i>Ei vielä tallennettuja tuloksia suljetuilta päiviltä.</i>");
    return fit(lines);
  }

  lines.push("");
  for (const game of GAMES) {
    const r = results.find((x) => x.game === game.id);
    if (!r) {
      lines.push(`<b>${escapeHtml(game.name)}</b>: <i>ei tulosta</i>`);
    } else {
      const puzzleInfo = r.puzzle !== null ? ` #${r.puzzle}` : "";
      lines.push(`<b>${escapeHtml(game.name)}</b>: ${r.score}/${r.max_score} (${dayLabel(r.day)}${puzzleInfo})`);
    }
  }

  if (overall) {
    lines.push("", `🌟 <b>Paras päivä (Overall)</b>: ${overall.score.toFixed(1)} / 300 (${dayLabel(overall.day)})`);
  }

  return fit(lines);
}

/** Every event that hands out medals, in the order the leaderboard lists them. */
const MEDAL_EVENTS: { category: Category; label: string }[] = [
  ...GAMES.map((g) => ({ category: g.id, label: escapeHtml(g.name) })),
  { category: "imitation", label: "🎭 Imitaatio" },
  { category: "matto", label: "⚔️ Daily Mättö" },
];

type Medals = Pick<StatsRow, "gold" | "silver" | "bronze">;

/** Most golds first, then silvers, then bronzes. */
function byMedals(a: Medals, b: Medals): number {
  return b.gold - a.gold || b.silver - a.silver || b.bronze - a.bronze;
}

export function renderLeaderboard(stats: StatsRow[], names: Map<number, string>): string {
  const overall = stats.filter((s) => s.category === "overall").sort((a, b) => byMedals(a, b) || b.average - a.average);
  if (overall.length === 0) {
    return "🏆 <b>Kaikkien aikojen tilanne</b>\n\nEi vielä päättyneitä päiviä. Ensimmäiset palkintopallit julkaistaan, kun päivä päättyy.";
  }
  const byName = (a: number, b: number) => nameOf(names, a).localeCompare(nameOf(names, b));

  const lines = [
    "🏆 <b>Kaikkien aikojen tilanne</b>",
    "",
    "<b>Päivän palkintopallit</b> <i>(kokonaispisteistä · keskiarvo · päiviä)</i>",
  ];
  overall.forEach((s, i) => {
    lines.push(`${i + 1}. ${nameOf(names, s.player_id)}  ${medalCounts(s)} · ${s.average.toFixed(1)} · ${s.played}`);
  });

  // Weekly league seasons. Like the daily podium, they're left out of the medal totals below.
  const seasons = stats.filter((s) => s.category === "league").sort((a, b) => byMedals(a, b) || byName(a.player_id, b.player_id));
  if (seasons.length > 0) {
    lines.push("", "<b>📅 Viikkoliiga</b> <i>(kausien sijoitukset · kausia)</i>");
    seasons.forEach((s, i) => lines.push(`${i + 1}. ${nameOf(names, s.player_id)}  ${medalCounts(s)} · ${s.played}`));
  }

  // Every event's medals added up. The daily podium is left out, since it ranks the same games again.
  const eventStats = stats.filter((s) => MEDAL_EVENTS.some((e) => e.category === s.category));
  const totals = new Map<number, Medals>();
  for (const s of eventStats) {
    const t = totals.get(s.player_id) ?? { gold: 0, silver: 0, bronze: 0 };
    totals.set(s.player_id, { gold: t.gold + s.gold, silver: t.silver + s.silver, bronze: t.bronze + s.bronze });
  }
  lines.push("", "<b>Mitalit yhteensä</b> <i>(kaikki lajit)</i>");
  [...totals]
    .sort(([idA, a], [idB, b]) => byMedals(a, b) || byName(idA, idB))
    .forEach(([id, t], i) => {
      lines.push(`${i + 1}. ${nameOf(names, id)}  ${medalCounts(t)} · ${t.gold + t.silver + t.bronze} kpl`);
    });

  lines.push("", "<b>Mitalit lajeittain</b>");
  for (const event of MEDAL_EVENTS) {
    const rows = eventStats.filter((s) => s.category === event.category);
    if (rows.length === 0) continue; // not held yet
    lines.push(`<b>${event.label}</b>`);
    const medalists = rows
      .filter((s) => s.gold + s.silver + s.bronze > 0)
      .sort((a, b) => byMedals(a, b) || byName(a.player_id, b.player_id));
    if (medalists.length === 0) lines.push("–");
    for (const s of medalists) lines.push(`${nameOf(names, s.player_id)}  ${medalCounts(s)}`);
  }
  return fit(lines);
}

export function renderPlayerStats(name: string, stats: StatsRow[]): string {
  const overall = stats.find((s) => s.category === "overall");
  if (!overall) return `📊 <b>${escapeHtml(name)}</b>\n\nNo finished days yet. Your stats appear once a day you played has closed.`;
  const lines = [
    `📊 <b>${escapeHtml(name)}</b> · ${overall.played} ${overall.played === 1 ? "day" : "days"} played`,
    "",
    `<b>Overall</b>: ${medalCounts(overall)} · avg ${overall.average.toFixed(1)} · best ${overall.best.toFixed(1)}`,
  ];
  for (const game of GAMES) {
    const s = stats.find((x) => x.category === game.id);
    lines.push(
      s
        ? `<b>${escapeHtml(game.name)}</b>: ${medalCounts(s)} · avg ${Math.round(s.average)} · best ${s.best} · ${s.played} played`
        : `<b>${escapeHtml(game.name)}</b>: not played yet`,
    );
  }
  const imitation = stats.find((x) => x.category === "imitation");
  if (imitation) {
    lines.push(
      `<b>🎭 Imitaatio</b>: ${medalCounts(imitation)} · avg ${Math.round(imitation.average)} % · best ${Math.round(imitation.best)} % · ${imitation.played} played`,
    );
  }
  const matto = stats.find((x) => x.category === "matto");
  if (matto) {
    lines.push(
      `<b>⚔️ Daily Mättö</b>: ${medalCounts(matto)} · avg ${Math.round(matto.average)} % · best ${Math.round(matto.best)} % · ${matto.played} played`,
    );
  }
  const league = stats.find((x) => x.category === "league");
  if (league) {
    lines.push(
      `<b>📅 Viikkoliiga</b>: ${medalCounts(league)} · paras kausi ${league.best.toFixed(1)} p · ${league.played} ${league.played === 1 ? "kausi" : "kautta"}`,
    );
  }
  return lines.join("\n");
}

function parseStoredRounds(res: ResultRow): (number | string)[] | null {
  if (res.rounds_json) {
    try {
      const parsed = JSON.parse(res.rounds_json);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      // Fall through to raw_text
    }
  }
  if (res.raw_text) {
    return parseRoundData(res.raw_text, res.game).rounds;
  }
  return null;
}

function formatRoundLines(game: Game, res: ResultRow): string[] {
  const lines: string[] = [];
  if (game.id === "krillion") {
    const rounds = parseStoredRounds(res);
    if (rounds && rounds.length > 0) {
      const symbols = rounds.map(String);
      lines.push(escapeHtml(symbols.join("")));
      const breakdown = symbols.map((sym, idx) => {
        const pts = KRILLION_SYMBOL_POINTS[sym];
        return pts !== undefined ? `${idx + 1}. ${escapeHtml(sym)} ${pts}p` : `${idx + 1}. ${escapeHtml(sym)}`;
      });
      lines.push(breakdown.join(" · "));
    } else if (res.raw_text) {
      const rawLines = res.raw_text
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !/^Krillion/i.test(l) && !/^\d+$/.test(l) && !/^https?:\/\//i.test(l));
      for (const l of rawLines) lines.push(escapeHtml(l));
    }
  } else if (game.id === "sizeitup") {
    const rawRoundLines = res.raw_text
      ? res.raw_text
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => /^(?:[🟥🔴⬜⚪◻◽▫]\uFE0F?){5}[^\S\n]+\d+(?:[.,]\d+)?\*?$/u.test(l))
      : [];
    const storedRounds = parseStoredRounds(res);
    if (rawRoundLines.length >= (storedRounds?.length ?? 1) && rawRoundLines.length > 0) {
      rawRoundLines.forEach((l, idx) => {
        const normalized = l.replace(/\uFE0F/g, "");
        lines.push(`${idx + 1}. ${escapeHtml(normalized)}`);
      });
      const noteLine = res.raw_text
        ?.split("\n")
        .map((l) => l.trim())
        .find((l) => l.startsWith("*"));
      if (noteLine) lines.push(`<i>${escapeHtml(noteLine)}</i>`);
    } else if (storedRounds && storedRounds.length > 0) {
      storedRounds.forEach((val, idx) => {
        const num = Number(val);
        lines.push(`${idx + 1}. ${sizeItUpBar(num)} ${num}`);
      });
    }
  } else if (game.id === "eraly") {
    const rounds = parseStoredRounds(res);
    if (rounds && rounds.length > 0) {
      const symbols = rounds.map(String);
      lines.push(escapeHtml(symbols.join("")));
      const breakdown = symbols.map((sym, idx) => {
        const pts = ERALY_SYMBOL_POINTS[sym];
        return pts !== undefined ? `${idx + 1}. ${escapeHtml(sym)} ${pts}p` : `${idx + 1}. ${escapeHtml(sym)}`;
      });
      lines.push(breakdown.join(" · "));
    } else if (res.raw_text) {
      const rawLines = res.raw_text
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !/^https?:\/\//i.test(l));
      for (const rawLine of rawLines) {
        const stripped = rawLine.replace(/^Eraly\s*#\s*\d+\s*(?:·|-)?\s*/i, "").trim();
        if (stripped && !/^(?:Score:\s*)?\d+\s*\/\s*700$/i.test(stripped)) {
          lines.push(escapeHtml(stripped));
        }
      }
    }
  }
  return lines;
}

export function renderPlayerDayResults(opts: {
  playerName: string;
  day: string;
  results: ResultRow[];
  gameFilter?: GameId | null;
}): string {
  const { playerName, day, results, gameFilter } = opts;
  const header = `🎯 <b>${escapeHtml(playerName)} · ${dayLabel(day)}</b>`;

  if (gameFilter) {
    const game = gameById(gameFilter)!;
    const res = results.find((r) => r.game === gameFilter);
    if (!res) {
      return `${header}\n\n<i>Ei tallennettua tulosta pelistä ${escapeHtml(gameTitle(game, day))}.</i>`;
    }
  } else if (results.length === 0) {
    return `${header}\n\n<i>Ei tallennettuja tuloksia tälle päivälle.</i>`;
  }

  const lines = [header];
  const gamesToShow = gameFilter ? GAMES.filter((g) => g.id === gameFilter) : GAMES;

  for (const game of gamesToShow) {
    const res = results.find((r) => r.game === game.id);
    if (!res) continue;

    const title = res.puzzle !== null ? `${game.name} #${res.puzzle}` : gameTitle(game, day);
    lines.push("", `<b>${escapeHtml(title)}</b> · ${res.score}/${res.max_score}`);
    lines.push(...formatRoundLines(game, res));
  }

  return fit(lines);
}

function sizeItUpBar(score: number): string {
  const reds = Math.max(0, Math.min(5, Math.round(score / 20)));
  return "🟥".repeat(reds) + "⬜".repeat(5 - reds);
}

const SHORT_GAME_LABELS: Record<GameId, string> = {
  eraly: "E",
  krillion: "K",
  sizeitup: "S",
};

export function renderPlayerGoat(opts: {
  playerName: string;
  bestPerGame: ResultRow[];
  allPlayerResults: ResultRow[];
  gameFilter?: GameId | null;
}): string {
  const { playerName, bestPerGame, allPlayerResults, gameFilter } = opts;

  if (gameFilter) {
    const game = gameById(gameFilter)!;
    const lines = [
      `🐐 <b>GOAT · ${escapeHtml(playerName)} · ${escapeHtml(game.name)}</b>`,
      "<i>Teoreettinen paras kierrosrivi kaikista tuloksista</i>",
    ];
    const row = computeTheoreticalGameRow(gameFilter, allPlayerResults);
    if (!row) {
      const best = bestPerGame.find((r) => r.game === gameFilter);
      if (best) {
        const puzzleInfo = best.puzzle !== null ? ` #${best.puzzle}` : "";
        lines.push(
          "",
          `<b>Paras yksittäinen tulos</b>: ${best.score}/${best.max_score} (${dayLabel(best.day)}${puzzleInfo})`,
          "<i>Kierrostietoja ei ole vielä tallessa tälle pelille.</i>",
        );
      } else {
        lines.push("", `<i>Ei vielä tallennettuja tuloksia pelistä ${escapeHtml(game.name)} suljetuilta päiviltä.</i>`);
      }
      return fit(lines);
    }

    lines.push("", `<b>${escapeHtml(game.name)}</b> · <b>${row.total}/${row.maxScore}</b> <i>(${row.sourceResultsCount} pelistä)</i>`);
    if (gameFilter === "sizeitup") {
      for (const r of row.rounds) {
        const puzzleInfo = r.puzzle !== null ? ` #${r.puzzle}` : "";
        lines.push(`${r.round}. ${sizeItUpBar(r.points)} ${r.points} (${dayLabel(r.day)}${puzzleInfo})`);
      }
    } else {
      lines.push(escapeHtml(row.rounds.map((r) => r.symbol ?? "").join("")));
      for (const r of row.rounds) {
        const puzzleInfo = r.puzzle !== null ? ` #${r.puzzle}` : "";
        lines.push(`${r.round}. ${escapeHtml(r.symbol ?? "")} ${r.points}p (${dayLabel(r.day)}${puzzleInfo})`);
      }
    }
    return fit(lines);
  }

  const lines = [
    `🐐 <b>GOAT · ${escapeHtml(playerName)}</b>`,
    "<i>Teoreettinen huippurivi kaikista tuloksista</i>",
  ];

  if (bestPerGame.length === 0) {
    lines.push("", "<i>Ei vielä tallennettuja tuloksia suljetuilta päiviltä.</i>");
    return fit(lines);
  }

  const maxDayScore = overallValue(
    bestPerGame.map((r) => ({
      playerId: r.player_id,
      game: r.game,
      score: r.score,
      maxScore: r.max_score,
    })),
  );

  lines.push("", `🏆 <b>Teoreettinen maksimipäivä</b>: <b>${maxDayScore.toFixed(1)} / ${GAMES.length * 100}</b>`);
  for (const game of GAMES) {
    const r = bestPerGame.find((x) => x.game === game.id);
    if (!r) {
      lines.push(`• ${escapeHtml(game.name)}: <i>ei tulosta</i>`);
    } else {
      const puzzleInfo = r.puzzle !== null ? ` #${r.puzzle}` : "";
      lines.push(`• ${escapeHtml(game.name)}: ${r.score}/${r.max_score} (${dayLabel(r.day)}${puzzleInfo})`);
    }
  }

  lines.push("", "✨ <b>Teoreettiset kierrosrivit</b> <i>(kunkin kierroksen paras tulos)</i>");
  for (const game of GAMES) {
    const row = computeTheoreticalGameRow(game.id, allPlayerResults);
    if (!row) {
      lines.push(`<b>${escapeHtml(game.name)}</b>: <i>ei kierrostietoja tallessa</i>`);
      continue;
    }
    lines.push("", `<b>${escapeHtml(game.name)}</b> · ${row.total}/${row.maxScore}`);
    if (game.id === "sizeitup") {
      for (const r of row.rounds) {
        lines.push(`${r.round}. ${sizeItUpBar(r.points)} ${r.points} (${dayLabel(r.day)})`);
      }
    } else {
      lines.push(escapeHtml(row.rounds.map((r) => r.symbol ?? "").join("")));
      lines.push(row.rounds.map((r) => `${r.round}. ${escapeHtml(r.symbol ?? "")} ${r.points}p`).join(" · "));
    }
  }

  return fit(lines);
}

export function renderGoatSummary(opts: {
  bestResults: ResultRow[];
  gameResults?: ResultRow[];
  names: Map<number, string>;
  gameFilter?: GameId | null;
}): string {
  const { bestResults, gameResults, names, gameFilter } = opts;

  if (gameFilter) {
    const game = gameById(gameFilter)!;
    const lines = [
      `🐐 <b>GOAT · ${escapeHtml(game.name)}</b>`,
      "<i>Teoreettinen paras kierrosrivi pelaajittain</i>",
    ];
    const byPlayer = new Map<number, ResultRow[]>();
    for (const r of gameResults ?? []) {
      byPlayer.set(r.player_id, [...(byPlayer.get(r.player_id) ?? []), r]);
    }
    const rowsByPlayer = new Map<number, NonNullable<ReturnType<typeof computeTheoreticalGameRow>>>();
    for (const [playerId, rows] of byPlayer) {
      const computed = computeTheoreticalGameRow(gameFilter, rows);
      if (computed) rowsByPlayer.set(playerId, computed);
    }
    if (rowsByPlayer.size === 0) {
      lines.push("", "<i>Ei vielä kierrostietoja suljetuilta päiviltä.</i>");
      return fit(lines);
    }
    lines.push("");
    const standings = rank([...rowsByPlayer].map(([playerId, row]) => ({ playerId, value: row.total })));
    for (const s of standings) {
      const row = rowsByPlayer.get(s.playerId)!;
      if (gameFilter === "sizeitup") {
        lines.push(`${placeMark(s.rank)} ${nameOf(names, s.playerId)} · ${row.total}/${row.maxScore} (${row.rounds.map((r) => r.points).join("·")})`);
      } else {
        lines.push(`${placeMark(s.rank)} ${nameOf(names, s.playerId)} · ${row.total}/${row.maxScore} · ${escapeHtml(row.rounds.map((r) => r.symbol ?? "").join(""))}`);
      }
    }
    return fit(lines);
  }

  const lines = [
    "🐐 <b>GOAT · Teoreettinen maksimipäivä</b>",
    "<i>Kunkin pelaajan parhaat pelit yhdistettynä (out of 300)</i>",
  ];
  const byPlayer = new Map<number, ResultRow[]>();
  for (const r of bestResults) {
    byPlayer.set(r.player_id, [...(byPlayer.get(r.player_id) ?? []), r]);
  }
  if (byPlayer.size === 0) {
    lines.push("", "<i>Ei vielä tallennettuja tuloksia suljetuilta päiviltä.</i>");
    return fit(lines);
  }
  lines.push("");
  const standings = rank(
    [...byPlayer].map(([playerId, rows]) => ({
      playerId,
      value: overallValue(
        rows.map((r) => ({ playerId: r.player_id, game: r.game, score: r.score, maxScore: r.max_score })),
      ),
    })),
  );
  for (const s of standings) {
    const rows = byPlayer.get(s.playerId)!;
    const breakdown = GAMES.map((g) => {
      const r = rows.find((x) => x.game === g.id);
      return r ? `${SHORT_GAME_LABELS[g.id]} ${r.score}` : null;
    })
      .filter((x): x is string => x !== null)
      .join(" · ");
    lines.push(`${placeMark(s.rank)} ${nameOf(names, s.playerId)} · <b>${s.value.toFixed(1)}</b> (${breakdown})`);
  }
  return fit(lines);
}

/** !help (and /komennot): lists all available commands and their usage. */
export function renderCommands(): string {
  const lines = [
    "📖 <b>Käytössä olevat komennot</b>",
    "",
    "<b>Pelit ja tilastot</b>",
    "• <code>/today</code> – Päivän pelitaulu (ryhmässä siirtää taulun keskustelun alareunaan)",
    "• <code>/tulos [pelaaja] [peli] [eilen | YYYY-MM-DD | #nro]</code> (tai <code>/tulokset</code>) – Pelaajan pelitulos kierroksittain (omat tulokset päivän ollessa auki, kaikkien tulokset päivän sulkeuduttua)",
    "• <code>/huippu [pelaaja] [peli]</code> (tai <code>/parhaat</code>, <code>/ennatys</code>) – Kaikkien aikojen parhaat tulokset (pelaaja + peli näyttää myös kierroserittelyn)",
    "• <code>/goat [pelaaja] [peli]</code> – Pelaajan teoreettinen huippurivi (paras mahdollinen yhdistetty päivä sekä kierroskohtaiset huippurivit)",
    "• <code>/pohja [pelaaja] [peli]</code> (tai <code>/pohjat</code>, <code>/pohjanoteeraus</code>, <code>/jumbo</code>, <code>/shame</code>) – Huonoimmat tulokset (pelaaja + peli: kierrokset)",
    "• <code>/me</code> – Omat tilastot, mitalit, keskiarvot ja ennätykset",
    "• <code>/leaderboard</code> – Kaikkien aikojen tilanne ja lajivoitot",
    "• <code>/viikko</code> (tai <code>/liiga</code>) – Viikkoliigan tilanne: viikon pisteet, ero kärkeen ja jäljellä olevat päivät",
    "• <code>/regressio [pelaaja | kärki]</code> – Hajonta- ja outlier-analyysi (ilman nimeä tilastokärjestä, nimen kanssa valitusta pelaajasta, tai vastauksena viestiin sen tuloksesta)",
    "• <code>/animepiste</code> – Animepisteet ja animetietoisuuden tilanne UwU",
    "• <code>/dashboard</code> (tai <code>/tilastot</code>) – Linkki tilastodashboardiin ja sen viimeisin päivitysaika",
    "",
    "<b>Päivän äänestykset (ryhmässä)</b>",
    "• <code>/vote-leaderboard</code> (tai <code>/vote_leaderboard</code>, <code>!vote-leaderboard</code>) – Käynnistä äänestys päivän väliaikatilanteen julkaisusta (vaatii 4 Joo-ääntä)",
    "• <code>/vote-leaderboard finalize</code> (tai <code>/finalize</code>, <code>!vote-leaderboard finalize</code>) – Käynnistä äänestys päivän kisan lopullisesta sulkemisesta ja tulosten julkaisusta (toimii myös vastaamalla väliaikatilanteeseen <code>finalize</code>, <code>sulje</code> tai <code>lopullinen</code>)",
    "",
    "<b>🎭 Imitaatiokisa</b>",
    "• <code>/haaste</code> – Viikon imitaatiohaaste, saapuneet äänitteet ja äänestyksen tilanne",
    "• <code>/ehdota Nimi</code> – Lisää uusi hahmo tai henkilö imitaatioiden arvontalistalle",
    "• <code>/ehdotukset</code> – Listaa arvonnassa jäljellä olevat imitaatioehdotukset",
    "• <code>/aanesta</code> – Pyydä uusi äänestyslippu yksityisviestinä äänestyksen ollessa käynnissä",
    "",
    "<b>⚔️ Daily Mättö</b>",
    "• <code>/matto</code> – Käynnistä peli ryhmässä, tai pyydä draft/äänestyslippu yksityisesti",
    "• <code>/testimatto</code> – Käynnistä testipeli (ei tallenneta tuloksia eikä statsimuutoksia kantaan)",
    "• <code>/mattotilanne</code> – Draftin tai äänestyksen tilanne (tai tulokset)",
    "• <code>/mattoaanesta</code> – Pyydä uusi mättö-äänestyslippu yksityisesti",
    "• <code>/mattonollaa</code> – Nollaa äänestys (draftit säilyvät) tai <code>/mattonollaa kaikki</code> koko päivän peli",
    "• <code>/statsit [nimi]</code> – Näytä hahmon D&D-statsit",
    "• <code>/mattoranking</code> – Top 5 vahvimmat ja heikoimmat hahmot kokonaisstatsien mukaan",
    "• <code>/topstat [stat] [pohja]</code> – Top 5 tietylle statsille (<code>str</code>/<code>dex</code>/<code>con</code>/<code>int</code>/<code>wis</code>/<code>cha</code>) sekä hahmon muut statsit",
    "• Draft ilman nappeja: vastaa botille <code>pidä</code> / <code>ohita</code> (tai <code>p</code> / <code>o</code>)",
    "• Äänestys ilman nappeja: vastaa joukkueen nimellä (esim. <code>Alfa</code>) tai <code>a</code>/<code>b</code>; <code>alusta</code> aloittaa uudelleen",
    "",
    "<b>Asetukset ja ohjeet</b>",
    "• <code>/name Uusi nimi</code> (tai <code>/nimi</code>) – Vaihda nimesi tauluun, palkintopalleille ja tilastoihin (<code>/name reset</code> palauttaa Telegram-nimen)",
    "• <code>/komennot</code> (tai <code>!help</code>, <code>/commands</code>) – Tämä komentolistaus",
    "• <code>/help</code> (tai <code>/start</code>) – Kattavat peliohjeet, säännöt ja käyttöönotto-ohjeet",
    "• <code>/setup</code> – Yhdistä botti ryhmään (vain ryhmän ylläpitäjille)",
  ];
  return fit(lines);
}

export const DASHBOARD_URL = "https://dailybotti-dashboard.pages.dev";

/** /dashboard: the link to the stats dashboard and when it was last published, in the group's timezone. */
export function renderDashboard(opts: { updatedAt: string | null; timeZone: string }): string {
  const when = opts.updatedAt ? new Date(opts.updatedAt) : null;
  let updated = "Päivitysaikaa ei ole vielä tallessa.";
  if (when && !Number.isNaN(when.getTime())) {
    const { date, time } = localParts(when, opts.timeZone);
    updated = `Päivitetty viimeksi ${date} klo ${time} (${escapeHtml(opts.timeZone)}).`;
  }
  return [
    "📊 <b>Tilastodashboard</b>",
    DASHBOARD_URL,
    "",
    updated,
    "Dashboard päivittyy joka yö pian keskiyön jälkeen.",
    "Kirjaudu sähköpostillasi, niin saat kertakäyttöisen koodin.",
  ].join("\n");
}

/** /help and /start: how to take part, the rules, the commands and how to set the bot up in a group. */
export function renderHelp(opts: { closeTime: string; timeZone: string; linked: boolean }): string {
  const closes = opts.closeTime === "00:00" ? "keskiyöllä" : `klo ${opts.closeTime}`;
  const lines = [
    "👋 Kerään <b>Eralyn</b>, <b>Krillionin</b> ja <b>Size It Upin</b> päivän tulokset ja julkaisen palkintopallit joka päivä. Lisäksi viikon <b>Daily Mättö</b> (joukkuedraft + anonyymi äänestys).",
    "",
    "<b>Näin pelaat mukana</b>",
    "1. Pelaa päivän pelit: eraly.io, krillion.io ja magnitudle.com/size-it-up",
    "2. Paina pelin lopussa <b>Share</b> ja liitä tulos ryhmään. Saat 👍-reaktion, kun tulos on tallessa.",
    "3. Jos et halua näyttää pisteitäsi ennen palkintojenjakoa, lähetä tulos minulle yksityisviestillä. Avaa minut ja paina ensin <b>Start</b>.",
    "4. Kaikki kolme tulosta voi lähettää samassa viestissä.",
    `5. Ryhmän taulusta näkee, kuka on jo pelannut. Palkintopallit julkaistaan ${closes} (${escapeHtml(opts.timeZone)}).`,
    "6. Daily Mättö: käynnistä ryhmässä <code>/matto</code> (tai odota viikon satunnaista päivää). Draft ja äänestys yksityisviesteissä.",
    "",
    "<b>Säännöt</b>",
    "• Vain päivän pelit lasketaan, eivät Unlimited-, arkisto- tai teemapelit eivätkä Size It Upin Pop Culture tai Geography.",
    "• Vain ensimmäinen tulos kustakin pelistä lasketaan.",
    "• Size It Up lasketaan sille päivälle, jona lähetät sen, joten lähetä se ennen päivän sulkeutumista. Vanhoja pelejä, kuten arkistosta pelattuja, ei lasketa.",
    "• Kokonaispisteet: pelit prosentteina maksimista (yht. max 300). Pelaamaton peli = 0.",
    `• Viikkoliiga (ma–su): päivien pisteet yhteen, väliin jäänyt päivä 0. Joka pelille yksi satunnainen 2×-päivä/vko (vain viikkoliigaan), ilmoitetaan pelipäivänä. Päättyy su ${closes}.`,
    "• Daily Mättö -sijoitukset näkyvät leaderboardilla, eivät vaikuta päivän overall-pisteisiin.",
    "",
    "<b>Komennot</b>",
    "/komennot (!help) – kaikki komennot",
    "/today – päivän taulu",
    "/tulos [pelaaja] [peli] [eilen|YYYY-MM-DD|#nro] – tulos kierroksittain (päivän ollessa auki vain omat)",
    "/huippu [pelaaja] [peli] – parhaat tulokset",
    "/goat [pelaaja] [peli] – teoreettinen huippurivi",
    "/pohja [pelaaja] [peli] – huonoimmat tulokset",
    "/me – omat tilastosi",
    "/leaderboard – kaikkien aikojen tilanne",
    "/viikko (/liiga) – viikkoliigan tilanne",
    "/dashboard (/tilastot) – tilastodashboard ja päivitysaika",
    "/regressio – hajonta-analyysi (kärjestä, pelaajasta tai vastauksena viestiin)",
    "/name Uusi nimi (/nimi) – vaihda nimesi (/name reset palauttaa)",
    "/vote-leaderboard – äänestys väliaikatilanteesta (/finalize päivän sulkemiseen)",
    "/setup – yhdistä botti ryhmään (vain ylläpitäjille)",
    "/help – tämä ohje",
    "",
    "<b>🎭 Imitaatiokisa</b>",
    "• Arvon kerran viikossa satunnaisena päivänä klo 9 hahmon tai ihmisen ehdotuslistalta. Sama ei tule kahdesti.",
    "• Lähetä imitaatiosi ääniviestinä ryhmään klo 21 mennessä. Viimeisin äänitteesi lasketaan.",
    "• Kun kaikki ovat lähettäneet, viimeistään klo 21, lähetän jokaiselle äänestyslipun yksityisviestinä. Valitse paras (3 p) ja toiseksi paras (1 p). Omaa suoritusta ei voi äänestää.",
    "• Tulokset julkaistaan omana viestinään, kun kaikki ovat äänestäneet tai kun päivä sulkeutuu. Imitaatiokisa on erillään päivän peleistä, ja sen mitalit näkyvät /leaderboard- ja /me-komennoissa.",
    "/haaste – viikon hahmo ja tilanne",
    "/ehdota Nimi – lisää hahmo tai ihminen ehdotuslistalle",
    "/ehdotukset – arvottavana olevat ehdotukset",
    "/aanesta – uusi äänestyslippu yksityisviestinä",
    "",
    "<b>Käyttöönotto ryhmässä</b>",
    "1. Lisää minut ryhmään.",
    "2. Tee minusta ryhmän ylläpitäjä, jotta näen ryhmään liitetyt tulokset. Erikoisoikeuksia ei tarvita.",
    "3. Ryhmän ylläpitäjä lähettää ryhmään /setup.",
    "4. Jokainen, joka haluaa lähettää tuloksia yksityisesti, avaa minut ja painaa <b>Start</b>.",
    "",
    "Oman botin pystytys (BotFather ja Cloudflare): ohjeet ovat README:ssä osoitteessa github.com/pukseli/dailybotti",
  ];
  if (!opts.linked) lines.push("", "⚠️ En ole vielä yhdistetty ryhmään. Ryhmän ylläpitäjän pitää lisätä minut ryhmään ja lähettää siellä /setup.");
  return lines.join("\n");
}
