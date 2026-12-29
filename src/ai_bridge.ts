// Read-only game-data API bridge, job queue, mention parser, and Telegram publisher guardrails
// for the external AI commentator/analyst running on neroluola (192.168.68.109).
//
// Privacy & spoiler invariants:
// - Never reads, stores, or exports chat message history, reply chains, raw share texts, or settings secrets.
// - Excludes unfinalized days, open Daily Mättö rounds (and their active secret themes), and open imitation rounds.
// - In group chats, analyst queries are triggered ONLY by explicit @<bot_username> mention or /analyysi.

import { send, sendToGroup, tryCall, type Ctx } from "./chat";
import { getSettings, setSetting } from "./db";
import type { Env } from "./index";
import { escapeHtml } from "./render";
import { isMessageGone, type Message } from "./telegram";

export type AiJobKind = "day_finalized" | "league_closed" | "matto_closed" | "imitation_closed" | "analyst_query";
export type AiJobStatus = "pending" | "claimed" | "done" | "skipped" | "dry_run" | "failed";
export type AiMode = "off" | "dry_run" | "live";

export interface AiJobRow {
  id: number;
  event_key: string;
  kind: AiJobKind;
  status: AiJobStatus;
  target_day: string | null;
  chat_id: number;
  thread_id: number | null;
  reply_to_message_id: number | null;
  placeholder_message_id: number | null;
  requested_by: number | null;
  prompt_text: string | null;
  context_json: string | null;
  created_at: string;
  claimed_at: string | null;
  completed_at: string | null;
  response_text: string | null;
  sent_message_id: number | null;
  error_text: string | null;
}

const VALID_MODES: readonly AiMode[] = ["off", "dry_run", "live"];
const CLAIM_TIMEOUT_MS = 5 * 60 * 1000;
const ALLOWED_HTML_TAGS = new Set(["b", "i", "u", "s", "code", "pre", "blockquote"]);

export async function getAiMode(db: D1Database): Promise<AiMode> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'ai_mode'").first<{ value: string }>();
  const val = row?.value?.trim().toLowerCase();
  if (val && (VALID_MODES as readonly string[]).includes(val)) return val as AiMode;
  return "dry_run";
}

export async function setAiMode(db: D1Database, mode: AiMode): Promise<void> {
  await setSetting(db, "ai_mode", mode);
}

export async function getAiPrivateOwnerId(db: D1Database): Promise<number | null> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'ai_private_owner_id'").first<{ value: string }>();
  if (!row?.value) return null;
  const num = Number(row.value.trim());
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

export async function setAiPrivateOwnerId(db: D1Database, userId: number | null): Promise<void> {
  await setSetting(db, "ai_private_owner_id", userId);
}

export interface CustomPromptEntry {
  text: string;
  updatedById: number;
  updatedByName: string;
  updatedAt: string;
}

export const MAX_CUSTOM_PROMPT_LEN = 1000;
const MAX_PROMPT_HISTORY = 10;

export const FORMAT_RULES_PROMPT = `MUOTOILU (ehdoton):
- ÄLÄ KOSKAAN kirjoita yhtä pitkää tekstiseinää tai tunge pelaajien pisteitä/mitaleita samaan lauseeseen peräkkäin.
- Käytä selkeitä rivinvaihtoja (\\n) ja tyhjiä rivejä (\\n\\n) osioiden välissä (otsikko → tulosrivit → lyhyt kuitti).
- Kun esität tuloksia, mitaleja tai pelaajavertailuja, laita jokainen pelaaja tai tulos OMALLE RIVILLEEN mitali-/numeronappulaemojilla ja ·-erottimella (tai kapealla <pre>-taulukolla mobiilille):

🏆 Otsikko (2026-10-26 – 2026-12-27)

🥇 pukseli · 12/0/0 (12)
🥈 Könö · 1/2/7 (10)
🥉 Allu · 0/6/3 (9)
4️⃣ Oja · 0/3/2 (5)

Lyhyt 1–2 virkkeen sarkastinen kuitti loppuun 🎯

- EI bullet-listoja (•, -, *) eikä <b>-lihavointia.
- Kaikki päivämäärät AINA ISO-8601 (YYYY-MM-DD).`;

