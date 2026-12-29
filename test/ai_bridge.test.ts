import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  handleAiRequest,
  parseBotMention,
  sanitizeAiHtml,
  setAiMode,
  setAiPrivateOwnerId,
  type AiJobRow,
} from "../src/ai_bridge";
import { finalizeDay, handleUpdate } from "../src/bot";
import { setSetting } from "../src/db";
import { leagueTick } from "../src/league";
import type { Env } from "../src/index";
import {
  BOT_ID,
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
  krillionShare,
  makeCtx,
  resetDb,
  sizeItUpShare,
} from "./helpers";

const AI_SECRET = "test-ai-secret-0123456789";

function makeEnv(): Env {
  return {
    DB: env.DB,
    TELEGRAM_BOT_TOKEN: "test-token",
    WEBHOOK_SECRET: "test-secret-0123456789",
    AI_API_SECRET: AI_SECRET,
    TIMEZONE: "Europe/Helsinki",
    CLOSE_TIME: "00:00",
  };
}

function aiReq(path: string, init: RequestInit = {}, secret = AI_SECRET): Request {
  const headers = new Headers(init.headers);
  if (secret) headers.set("Authorization", `Bearer ${secret}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return new Request(`https://daily-games-bot.workers.dev${path}`, { ...init, headers });
}

async function setupGroup(tg: FakeTelegram): Promise<void> {
  await setSetting(env.DB, "group_chat_id", GROUP);
  await setSetting(env.DB, "bot_id", BOT_ID);
  await setSetting(env.DB, "bot_username", BOT_USERNAME);
  tg.clear();
}

describe("ai_bridge", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("enforces Bearer token authentication on /ai/* routes", async () => {
    const tg = new FakeTelegram();
    const ctx = makeCtx(tg, "2026-12-27T12:00:00Z");
    const e = makeEnv();

    const noAuth = await handleAiRequest(aiReq("/ai/status", {}, ""), e, ctx);
    expect(noAuth.status).toBe(403);

    const badAuth = await handleAiRequest(aiReq("/ai/status", {}, "wrong-secret"), e, ctx);
    expect(badAuth.status).toBe(403);

    const ok = await handleAiRequest(aiReq("/ai/status"), e, ctx);
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { ok: boolean; ai_mode: string };
    expect(body.ok).toBe(true);
    expect(body.ai_mode).toBe("dry_run");
  });

  it("enforces strict spoiler guard and excludes secrets/chat history in /ai/snapshot", async () => {
    const tg = new FakeTelegram();
    await setupGroup(tg);
    await setSetting(env.DB, "secret_token_should_not_leak", "super-secret");

    // Seed players
    await env.DB.batch([
      env.DB.prepare("INSERT INTO players (id, first_name, display_name, created_at) VALUES (101, 'Anna', 'Anni', '2026-12-01T00:00:00Z')"),
      env.DB.prepare("INSERT INTO players (id, first_name, created_at) VALUES (102, 'Ben', '2026-12-01T00:00:00Z')"),
      // Finalized day + result
      env.DB.prepare("INSERT INTO days (day, finalized_at) VALUES ('2026-12-26', '2026-12-26T22:00:00Z')"),
      env.DB.prepare(
        "INSERT INTO results (player_id, game, day, puzzle, score, max_score, submitted_at, rounds_json, raw_text) VALUES (101, 'eraly', '2026-12-26', 72, 500, 700, '2026-12-26T10:00:00Z', '[\"🟨\",\"🟦\"]', 'RAW_SECRET_TEXT')",
      ),
      // Open day + result (MUST NOT LEAK)
      env.DB.prepare("INSERT INTO days (day, finalized_at) VALUES ('2026-12-27', NULL)"),
      env.DB.prepare(
        "INSERT INTO results (player_id, game, day, puzzle, score, max_score, submitted_at) VALUES (102, 'eraly', '2026-12-27', 73, 650, 700, '2026-12-27T10:00:00Z')",
      ),
      // Anime points (MUST BE INCLUDED)
      env.DB.prepare("INSERT INTO anime_points (giver_id, receiver_id, amount, created_at) VALUES (101, 102, 2, '2026-12-27T09:00:00Z')"),
      // Closed & open imitation days
      env.DB.prepare("INSERT INTO imitation_suggestions (id, name, name_key, added_by, added_at, used_on) VALUES (1, 'Kimi', 'kimi', 101, '2026-12-20T00:00:00Z', '2026-12-25')"),
      env.DB.prepare("INSERT INTO imitation_suggestions (id, name, name_key, added_by, added_at, used_on) VALUES (2, 'Salainen', 'salainen', 101, '2026-12-20T00:00:00Z', '2026-12-27')"),
      env.DB.prepare("INSERT INTO imitation_days (day, suggestion_id, vote_opened_at, closed_at) VALUES ('2026-12-25', 1, '2026-12-25T15:00:00Z', '2026-12-25T20:00:00Z')"),
      env.DB.prepare("INSERT INTO imitation_days (day, suggestion_id, vote_opened_at, closed_at) VALUES ('2026-12-27', 2, '2026-12-27T15:00:00Z', NULL)"),
      env.DB.prepare("INSERT INTO imitation_entries (day, player_id, message_id, submitted_at) VALUES ('2026-12-25', 101, 777, '2026-12-25T12:00:00Z')"),
      env.DB.prepare("INSERT INTO imitation_entries (day, player_id, message_id, submitted_at) VALUES ('2026-12-27', 102, 888, '2026-12-27T12:00:00Z')"),
      // Pick two existing matto themes for open vs closed day
      env.DB.prepare("INSERT INTO matto_themes (id, text, text_key, kind, added_by, added_at) VALUES (999901, 'Suljettu teema', 'suljettu teema', 'funny', 101, '2026-12-01T00:00:00Z')"),
      env.DB.prepare("INSERT INTO matto_themes (id, text, text_key, kind, added_by, added_at) VALUES (999902, 'Salainen aktiivinen teema', 'salainen aktiivinen teema', 'funny', 101, '2026-12-01T00:00:00Z')"),
      env.DB.prepare("INSERT INTO matto_days (day, theme_id, started_by, vote_opened_at, closed_at) VALUES ('2026-12-25', 999901, 101, '2026-12-25T15:00:00Z', '2026-12-25T20:00:00Z')"),
      env.DB.prepare("INSERT INTO matto_days (day, theme_id, started_by, vote_opened_at, closed_at) VALUES ('2026-12-27', 999902, 101, NULL, NULL)"),
    ]);

    const res = await handleAiRequest(aiReq("/ai/snapshot"), makeEnv(), makeCtx(tg, "2026-12-27T12:00:00Z"));
    expect(res.status).toBe(200);
    const snap = (await res.json()) as { tables: Record<string, Record<string, unknown>[]> };

    // Clean up custom test themes
    await env.DB.batch([
      env.DB.prepare("DELETE FROM matto_days"),
      env.DB.prepare("DELETE FROM matto_themes WHERE id IN (999901, 999902)"),
    ]);

    expect(snap.tables).not.toHaveProperty("settings");
    expect(snap.tables.players?.map((p) => p.name)).toEqual(["Anni", "Ben"]);

    // Finalized result present without raw_text; open day excluded
    expect(snap.tables.results).toHaveLength(1);
    expect(snap.tables.results?.[0]?.day).toBe("2026-12-26");
    expect(snap.tables.results?.[0]).not.toHaveProperty("raw_text");

    // Anime points present
    expect(snap.tables.anime_points).toHaveLength(1);
    expect(snap.tables.anime_points?.[0]?.amount).toBe(2);

    // Imitation open day excluded, message_id omitted
    expect(snap.tables.imitation_days?.map((d) => d.day)).toEqual(["2026-12-25"]);
    expect(snap.tables.imitation_entries).toHaveLength(1);
    expect(snap.tables.imitation_entries?.[0]).not.toHaveProperty("message_id");

    // Matto open day and its secret active theme excluded; catalog characters included
    expect(snap.tables.matto_days?.map((d) => d.day)).toEqual(["2026-12-25"]);
    const themeIds = snap.tables.matto_themes?.map((t) => t.id) ?? [];
    expect(themeIds).toContain(999901);
    expect(themeIds).not.toContain(999902);
    expect((snap.tables.matto_characters ?? []).length).toBeGreaterThan(100);
    expect(JSON.stringify(snap)).not.toContain("super-secret");
    expect(JSON.stringify(snap)).not.toContain("RAW_SECRET_TEXT");
  });

  it("summons the analyst in group chat ONLY on explicit @mention or /analyysi", async () => {
    const tg = new FakeTelegram();
    await setupGroup(tg);
    const t0 = "2026-12-27T12:00:00Z";

    // Ordinary message: ignored completely
    await handleUpdate(makeCtx(tg, t0), inGroup(anna, "Hyvää huomenta kaikille!"));
    let rows = await env.DB.prepare("SELECT * FROM ai_jobs").all<AiJobRow>();
    expect(rows.results).toHaveLength(0);

    // Reply to bot message WITHOUT @mention: ignored completely
    const replyUpdate = inGroup(ben, "Mitä mieltä oot tästä?");
    replyUpdate.message!.reply_to_message = {
      message_id: 42,
      chat: { id: GROUP, type: "supergroup" },
      from: { id: BOT_ID, is_bot: true, first_name: "Podium", username: BOT_USERNAME },
      text: "Vanha tulosviesti",
    };
    await handleUpdate(makeCtx(tg, t0), replyUpdate);
    rows = await env.DB.prepare("SELECT * FROM ai_jobs").all<AiJobRow>();
    expect(rows.results).toHaveLength(0);

    // Explicit @mention: creates analyst_query with stripped question
    const mentionUpdate = inGroup(chris, `@${BOT_USERNAME} kuka johtaa animepisteitä?`);
    mentionUpdate.message!.entities = [{ type: "mention", offset: 0, length: BOT_USERNAME.length + 1 }];
    await handleUpdate(makeCtx(tg, t0), mentionUpdate);
    rows = await env.DB.prepare("SELECT * FROM ai_jobs").all<AiJobRow>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]?.kind).toBe("analyst_query");
    expect(rows.results[0]?.prompt_text).toBe("kuka johtaa animepisteitä?");
    expect(rows.results[0]?.placeholder_message_id).toBeTruthy();

    // Rapid second request in group is blocked by cooldown
    await handleUpdate(makeCtx(tg, "2026-12-27T12:00:30Z"), inGroup(dan, "/analyysi vertaa pelaajia"));
    rows = await env.DB.prepare("SELECT * FROM ai_jobs").all<AiJobRow>();
    expect(rows.results).toHaveLength(1);
    expect(tg.lastTextTo(GROUP)).toContain("Analyytikko");

    // After cooldown & completion, /analyysi succeeds
    await env.DB.prepare("UPDATE ai_jobs SET status = 'done', completed_at = '2026-12-27T12:01:00Z'").run();
    await handleUpdate(makeCtx(tg, "2026-12-27T12:04:00Z"), inGroup(dan, "/analyysi vertaa pelaajia"));
    rows = await env.DB.prepare("SELECT * FROM ai_jobs ORDER BY id").all<AiJobRow>();
    expect(rows.results).toHaveLength(2);
    expect(rows.results[1]?.prompt_text).toBe("vertaa pelaajia");
  });

  it("allows DM @mention and /analyysi ONLY for the owner, while other players can still use group chat", async () => {
    const tg = new FakeTelegram();
    await setupGroup(tg);
    await setAiPrivateOwnerId(env.DB, anna.id);
    const t0 = "2026-12-27T12:00:00Z";

    // Plain DM without mention still goes to privateResults (no ai_job)
    await handleUpdate(makeCtx(tg, t0), dm(anna, "Kuka johtaa animepisteitä?"));
    let rows = await env.DB.prepare("SELECT * FROM ai_jobs").all<AiJobRow>();
    expect(rows.results).toHaveLength(0);
    expect(tg.lastTextTo(anna.id)).toContain("didn't find");

    // Non-owner (ben) is rejected in DM for BOTH @mention and /analyysi
    const benMentionDm = dm(ben, `@${BOT_USERNAME} kerro tilastot`);
    benMentionDm.message!.entities = [{ type: "mention", offset: 0, length: BOT_USERNAME.length + 1 }];
    await handleUpdate(makeCtx(tg, t0), benMentionDm);
    expect(tg.lastTextTo(ben.id)).toContain("omistajalle");
    await handleUpdate(makeCtx(tg, t0), dm(ben, "/analyysi kerro tilastot"));
    expect(tg.lastTextTo(ben.id)).toContain("omistajalle");
    rows = await env.DB.prepare("SELECT * FROM ai_jobs").all<AiJobRow>();
    expect(rows.results).toHaveLength(0);

    // Owner (anna) succeeds with explicit @mention in DM
    const mentionDm = dm(anna, `@${BOT_USERNAME} kuka johtaa animepisteitä?`);
    mentionDm.message!.entities = [{ type: "mention", offset: 0, length: BOT_USERNAME.length + 1 }];
    await handleUpdate(makeCtx(tg, t0), mentionDm);
    rows = await env.DB.prepare("SELECT * FROM ai_jobs").all<AiJobRow>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]?.kind).toBe("analyst_query");
    expect(rows.results[0]?.chat_id).toBe(anna.id);
    expect(rows.results[0]?.prompt_text).toBe("kuka johtaa animepisteitä?");
    expect(tg.lastTextTo(anna.id)).toContain("Analysoidaan pelidataa");

    // Non-owner (ben) can still use /analyysi in the group chat
    await handleUpdate(makeCtx(tg, t0), inGroup(ben, "/analyysi ryhmäkysymys"));
    rows = await env.DB.prepare("SELECT * FROM ai_jobs ORDER BY id").all<AiJobRow>();
    expect(rows.results).toHaveLength(2);
    expect(rows.results[1]?.chat_id).toBe(GROUP);
    expect(rows.results[1]?.prompt_text).toBe("ryhmäkysymys");
  });

  it("skips day_finalized auto-enqueue and enqueues league_closed idempotently, respecting ai_mode='off'", async () => {
    const tg = new FakeTelegram();
    await setupGroup(tg);
    const day = "2026-12-27"; // Sunday

    // Submit results for Anna & Ben
    await handleUpdate(makeCtx(tg, "2026-12-27T10:00:00Z"), inGroup(anna, `${eralyShare(73, 500)}\n${krillionShare(165, 300)}\n${sizeItUpShare(400)}`));
    await handleUpdate(makeCtx(tg, "2026-12-27T10:05:00Z"), inGroup(ben, `${eralyShare(73, 400)}\n${krillionShare(165, 250)}\n${sizeItUpShare(350)}`));

    // Finalize day on Sunday after close -> NO daily auto-analysis job
    const settings = { groupChatId: GROUP, groupThreadId: null, botUsername: BOT_USERNAME, botId: BOT_ID, commandMenus: null, dashboardUpdatedAt: null };
    await finalizeDay(makeCtx(tg, "2026-12-27T22:05:00Z"), settings, day);

    let jobs = await env.DB.prepare("SELECT * FROM ai_jobs ORDER BY id").all<AiJobRow>();
    expect(jobs.results).toHaveLength(0);

    // Trigger league_tick for the new week (Monday 2026-12-28) -> enqueues league_closed
    await setSetting(env.DB, "league_since", "2026-12-21");
    await leagueTick(makeCtx(tg, "2026-12-28T01:00:00Z"), settings);
    jobs = await env.DB.prepare("SELECT * FROM ai_jobs ORDER BY id").all<AiJobRow>();
    expect(jobs.results).toHaveLength(1);
    expect(jobs.results[0]?.event_key).toBe("league_closed:2026-12-21");

    // ai_mode = 'off' suppresses new jobs
    await setAiMode(env.DB, "off");
    await handleUpdate(makeCtx(tg, "2026-12-28T10:00:00Z"), inGroup(anna, "/analyysi testi"));
    jobs = await env.DB.prepare("SELECT * FROM ai_jobs ORDER BY id").all<AiJobRow>();
    expect(jobs.results).toHaveLength(1);
  });

  it("handles claim, stale claim timeout, dry_run downgrade, live publish, and idempotent complete", async () => {
    const tg = new FakeTelegram();
    await setupGroup(tg);
    const e = makeEnv();

    // Enqueue one analyst job via Telegram command
    await handleUpdate(makeCtx(tg, "2026-12-27T12:00:00Z"), inGroup(anna, "/analyysi testikysymys"));
    const placeholderId = tg.sentTo(GROUP)[0]!.result.message_id as number;
    tg.clear();

    // Claim job
    const nextRes = await handleAiRequest(aiReq("/ai/jobs/next"), e, makeCtx(tg, "2026-12-27T12:00:10Z"));
    const nextBody = (await nextRes.json()) as { job: AiJobRow };
    expect(nextBody.job.status).toBe("claimed");

    // Posting while ai_mode is still dry_run automatically downgrades to dry_run
    const compDry = await handleAiRequest(
      aiReq(`/ai/jobs/${nextBody.job.id}/complete`, {
        method: "POST",
        body: JSON.stringify({ action: "post", html: "<b>Dry test</b> 2026-12-27" }),
      }),
      e,
      makeCtx(tg, "2026-12-27T12:00:20Z"),
    );
    const compDryBody = (await compDry.json()) as { ok: boolean; status: string; downgraded: boolean };
    expect(compDryBody.status).toBe("dry_run");
    expect(compDryBody.downgraded).toBe(true);
    expect(tg.of("editMessageText")[0]?.params.text).toContain("Dry-run-tila");
    expect(tg.of("sendMessage")).toHaveLength(0);

    // Duplicate complete is idempotent
    const dup = await handleAiRequest(
      aiReq(`/ai/jobs/${nextBody.job.id}/complete`, {
        method: "POST",
        body: JSON.stringify({ action: "post", html: "ignored" }),
      }),
      e,
      makeCtx(tg, "2026-12-27T12:00:30Z"),
    );
    expect(((await dup.json()) as { already_final: boolean }).already_final).toBe(true);

    // Switch to live mode, enqueue second job, claim and complete -> edits placeholder
    await setAiMode(env.DB, "live");
    tg.clear();
    await handleUpdate(makeCtx(tg, "2026-12-27T12:05:00Z"), inGroup(ben, "/analyysi live-testi"));
    const next2 = (await (await handleAiRequest(aiReq("/ai/jobs/next"), e, makeCtx(tg, "2026-12-27T12:05:10Z"))).json()) as {
      job: AiJobRow;
    };
    const livePlaceholderId = next2.job.placeholder_message_id;
    expect(livePlaceholderId).not.toBe(placeholderId);
    tg.clear();

    const compLive = await handleAiRequest(
      aiReq(`/ai/jobs/${next2.job.id}/complete`, {
        method: "POST",
        body: JSON.stringify({ action: "post", html: "<b>Live analyysi</b> (2026-12-27)" }),
      }),
      e,
      makeCtx(tg, "2026-12-27T12:05:20Z"),
    );
    expect(((await compLive.json()) as { status: string }).status).toBe("done");
    expect(tg.of("editMessageText")[0]?.params.message_id).toBe(livePlaceholderId);
    expect(tg.of("editMessageText")[0]?.params.text).toBe("<b>Live analyysi</b> (2026-12-27)");

    // Stale claim (>5m) transitions to failed on next poll
    await env.DB.prepare(
      "INSERT INTO ai_jobs (event_key, kind, status, chat_id, created_at, claimed_at) VALUES ('stale:1', 'day_finalized', 'claimed', ?, '2026-12-27T12:00:00Z', '2026-12-27T12:00:00Z')",
    )
      .bind(GROUP)
      .run();
    const stalePoll = (await (await handleAiRequest(aiReq("/ai/jobs/next"), e, makeCtx(tg, "2026-12-27T12:10:00Z"))).json()) as {
      expired_count: number;
    };
    expect(stalePoll.expired_count).toBe(1);
    const staleRow = await env.DB.prepare("SELECT status FROM ai_jobs WHERE event_key = 'stale:1'").first<{ status: string }>();
    expect(staleRow?.status).toBe("failed");
  });

  it("parses mentions and sanitizes HTML safely", () => {
    const msg = {
      message_id: 1,
      chat: { id: GROUP, type: "supergroup" as const },
      text: "Hei @PodiumTestBot kerro tilastot",
      entities: [{ type: "mention", offset: 4, length: 14 }],
    };
    expect(parseBotMention(msg, BOT_USERNAME)).toBe("Hei kerro tilastot");
    expect(parseBotMention({ ...msg, text: "Tavallinen viesti", entities: undefined }, BOT_USERNAME)).toBeNull();
    expect(sanitizeAiHtml("<b>OK</b> <script>alert(1)</script>", 200)).toBe("<b>OK</b> &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(sanitizeAiHtml("<b>Unclosed bold", 200)).toBe("Unclosed bold");
  });

  it("supports direct group-editable AI persona (/persoona) with append, history, undo, reset, and API exposure", async () => {
    const tg = new FakeTelegram();
    await setupGroup(tg);
    const e = makeEnv();
    const t0 = "2026-12-27T12:00:00Z";

    // Empty /persoona shows default and editing instructions
    await handleUpdate(makeCtx(tg, t0), inGroup(anna, "/persoona"));
    expect(tg.lastTextTo(GROUP)).toContain("Oletuspersoona");
    expect(tg.lastTextTo(GROUP)).toContain("/persoona lisaa");

    // Without user /persoona, GET /ai/jobs/:id still delivers default sarcastic style + formatting rules,
    // while GET /ai/status reports has_custom_prompt: false
    await handleUpdate(makeCtx(tg, t0), inGroup(anna, "/analyysi oletustyyli?"));
    const defaultJobRow = await env.DB.prepare("SELECT id FROM ai_jobs ORDER BY id DESC LIMIT 1").first<{ id: number }>();
    const defaultJobResp = (await (
      await handleAiRequest(aiReq(`/ai/jobs/${defaultJobRow!.id}`), e, makeCtx(tg, t0))
    ).json()) as { custom_prompt: { text: string; updatedByName: string } | null };
    expect(defaultJobResp.custom_prompt?.text).toContain("OMALLE RIVILLEEN");
    expect(defaultJobResp.custom_prompt?.text).toContain("sarkastinen");
    expect(defaultJobResp.custom_prompt?.updatedByName).toBe("system");
    const stDefault = (await (await handleAiRequest(aiReq("/ai/status"), e, makeCtx(tg, t0))).json()) as {
      has_custom_prompt: boolean;
    };
    expect(stDefault.has_custom_prompt).toBe(false);

    // Set persona directly (any group member can do it)
    await handleUpdate(makeCtx(tg, t0), inGroup(ben, "/persoona Puhu kuin Mertaranta"));
    expect(tg.lastTextTo(GROUP)).toContain("Puhu kuin Mertaranta");

    // Append a line
    await handleUpdate(makeCtx(tg, "2026-12-27T12:01:00Z"), inGroup(chris, "/persoona lisaa Kehu aina Krillion-pelaajia"));
    expect(tg.lastTextTo(GROUP)).toContain("Puhu kuin Mertaranta\nKehu aina Krillion-pelaajia");

    // Verify GET /ai/jobs/:id exposes custom_prompt merged with formatting rules
    await handleUpdate(makeCtx(tg, "2026-12-27T12:02:00Z"), inGroup(anna, "/analyysi kuka johtaa?"));
    const jobRow = await env.DB.prepare("SELECT id FROM ai_jobs ORDER BY id DESC LIMIT 1").first<{ id: number }>();
    const jobResp = (await (
      await handleAiRequest(aiReq(`/ai/jobs/${jobRow!.id}`), e, makeCtx(tg, "2026-12-27T12:02:10Z"))
    ).json()) as { custom_prompt: { text: string; updatedByName: string } | null; format_rules?: string };
    expect(jobResp.custom_prompt?.text).toContain("Puhu kuin Mertaranta\nKehu aina Krillion-pelaajia");
    expect(jobResp.custom_prompt?.text).toContain("OMALLE RIVILLEEN");
    expect(jobResp.format_rules).toContain("MUOTOILU");
    expect(jobResp.custom_prompt?.updatedByName).toBe("Chris");

    // History shows previous version with ISO date
    await handleUpdate(makeCtx(tg, "2026-12-27T12:02:20Z"), inGroup(anna, "/persoona historia"));
    expect(tg.lastTextTo(GROUP)).toContain("2026-12-27");
    expect(tg.lastTextTo(GROUP)).toContain("Puhu kuin Mertaranta");

    // Reject too long prompt (> 1000 chars)
    await handleUpdate(makeCtx(tg, "2026-12-27T12:02:30Z"), inGroup(dan, `/prompt ${"x".repeat(1001)}`));
    expect(tg.lastTextTo(GROUP)).toContain("liian pitkä");

    // Reset & undo (/persoona palauta)
    await handleUpdate(makeCtx(tg, "2026-12-27T12:03:00Z"), inGroup(anna, "/persoona reset"));
    expect(tg.lastTextTo(GROUP)).toContain("palautettiin oletukseen");
    await handleUpdate(makeCtx(tg, "2026-12-27T12:03:10Z"), inGroup(anna, "/persoona palauta"));
    expect(tg.lastTextTo(GROUP)).toContain("Kehu aina Krillion-pelaajia");

    // Alias /prompt works too
    await handleUpdate(makeCtx(tg, "2026-12-27T12:03:20Z"), inGroup(dan, "/prompt Tiivis studioanalyysi"));
    expect(tg.lastTextTo(GROUP)).toContain("Tiivis studioanalyysi");

    // /ai/status includes has_custom_prompt: true
    const st = (await (await handleAiRequest(aiReq("/ai/status"), e, makeCtx(tg, "2026-12-27T12:03:30Z"))).json()) as {
      has_custom_prompt: boolean;
    };
    expect(st.has_custom_prompt).toBe(true);
  });
});