export const DEFAULT_STYLE_AND_FORMAT_PROMPT = `TYYLI: Erittäin tiivis, kuivakan sarkastinen ja humoristinen pelianalyytikko (hyväntahtoinen kuittailu oikeiden tilastojen pohjalta). Pelkkä ydin: siististi rivitetty tulosblokki + 1–2 iskevää virkettä (tavoite ~150–450 merkkiä, ei pohjustuksia tai raportointikieltä).

${FORMAT_RULES_PROMPT}`;

export async function getCustomPrompt(db: D1Database): Promise<CustomPromptEntry | null> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'ai_custom_prompt'").first<{ value: string }>();
  if (!row?.value) return null;
  try {
    const parsed = JSON.parse(row.value) as Partial<CustomPromptEntry>;
    if (typeof parsed.text !== "string" || !parsed.text.trim()) return null;
    return {
      text: parsed.text.trim(),
      updatedById: Number(parsed.updatedById) || 0,
      updatedByName: typeof parsed.updatedByName === "string" ? parsed.updatedByName : "Tuntematon",
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    };
  } catch {
    return null;
  }
}

export async function getCustomPromptHistory(db: D1Database): Promise<CustomPromptEntry[]> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'ai_prompt_history'").first<{ value: string }>();
  if (!row?.value) return [];
  try {
    const parsed = JSON.parse(row.value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CustomPromptEntry =>
        Boolean(item) && typeof item === "object" && typeof item.text === "string" && item.text.trim().length > 0,
    );
  } catch {
    return [];
  }
}

export async function setCustomPrompt(
  db: D1Database,
  nextText: string | null,
  actor: { id: number; name: string },
  nowIso: string,
): Promise<{ current: CustomPromptEntry | null; previous: CustomPromptEntry | null }> {
  const [previous, history] = await Promise.all([getCustomPrompt(db), getCustomPromptHistory(db)]);
  const nextHistory = previous ? [previous, ...history].slice(0, MAX_PROMPT_HISTORY) : history;
  const trimmed = nextText !== null ? nextText.trim() : null;
  const current: CustomPromptEntry | null =
    trimmed && trimmed.length > 0
      ? {
          text: trimmed,
          updatedById: actor.id,
          updatedByName: actor.name,
          updatedAt: nowIso,
        }
      : null;
  await Promise.all([
    setSetting(db, "ai_custom_prompt", current ? JSON.stringify(current) : null),
    setSetting(db, "ai_prompt_history", nextHistory.length > 0 ? JSON.stringify(nextHistory) : null),
  ]);
  return { current, previous };
}

export async function restorePreviousPrompt(
  db: D1Database,
  actor: { id: number; name: string },
  nowIso: string,
): Promise<CustomPromptEntry | null> {
  const [current, history] = await Promise.all([getCustomPrompt(db), getCustomPromptHistory(db)]);
  if (history.length === 0) return null;
  const [target, ...rest] = history;
  if (!target) return null;
  const nextHistory = current ? [current, ...rest].slice(0, MAX_PROMPT_HISTORY) : rest;
  const restored: CustomPromptEntry = {
    text: target.text,
    updatedById: actor.id,
    updatedByName: actor.name,
    updatedAt: nowIso,
  };
  await Promise.all([
    setSetting(db, "ai_custom_prompt", JSON.stringify(restored)),
    setSetting(db, "ai_prompt_history", nextHistory.length > 0 ? JSON.stringify(nextHistory) : null),
  ]);
  return restored;
}

export async function getAiStats(db: D1Database): Promise<{
  mode: AiMode;
  counts: Record<AiJobStatus, number>;
  latestCompleted: { id: number; kind: AiJobKind; target_day: string | null; status: AiJobStatus; completed_at: string | null } | null;
}> {
  const [mode, rows, latest] = await Promise.all([
    getAiMode(db),
    db.prepare("SELECT status, COUNT(*) AS n FROM ai_jobs GROUP BY status").all<{ status: AiJobStatus; n: number }>(),
    db
      .prepare(
        `SELECT id, kind, target_day, status, completed_at
         FROM ai_jobs
         WHERE completed_at IS NOT NULL
         ORDER BY completed_at DESC, id DESC
         LIMIT 1`,
      )
      .first<{ id: number; kind: AiJobKind; target_day: string | null; status: AiJobStatus; completed_at: string | null }>(),
  ]);
  const counts: Record<AiJobStatus, number> = {
    pending: 0,
    claimed: 0,
    done: 0,
    skipped: 0,
    dry_run: 0,
    failed: 0,
  };
  for (const r of rows.results) {
    if (r.status in counts) counts[r.status] = r.n;
  }
  return { mode, counts, latestCompleted: latest ?? null };
}

export interface EnqueueJobInput {
  eventKey: string;
  kind: AiJobKind;
  targetDay?: string | null;
  chatId: number;
  threadId?: number | null;
  replyToMessageId?: number | null;
  placeholderMessageId?: number | null;
  requestedBy?: number | null;
  promptText?: string | null;
  context?: Record<string, unknown> | null;
  nowIso: string;
}

export async function enqueueAiJob(
  db: D1Database,
  job: EnqueueJobInput,
): Promise<{ enqueued: boolean; id: number | null; mode: AiMode }> {
  const mode = await getAiMode(db);
  if (mode === "off") return { enqueued: false, id: null, mode };
  const res = await db
    .prepare(
      `INSERT INTO ai_jobs (
        event_key, kind, status, target_day, chat_id, thread_id,
        reply_to_message_id, placeholder_message_id, requested_by,
        prompt_text, context_json, created_at
      ) VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(event_key) DO NOTHING`,
    )
    .bind(
      job.eventKey,
      job.kind,
      job.targetDay ?? null,
      job.chatId,
      job.threadId ?? null,
      job.replyToMessageId ?? null,
      job.placeholderMessageId ?? null,
      job.requestedBy ?? null,
      job.promptText ?? null,
      job.context ? JSON.stringify(job.context) : null,
      job.nowIso,
    )
    .run();
  const enqueued = res.meta.changes > 0;
  return { enqueued, id: enqueued ? Number(res.meta.last_row_id) || null : null, mode };
}

export async function checkAnalystCooldown(
  db: D1Database,
  chatId: number,
  now: Date,
  cooldownMs = 60_000,
): Promise<{ allowed: boolean; waitSec: number; activeJob: boolean }> {
  const staleCutoffIso = new Date(now.getTime() - CLAIM_TIMEOUT_MS).toISOString();
  const active = await db
    .prepare(
      `SELECT id FROM ai_jobs
       WHERE kind = 'analyst_query' AND chat_id = ?
         AND status IN ('pending', 'claimed')
         AND created_at >= ?
       LIMIT 1`,
    )
    .bind(chatId, staleCutoffIso)
    .first<{ id: number }>();
  if (active) {
    return { allowed: false, waitSec: 30, activeJob: true };
  }
  const latest = await db
    .prepare(
      `SELECT created_at FROM ai_jobs
       WHERE kind = 'analyst_query' AND chat_id = ?
       ORDER BY id DESC LIMIT 1`,
    )
    .bind(chatId)
    .first<{ created_at: string }>();
  if (latest?.created_at) {
    const elapsedMs = now.getTime() - Date.parse(latest.created_at);
    if (Number.isFinite(elapsedMs) && elapsedMs >= 0 && elapsedMs < cooldownMs) {
      return { allowed: false, waitSec: Math.ceil((cooldownMs - elapsedMs) / 1000), activeJob: false };
    }
  }
  return { allowed: true, waitSec: 0, activeJob: false };
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Checks whether a Telegram message explicitly mentions `@<botUsername>`.
 * Returns the remaining message text with the mention(s) removed, or `null` if the bot was not mentioned.
 * Never inspects `reply_to_message`.
 */
export function parseBotMention(msg: Message, botUsername: string | null): string | null {
  if (!botUsername || !msg.text) return null;
  const target = `@${botUsername.toLowerCase()}`;
  const text = msg.text;

  let mentioned = false;
  if (Array.isArray(msg.entities)) {
    for (const ent of msg.entities) {
      if (ent.type !== "mention") continue;
      const slice = text.slice(ent.offset, ent.offset + ent.length).toLowerCase();
      if (slice === target) {
        mentioned = true;
        break;
      }
    }
  }

  const mentionRe = new RegExp(`(?:^|[^\\w])@${escapeRegex(botUsername)}(?=$|[^\\w])`, "i");
  if (!mentioned && mentionRe.test(text)) {
    mentioned = true;
  }
  if (!mentioned) return null;

  const stripRe = new RegExp(`@${escapeRegex(botUsername)}(?=$|[^\\w])`, "gi");
  return text.replace(stripRe, " ").replace(/\s+/g, " ").trim();
}

function stripAllTags(input: string): string {
  return input.replace(/<\/?[A-Za-z][A-Za-z0-9]*\b[^>]*>/g, "");
}

function hasBalancedAllowedTags(input: string): boolean {
  const stack: string[] = [];
  const tagRe = /<(\/?)([A-Za-z][A-Za-z0-9]*)(?:\s[^>]*)?>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(input)) !== null) {
    const isClose = m[1] === "/";
    const tag = m[2]!.toLowerCase();
    if (!ALLOWED_HTML_TAGS.has(tag)) return false;
    if (isClose) {
      const top = stack.pop();
      if (top !== tag) return false;
    } else {
      stack.push(tag);
    }
  }
  return stack.length === 0;
}

/**
 * Ensures AI output is safe Telegram HTML and fits within `maxLen` without severing tags.
 * Keeps balanced allowed formatting tags (`b`, `i`, `u`, `s`, `code`, `pre`, `blockquote`);
 * escapes disallowed tags or falls back to escaped plain text if tags are unbalanced.
 */
export function sanitizeAiHtml(raw: string, maxLen: number): string {
  const normalized = (raw ?? "").replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";

  // Convert any disallowed HTML tags to escaped text while preserving allowed tags.
  let cleaned = normalized.replace(/<(\/?)([A-Za-z][A-Za-z0-9]*)([^>]*)>/g, (full, slash: string, tag: string) => {
    const lower = tag.toLowerCase();
    if (!ALLOWED_HTML_TAGS.has(lower)) return escapeHtml(full);
    return slash ? `</${lower}>` : `<${lower}>`;
  });

  // Escape stray '<' that aren't part of an allowed tag.
  cleaned = cleaned.replace(/<(?!\/?(?:b|i|u|s|code|pre|blockquote)>)/gi, "&lt;");

  if (!hasBalancedAllowedTags(cleaned)) {
    cleaned = escapeHtml(stripAllTags(normalized));
  }

  if (cleaned.length <= maxLen) return cleaned;

  const lines = cleaned.split("\n");
  const out: string[] = [];
  let len = 0;
  for (const line of lines) {
    if (len + line.length + 1 > maxLen - 2) {
      if (out.length === 0) {
        const plain = escapeHtml(stripAllTags(cleaned)).slice(0, Math.max(1, maxLen - 1)).trimEnd();
        return `${plain}…`;
      }
      out.push("…");
      break;
    }
    out.push(line);
    len += line.length + 1;
  }
  const joined = out.join("\n");
  if (!hasBalancedAllowedTags(joined)) {
    const plain = escapeHtml(stripAllTags(joined)).slice(0, Math.max(1, maxLen - 1)).trimEnd();
    return `${plain}…`;
  }
  return joined;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function authorize(request: Request, secret: string | undefined): Response | null {
  if (!secret) {
    return Response.json({ ok: false, error: "AI_API_SECRET is not configured" }, { status: 503 });
  }
  const header = request.headers.get("Authorization") ?? "";
  const prefix = "Bearer ";
  if (!header.startsWith(prefix)) {
    return Response.json({ ok: false, error: "forbidden" }, { status: 403 });
  }
  const token = header.slice(prefix.length).trim();
  if (!timingSafeEqual(token, secret)) {
    return Response.json({ ok: false, error: "forbidden" }, { status: 403 });
  }
  return null;
}

async function editPlaceholder(
  ctx: Ctx,
  job: AiJobRow,
  text: string,
): Promise<{ sent: boolean; messageId: number | null }> {
  if (!job.placeholder_message_id) return { sent: false, messageId: null };
  try {
    await ctx.tg.call("editMessageText", {
      chat_id: job.chat_id,
      message_id: job.placeholder_message_id,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
    return { sent: true, messageId: job.placeholder_message_id };
  } catch (err) {
    if (isMessageGone(err)) return { sent: false, messageId: null };
    console.warn("editPlaceholder failed", err instanceof Error ? err.message : err);
    return { sent: false, messageId: null };
  }
}

async function expireStaleClaims(ctx: Ctx): Promise<number> {
  const cutoffIso = new Date(ctx.now.getTime() - CLAIM_TIMEOUT_MS).toISOString();
  const nowIso = ctx.now.toISOString();
  const { results: stale } = await ctx.db
    .prepare("SELECT * FROM ai_jobs WHERE status = 'claimed' AND claimed_at < ?")
    .bind(cutoffIso)
    .all<AiJobRow>();
  if (stale.length === 0) return 0;

  await ctx.db
    .prepare(
      `UPDATE ai_jobs
       SET status = 'failed', completed_at = ?, error_text = 'claim timeout (>5m)'
       WHERE status = 'claimed' AND claimed_at < ?`,
    )
    .bind(nowIso, cutoffIso)
    .run();

  for (const job of stale) {
    if (job.placeholder_message_id) {
      await editPlaceholder(ctx, job, "⏳ Analyysi aikakatkaistiin, yritä hetken päästä uudelleen.");
    }
  }
  return stale.length;
}

async function buildSnapshot(ctx: Ctx): Promise<Record<string, unknown>> {
  const db = ctx.db;
  // All queries strictly read-only, excluding settings, secrets, raw chat texts,
  // and any unfinalized / open contest rows (spoiler guard).
  const batch = await db.batch([
    db.prepare("SELECT id, COALESCE(display_name, first_name) AS name, created_at FROM players ORDER BY created_at, id"),
    db.prepare("SELECT day, finalized_at FROM days WHERE finalized_at IS NOT NULL ORDER BY day"),
    db.prepare(
      `SELECT r.player_id, r.game, r.day, r.puzzle, r.score, r.max_score, r.submitted_at, r.rounds_json
       FROM results r
       JOIN days d ON d.day = r.day
       WHERE d.finalized_at IS NOT NULL
       ORDER BY r.day, r.game, r.player_id`,
    ),
    db.prepare("SELECT day, category, player_id, rank, value FROM placements ORDER BY day, category, rank"),
    db.prepare("SELECT id, giver_id, receiver_id, amount, created_at FROM anime_points ORDER BY id"),
    db.prepare("SELECT id, name, added_by, added_at, used_on FROM imitation_suggestions ORDER BY id"),
    db.prepare("SELECT day, suggestion_id, vote_opened_at, closed_at FROM imitation_days WHERE closed_at IS NOT NULL ORDER BY day"),
    db.prepare(
      `SELECT e.day, e.player_id, e.submitted_at
       FROM imitation_entries e
       JOIN imitation_days d ON d.day = e.day
       WHERE d.closed_at IS NOT NULL
       ORDER BY e.day, e.player_id`,
    ),
    db.prepare(
      `SELECT v.day, v.voter_id, v.first_id, v.second_id, v.updated_at
       FROM imitation_votes v
       JOIN imitation_days d ON d.day = v.day
       WHERE d.closed_at IS NOT NULL
       ORDER BY v.day, v.voter_id`,
    ),
    db.prepare("SELECT id, name, strength, str, dex, con, int, wis, cha, retired_at, added_by, added_at FROM matto_characters ORDER BY id"),
    db.prepare(
      `SELECT id, text, kind, win_stat, lose_stat, season_tag, added_by, added_at
       FROM matto_themes
       WHERE id NOT IN (SELECT theme_id FROM matto_days WHERE closed_at IS NULL)
       ORDER BY id`,
    ),
    db.prepare("SELECT day, theme_id, started_by, vote_opened_at, closed_at FROM matto_days WHERE closed_at IS NOT NULL ORDER BY day"),
    db.prepare(
      `SELECT o.day, o.player_id, o.position, o.character_id, o.decision, o.decided_at
       FROM matto_offers o
       JOIN matto_days d ON d.day = o.day
       WHERE d.closed_at IS NOT NULL
       ORDER BY o.day, o.player_id, o.position`,
    ),
    db.prepare(
      `SELECT t.day, t.player_id, t.label, t.completed_at
       FROM matto_teams t
       JOIN matto_days d ON d.day = t.day
       WHERE d.closed_at IS NOT NULL
       ORDER BY t.day, t.player_id`,
    ),
    db.prepare(
      `SELECT m.id, m.day, m.sort_order, m.team_a, m.team_b
       FROM matto_matchups m
       JOIN matto_days d ON d.day = m.day
       WHERE d.closed_at IS NOT NULL
       ORDER BY m.id`,
    ),
    db.prepare(
      `SELECT v.matchup_id, v.voter_id, v.choice, v.updated_at
       FROM matto_votes v
       JOIN matto_matchups m ON m.id = v.matchup_id
       JOIN matto_days d ON d.day = m.day
       WHERE d.closed_at IS NOT NULL
       ORDER BY v.matchup_id, v.voter_id`,
    ),
    db.prepare(
      `SELECT day, character_id, stat, delta
       FROM matto_stat_changes
       WHERE day IN (SELECT day FROM matto_days WHERE closed_at IS NOT NULL)
       ORDER BY day, character_id`,
    ),
    db.prepare("SELECT player_id, character_id, day, removed_at FROM matto_removed_characters ORDER BY removed_at"),
    db.prepare("SELECT id, character_id, day, status, resolved_at FROM matto_removal_polls ORDER BY id"),
    db.prepare("SELECT poll_id, voter_id, choice, updated_at FROM matto_removal_votes ORDER BY poll_id, voter_id"),
  ]);

  const tableNames = [
    "players",
    "days",
    "results",
    "placements",
    "anime_points",
    "imitation_suggestions",
    "imitation_days",
    "imitation_entries",
    "imitation_votes",
    "matto_characters",
    "matto_themes",
    "matto_days",
    "matto_offers",
    "matto_teams",
    "matto_matchups",
    "matto_votes",
    "matto_stat_changes",
    "matto_removed_characters",
    "matto_removal_polls",
    "matto_removal_votes",
  ] as const;

  const tables: Record<string, unknown[]> = {};
  for (let i = 0; i < tableNames.length; i++) {
    tables[tableNames[i]!] = batch[i]?.results ?? [];
  }

  return {
    generated_at: ctx.now.toISOString(),
    timezone: ctx.timeZone,
    tables,
  };
}

export async function handleAiRequest(request: Request, env: Env, ctx: Ctx): Promise<Response> {
  const denied = authorize(request, env.AI_API_SECRET);
  if (denied) return denied;

  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/ai/status" && request.method === "GET") {
    const [stats, ownerId, customPrompt] = await Promise.all([
      getAiStats(ctx.db),
      getAiPrivateOwnerId(ctx.db),
      getCustomPrompt(ctx.db),
    ]);
    return Response.json({
      ok: true,
      ai_mode: stats.mode,
      ai_private_owner_id: ownerId,
      has_custom_prompt: Boolean(customPrompt),
      now_iso: ctx.now.toISOString(),
      counts: stats.counts,
      latest_completed: stats.latestCompleted,
    });
  }

  if (path === "/ai/mode" && request.method === "POST") {
    let body: { mode?: string };
    try {
      body = await request.json();
    } catch {
      return Response.json({ ok: false, error: "invalid json" }, { status: 400 });
    }
    const nextMode = String(body.mode ?? "").trim().toLowerCase();
    if (!(VALID_MODES as readonly string[]).includes(nextMode)) {
      return Response.json({ ok: false, error: `mode must be one of: ${VALID_MODES.join(", ")}` }, { status: 400 });
    }
    await setAiMode(ctx.db, nextMode as AiMode);
    return Response.json({ ok: true, ai_mode: nextMode });
  }

  if (path === "/ai/jobs/next" && request.method === "GET") {
    const expiredCount = await expireStaleClaims(ctx);
    const aiMode = await getAiMode(ctx.db);
    const candidate = await ctx.db
      .prepare("SELECT id FROM ai_jobs WHERE status = 'pending' ORDER BY id ASC LIMIT 1")
      .first<{ id: number }>();
    if (!candidate) {
      return Response.json({ ok: true, job: null, ai_mode: aiMode, expired_count: expiredCount });
    }
    const claimedAt = ctx.now.toISOString();
    const res = await ctx.db
      .prepare("UPDATE ai_jobs SET status = 'claimed', claimed_at = ? WHERE id = ? AND status = 'pending'")
      .bind(claimedAt, candidate.id)
      .run();
    if (res.meta.changes === 0) {
      return Response.json({ ok: true, job: null, ai_mode: aiMode, expired_count: expiredCount });
    }
    const job = await ctx.db.prepare("SELECT * FROM ai_jobs WHERE id = ?").bind(candidate.id).first<AiJobRow>();
    return Response.json({ ok: true, job: job ?? null, ai_mode: aiMode, expired_count: expiredCount });
  }

  if (path === "/ai/snapshot" && request.method === "GET") {
    const snapshot = await buildSnapshot(ctx);
    return new Response(JSON.stringify(snapshot), {
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }

  const jobMatch = /^\/ai\/jobs\/(\d+)$/.exec(path);
  if (jobMatch && request.method === "GET") {
    const id = Number(jobMatch[1]);
    const job = await ctx.db.prepare("SELECT * FROM ai_jobs WHERE id = ?").bind(id).first<AiJobRow>();
    if (!job) return Response.json({ ok: false, error: "job not found" }, { status: 404 });
    const [aiMode, customPrompt, recent] = await Promise.all([
      getAiMode(ctx.db),
      getCustomPrompt(ctx.db),
      ctx.db
        .prepare(
          `SELECT id, kind, target_day, status, completed_at, response_text
           FROM ai_jobs
           WHERE status IN ('done', 'dry_run') AND id != ?
           ORDER BY completed_at DESC, id DESC
           LIMIT 5`,
        )
        .bind(id)
        .all<{ id: number; kind: AiJobKind; target_day: string | null; status: AiJobStatus; completed_at: string | null; response_text: string | null }>(),
    ]);
    const effectiveCustomPrompt: CustomPromptEntry = customPrompt
      ? {
          ...customPrompt,
          text: `${FORMAT_RULES_PROMPT}\n\nRyhmän /persoona-ohje:\n${customPrompt.text}`,
        }
      : {
          text: DEFAULT_STYLE_AND_FORMAT_PROMPT,
          updatedById: 0,
          updatedByName: "system",
          updatedAt: ctx.now.toISOString(),
        };
    return Response.json({
      ok: true,
      job,
      ai_mode: aiMode,
      custom_prompt: effectiveCustomPrompt,
      format_rules: FORMAT_RULES_PROMPT,
      recent_comments: recent.results,
    });
  }

  const completeMatch = /^\/ai\/jobs\/(\d+)\/complete$/.exec(path);
  if (completeMatch && request.method === "POST") {
    const id = Number(completeMatch[1]);
    let body: { action?: string; html?: string; summary_fi?: string; error_text?: string };
    try {
      body = await request.json();
    } catch {
      return Response.json({ ok: false, error: "invalid json" }, { status: 400 });
    }
    const action = String(body.action ?? "").trim().toLowerCase();
    if (!["post", "skip", "dry_run", "fail"].includes(action)) {
      return Response.json({ ok: false, error: "invalid action" }, { status: 400 });
    }

    const job = await ctx.db.prepare("SELECT * FROM ai_jobs WHERE id = ?").bind(id).first<AiJobRow>();
    if (!job) return Response.json({ ok: false, error: "job not found" }, { status: 404 });
    if (["done", "skipped", "dry_run", "failed"].includes(job.status)) {
      return Response.json({ ok: true, already_final: true, status: job.status });
    }

    const aiMode = await getAiMode(ctx.db);
    const nowIso = ctx.now.toISOString();
    const maxLen = job.kind === "analyst_query" ? 3500 : 1500;
    const sanitizedHtml = typeof body.html === "string" ? sanitizeAiHtml(body.html, maxLen) : "";
    const effectiveAction = action === "post" && aiMode !== "live" ? "dry_run" : action;

    if (effectiveAction === "post") {
      if (!sanitizedHtml) {
        return Response.json({ ok: false, error: "html is required for post action" }, { status: 400 });
      }
      let sentMessageId: number | null = null;
      if (job.placeholder_message_id) {
        const edited = await editPlaceholder(ctx, job, sanitizedHtml);
        if (edited.sent) {
          sentMessageId = edited.messageId;
        }
      }
      if (sentMessageId === null) {
        const settings = await getSettings(ctx.db);
        const replyTo = job.reply_to_message_id
          ? ({ message_id: job.reply_to_message_id } as Message)
          : undefined;
        const sentMsg =
          job.chat_id === settings.groupChatId
            ? await sendToGroup(ctx, settings, sanitizedHtml, { replyTo })
            : await send(ctx, job.chat_id, sanitizedHtml, { replyTo, threadId: job.thread_id });
        sentMessageId = sentMsg.message_id;
      }
      await ctx.db
        .prepare(
          `UPDATE ai_jobs
           SET status = 'done', response_text = ?, sent_message_id = ?, completed_at = ?, error_text = NULL
           WHERE id = ?`,
        )
        .bind(sanitizedHtml, sentMessageId, nowIso, id)
        .run();
      return Response.json({ ok: true, status: "done", sent_message_id: sentMessageId });
    }

    if (effectiveAction === "dry_run") {
      if (job.placeholder_message_id) {
        await editPlaceholder(
          ctx,
          job,
          "🧪 Dry-run-tila: analyysi generoitiin ja lokitettiin, mutta julkaisu on vielä pois päältä.",
        );
      }
      await ctx.db
        .prepare(
          `UPDATE ai_jobs
           SET status = 'dry_run', response_text = ?, completed_at = ?, error_text = ?
           WHERE id = ?`,
        )
        .bind(sanitizedHtml || null, nowIso, action === "post" ? "downgraded to dry_run (ai_mode != live)" : null, id)
        .run();
      return Response.json({ ok: true, status: "dry_run", downgraded: action === "post" });
    }

    // skip or fail
    const finalStatus: AiJobStatus = effectiveAction === "skip" ? "skipped" : "failed";
    const errText = body.error_text || body.summary_fi || null;
    if (job.placeholder_message_id) {
      await tryCall(ctx, "editMessageText", {
        chat_id: job.chat_id,
        message_id: job.placeholder_message_id,
        text: "En pystynyt tekemään analyysiä tällä kertaa.",
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
      });
    }
    await ctx.db
      .prepare(
        `UPDATE ai_jobs
         SET status = ?, error_text = ?, completed_at = ?
         WHERE id = ?`,
      )
      .bind(finalStatus, errText ? String(errText).slice(0, 500) : null, nowIso, id)
      .run();
    return Response.json({ ok: true, status: finalStatus });
  }

  return Response.json({ ok: false, error: "not found" }, { status: 404 });
}
