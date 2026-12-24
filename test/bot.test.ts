import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { finalizeDay, handleUpdate, tick } from "../src/bot";
import { COMMAND_MENUS, GROUP_COMMANDS, PRIVATE_COMMANDS } from "../src/commands";
import { getSettings } from "../src/db";
import { TelegramError, type Update } from "../src/telegram";
import {
  BOT_USERNAME,
  FakeTelegram,
  GROUP,
  anna,
  ben,
  chris,
  clickButton,
  dan,
  dm,
  eralyShare,
  inGroup,
  krillionShare,
  makeCtx,
  resetDb,
  sizeItUpShare,
  stranger,
} from "./helpers";

// Friday 23 Oct 2026 in Helsinki (UTC+3): Eraly #8, Krillion #100.
const FRI_NOON = "2026-10-23T09:00:00Z";
const FRI_EVENING = "2026-10-23T18:00:00Z";
const FRI_2359 = "2026-10-23T20:59:30Z";
const SAT_0000 = "2026-10-23T21:00:30Z";
const SAT_0001 = "2026-10-23T21:01:30Z";

let tg: FakeTelegram;

async function linkGroup(): Promise<void> {
  await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/setup"));
  tg.clear();
}

function groupTexts(): string[] {
  return tg.sentTo(GROUP).map((c) => c.params.text as string);
}

beforeEach(async () => {
  await resetDb();
  tg = new FakeTelegram();
  // Command menus start up to date, as after any deploy that didn't change them.
  // Pin Matto's auto-day off Friday test dates so tick() doesn't start a contest mid-test.
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES ('bot_username', ?), ('bot_id', '999'), ('command_menus', ?), ('matto_week:2026-10-19', '2026-10-25')",
  )
    .bind(BOT_USERNAME, COMMAND_MENUS)
    .run();
});

describe("/setup", () => {
  it("only lets a group admin link the group", async () => {
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/setup"));
    expect(tg.lastTextTo(GROUP)).toContain("Only group admins");
    expect((await getSettings(env.DB)).groupChatId).toBeNull();

    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/setup@PodiumTestBot"));
    expect(tg.lastTextTo(GROUP)).toContain("Linked to this group");
    expect(tg.lastTextTo(GROUP)).toContain("Paste your Eraly, Krillion and Size It Up results here, or send them to @PodiumTestBot");
    expect(tg.lastTextTo(GROUP)).not.toContain("make me an admin");
    expect((await getSettings(env.DB)).groupChatId).toBe(GROUP);
  });

  it("asks to be made admin when it can't see group messages", async () => {
    tg.botIsAdmin = false;
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/setup"));
    expect(tg.lastTextTo(GROUP)).toContain("make me an admin");
  });

  it("doesn't need to be admin when privacy mode is off", async () => {
    tg.botIsAdmin = false;
    tg.botReadsAll = true;
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/setup"));
    expect(tg.lastTextTo(GROUP)).toContain("Linked to this group");
    expect(tg.lastTextTo(GROUP)).not.toContain("make me an admin");
  });

  it("refuses a second group", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/setup", -100999));
    expect(tg.lastTextTo(-100999)).toContain("already linked to another group");
    expect((await getSettings(env.DB)).groupChatId).toBe(GROUP);
  });

  it("works for an anonymous admin", async () => {
    const update = inGroup(anna, "/setup");
    update.message!.from = { id: 1087968824, is_bot: true, first_name: "Group" };
    update.message!.sender_chat = { id: GROUP, type: "supergroup" };
    await handleUpdate(makeCtx(tg, FRI_NOON), update);
    expect((await getSettings(env.DB)).groupChatId).toBe(GROUP);
  });

  it("posts into the forum topic it was run in", async () => {
    const update = inGroup(anna, "/setup");
    update.message!.is_topic_message = true;
    update.message!.message_thread_id = 42;
    await handleUpdate(makeCtx(tg, FRI_NOON), update);
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, eralyShare(8, 500)));
    expect(tg.sentTo(GROUP)[0]?.params.message_thread_id).toBe(42);
  });
});

describe("private results", () => {
  it("tells people when no group is linked", async () => {
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 500)));
    expect(tg.lastTextTo(anna.id)).toContain("not linked to a group");
  });

  it("only accepts members of the group", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(stranger, eralyShare(8, 500)));
    expect(tg.lastTextTo(stranger.id)).toContain("Only members of the group");
    expect(tg.sentTo(GROUP)).toHaveLength(0);
  });

  it("explains when a message has no result", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, "hello"));
    expect(tg.lastTextTo(anna.id)).toContain("didn't find");
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, sizeItUpShare(300, "Size It Up: Geography")));
    expect(tg.lastTextTo(anna.id)).toContain("Only the regular daily Size It Up counts");
  });

  it("answers /start and /help with usage and setup instructions", async () => {
    await linkGroup();
    for (const command of ["/start", "/help"]) {
      await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, command));
      const help = tg.lastTextTo(anna.id);
      expect(help).toContain("<b>Näin pelaat mukana</b>");
      expect(help).toContain("Palkintopallit julkaistaan keskiyöllä (Europe/Helsinki).");
      expect(help).toContain("/regressio – hajonta-analyysi");
      expect(help).toContain("<b>Käyttöönotto ryhmässä</b>");
      expect(help).not.toContain("En ole vielä yhdistetty");
    }
  });

  it("shows the closing time in /help when it isn't midnight", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON, { closeTime: "22:00" }), dm(anna, "/help"));
    expect(tg.lastTextTo(anna.id)).toContain("Palkintopallit julkaistaan klo 22:00");
  });

  it("answers /help in a group before /setup, with the setup steps", async () => {
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/help"));
    const help = tg.lastTextTo(GROUP);
    expect(help).toContain("3. Ryhmän ylläpitäjä lähettää ryhmään /setup.");
    expect(help).toContain("En ole vielä yhdistetty ryhmään");
    expect(tg.sentTo(GROUP)[0]!.params.reply_parameters).toBeDefined();

    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/help@PodiumTestBot"));
    expect(tg.lastTextTo(GROUP)).toContain("<b>Käyttöönotto ryhmässä</b>");
    expect(tg.lastTextTo(GROUP)).not.toContain("En ole vielä yhdistetty");
  });

  it("answers !help and /komennot with a list of all available commands in group and private chats", async () => {
    await linkGroup();
    for (const cmd of ["!help", "/komennot"]) {
      await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, cmd));
      const groupList = tg.lastTextTo(GROUP);
      expect(groupList).toContain("📖 <b>Käytössä olevat komennot</b>");
      expect(groupList).toContain("<code>/today</code>");
      expect(groupList).toContain("<code>/tulos");
      expect(groupList).toContain("<code>/me</code>");
      expect(groupList).toContain("<code>/leaderboard</code>");
      expect(groupList).toContain("<code>/regressio");
      expect(groupList).toContain("<code>!vote-leaderboard</code>");
      expect(groupList).toContain("<code>!vote-leaderboard finalize</code>");
      expect(groupList).toContain("<code>/haaste</code>");
      expect(groupList).toContain("<code>/ehdota Nimi</code>");
      expect(groupList).toContain("<code>/ehdotukset</code>");
      expect(groupList).toContain("<code>/aanesta</code>");
      expect(groupList).toContain("<code>/name Uusi nimi</code>");
      expect(groupList).toContain("<code>!help</code>");
      expect(groupList).toContain("<code>/help</code>");
      expect(groupList).toContain("<code>/setup</code>");
    }

    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, "!help"));
    expect(tg.lastTextTo(anna.id)).toContain("📖 <b>Käytössä olevat komennot</b>");
  });

  it("posts the dashboard link and when it was last published, in Helsinki time", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/dashboard"));
    expect(tg.lastTextTo(GROUP)).toContain("https://dailybotti-dashboard.pages.dev");
    expect(tg.lastTextTo(GROUP)).toContain("Päivitysaikaa ei ole vielä tallessa.");

    // What .github/workflows/dashboard.yml writes after a successful deploy. 22:16 UTC is 00:16 in Helsinki in winter.
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('dashboard_updated_at', '2026-11-10T22:16:05Z')").run();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/tilastot"));
    expect(tg.lastTextTo(GROUP)).toContain("Päivitetty viimeksi 2026-11-11 klo 00:16 (Europe/Helsinki).");

    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, "/dashboard"));
    expect(tg.lastTextTo(anna.id)).toContain("https://dailybotti-dashboard.pages.dev");
  });

  it("counts only the first result per game and day", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, eralyShare(8, 500)));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, eralyShare(8, 690)));
    expect(tg.lastTextTo(ben.id)).toContain("You already sent Eraly #8 (500/700). Only the first result counts.");
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, eralyShare(8, 500)));
    expect(tg.lastTextTo(ben.id)).toContain("Eraly #8 was already saved");
  });

  it("refuses puzzles from a closed day and puzzles that aren't out yet", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, eralyShare(7, 500)));
    expect(tg.lastTextTo(ben.id)).toContain("Eraly #7 is for 2026-10-22, which has already closed.");
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, krillionShare(105, 500)));
    expect(tg.lastTextTo(ben.id)).toContain("isn't out yet");
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM results").first<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  it("files tomorrow's Krillion under tomorrow when it is already out (west of New York)", async () => {
    await linkGroup();
    // 22:00 Friday in Los Angeles is already Saturday in New York, so Krillion #101 is out.
    const ctx = makeCtx(tg, "2026-10-24T05:00:00Z", { timeZone: "America/Los_Angeles" });
    await handleUpdate(ctx, dm(ben, krillionShare(101, 400)));
    expect(tg.lastTextTo(ben.id)).toContain("Krillion #101: 400/700 saved for 2026-10-24.");
    expect(tg.sentTo(GROUP)).toHaveLength(0); // Friday's board isn't touched
    const row = await env.DB.prepare("SELECT day FROM results").first<{ day: string }>();
    expect(row?.day).toBe("2026-10-24");
  });

  it("closes early when CLOSE_TIME is set", async () => {
    await linkGroup();
    const ctx = makeCtx(tg, "2026-10-23T19:30:00Z", { closeTime: "22:00" }); // 22:30 Helsinki
    await handleUpdate(ctx, dm(ben, sizeItUpShare(400)));
    expect(tg.lastTextTo(ben.id)).toContain("which has already closed");
  });
});

describe("a full day", () => {
  it("keeps a board during the day and posts podiums at midnight", async () => {
    await linkGroup();

    // Anna sends all three in one message.
    await handleUpdate(
      makeCtx(tg, FRI_NOON),
      dm(anna, [eralyShare(8, 640), krillionShare(100, 540), sizeItUpShare(402)].join("\n\n")),
    );
    const annaReply = tg.lastTextTo(anna.id);
    expect(annaReply).toContain("✅ Eraly #8: 640/700 saved.");
    expect(annaReply).toContain("✅ Krillion #100: 540/700 saved.");
    expect(annaReply).toContain("✅ Size It Up: 402/500 saved.");
    expect(annaReply).toContain("All three done for today");

    // The board appears in the group, silently, without scores.
    const board = tg.sentTo(GROUP);
    expect(board).toHaveLength(1);
    expect(board[0]!.params.disable_notification).toBe(true);
    expect(board[0]!.params.text).toContain("2026-10-23");
    expect(board[0]!.params.text).toContain("Eraly #8 · Krillion #100 · Size It Up");
    expect(board[0]!.params.text).toContain("✅✅✅ Anna");
    expect(board[0]!.params.text).toContain("@PodiumTestBot");
    expect(board[0]!.params.text).not.toContain("640");
    const boardId = (await env.DB.prepare("SELECT board_message_id AS id FROM days").first<{ id: number }>())!.id;

    // Ben plays one game; the board is edited, not reposted.
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_EVENING), dm(ben, eralyShare(8, 610)));
    expect(tg.lastTextTo(ben.id)).toContain("Still to play today: Krillion, Size It Up.");
    expect(tg.sentTo(GROUP)).toHaveLength(0);
    const edit = tg.of("editMessageText");
    expect(edit).toHaveLength(1);
    expect(edit[0]!.params.message_id).toBe(boardId);
    expect(edit[0]!.params.text).toContain("✅⬜⬜ Ben");

    // Chris ties Anna in Krillion and plays Size It Up.
    await handleUpdate(makeCtx(tg, FRI_EVENING), dm(chris, `${krillionShare(100, 540)}\n\n${sizeItUpShare(455)}`));

    // The every-minute job does nothing before midnight, and doesn't touch an up-to-date board.
    tg.clear();
    await tick(makeCtx(tg, FRI_2359));
    expect(tg.calls).toEqual([]);

    // After midnight: podiums, then the board flips to closed.
    await tick(makeCtx(tg, SAT_0000));
    const summary = tg.sentTo(GROUP);
    expect(summary).toHaveLength(1);
    expect(summary[0]!.params.disable_notification).toBeUndefined();
    const text = summary[0]!.params.text as string;
    expect(text).toContain("🏁 <b>Results · 2026-10-23</b>");
    expect(text).toContain("<b>Eraly #8</b>\n🥇 Anna · 640\n🥈 Ben · 610");
    expect(text).toContain("<b>Krillion #100</b>\n🥇 Anna · 540\n🥇 Chris · 540");
    expect(text).toContain("<b>Size It Up</b>\n🥇 Chris · 455\n🥈 Anna · 402");
    // Anna 91.4 + 77.1 + 80.4 = 249.0; Chris 77.1 + 91.0 = 168.1; Ben 87.1
    expect(text).toContain("🏆 <b>Overall</b> (out of 300)\n🥇 Anna · 249.0\n🥈 Chris · 168.1 · 2/3 games\n🥉 Ben · 87.1 · 1/3 games");
    expect(tg.of("editMessageText").at(-1)!.params.text).toContain("🔒 <b>2026-10-23</b> · closed");

    // It happens once.
    tg.clear();
    await tick(makeCtx(tg, SAT_0001));
    expect(tg.sentTo(GROUP)).toHaveLength(0);

    // Late results for Friday are refused.
    await handleUpdate(makeCtx(tg, SAT_0001), dm(ben, krillionShare(100, 600)));
    expect(tg.lastTextTo(ben.id)).toContain("which has already closed");

    // All-time standings.
    await handleUpdate(makeCtx(tg, SAT_0001), inGroup(ben, "/leaderboard"));
    const leaderboard = tg.lastTextTo(GROUP);
    expect(leaderboard).toContain("1. Anna  🥇1 🥈0 🥉0 · 249.0 · 1");
    expect(leaderboard).toContain("2. Chris  🥇0 🥈1 🥉0 · 168.1 · 1");
    // Medals from every event added up, then each event on its own. Anna and Chris share the Krillion gold.
    expect(leaderboard).toContain(
      "<b>Mitalit yhteensä</b> <i>(kaikki lajit)</i>\n1. Anna  🥇2 🥈1 🥉0 · 3 kpl\n2. Chris  🥇2 🥈0 🥉0 · 2 kpl\n3. Ben  🥇0 🥈1 🥉0 · 1 kpl",
    );
    expect(leaderboard).toContain(
      [
        "<b>Mitalit lajeittain</b>",
        "<b>Eraly</b>",
        "Anna  🥇1 🥈0 🥉0",
        "Ben  🥇0 🥈1 🥉0",
        "<b>Krillion</b>",
        "Anna  🥇1 🥈0 🥉0",
        "Chris  🥇1 🥈0 🥉0",
        "<b>Size It Up</b>",
        "Chris  🥇1 🥈0 🥉0",
        "Anna  🥇0 🥈1 🥉0",
      ].join("\n"),
    );
    expect(leaderboard).not.toContain("Imitaatio"); // events not held yet are left out

    await handleUpdate(makeCtx(tg, SAT_0001), dm(chris, "/me"));
    const me = tg.lastTextTo(chris.id);
    expect(me).toContain("📊 <b>Chris</b> · 1 day played");
    expect(me).toContain("<b>Size It Up</b>: 🥇1 🥈0 🥉0 · avg 455 · best 455 · 1 played");
    expect(me).toContain("<b>Eraly</b>: not played yet");
  });

  it("closes a day nobody played without posting anything", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/today"));
    tg.clear();
    await tick(makeCtx(tg, SAT_0000));
    expect(tg.sentTo(GROUP)).toHaveLength(0);
  });

  it("catches up on podiums missed while the bot was down, oldest first", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, "2026-10-22T09:00:00Z"), dm(anna, eralyShare(7, 300)));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 400)));
    tg.clear();
    await tick(makeCtx(tg, "2026-10-24T09:00:00Z"));
    const posted = groupTexts().filter((t) => t.startsWith("🏁"));
    expect(posted.map((t) => t.split("\n")[0])).toEqual(["🏁 <b>Results · 2026-10-22</b>", "🏁 <b>Results · 2026-10-23</b>"]);
  });

  it("retries the podium next minute if Telegram fails", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 400)));
    tg.clear();
    tg.fail("sendMessage", new TelegramError("sendMessage", 502, "Bad Gateway"));
    const finalized = () => env.DB.prepare("SELECT finalized_at AS f FROM days").first<{ f: string | null }>();
    await tick(makeCtx(tg, SAT_0000));
    expect((await finalized())?.f).toBeNull();
    await tick(makeCtx(tg, SAT_0001));
    expect((await finalized())?.f).not.toBeNull();
    // One failed attempt, then one that went through.
    expect(groupTexts().filter((t) => t.startsWith("🏁"))).toHaveLength(2);
  });

  it("posts the podium once when two closes run at the same time", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 600)));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, eralyShare(8, 300)));
    tg.clear();
    const ctx = makeCtx(tg, SAT_0000);
    const settings = await getSettings(env.DB);
    await Promise.all([finalizeDay(ctx, settings, "2026-10-23"), finalizeDay(ctx, settings, "2026-10-23")]);
    expect(groupTexts().filter((t) => t.startsWith("🏁"))).toHaveLength(1);
  });

  it("posts the podium once when the last result races the minute tick", async () => {
    await linkGroup();
    for (const p of [anna, ben, chris]) {
      await handleUpdate(makeCtx(tg, FRI_NOON), dm(p, [eralyShare(8, 500), krillionShare(100, 400), sizeItUpShare(400)].join("\n\n")));
    }
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(dan, [eralyShare(8, 500), krillionShare(100, 400)].join("\n\n")));
    tg.clear();
    await Promise.all([handleUpdate(makeCtx(tg, FRI_NOON), dm(dan, sizeItUpShare(450))), tick(makeCtx(tg, FRI_NOON))]);
    expect(groupTexts().filter((t) => t.startsWith("🏁"))).toHaveLength(1);
  });
});

describe("numbered Size It Up results", () => {
  const share = (puzzle: number, score: number) =>
    `Size It Up\n#${puzzle}\n\nScore: ${score}/500\n\n🟥🟥⬜⬜⬜ 41\n\nhttps://magnitudle.com/size-it-up`;
  const SAT_NOON = "2026-10-24T09:00:00Z";

  it("saves the number, files a number sent before under its day, and refuses older numbers", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, share(98, 285)));
    expect(tg.lastTextTo(anna.id)).toContain("✅ Size It Up #98: 285/500 saved.");
    const row = await env.DB.prepare("SELECT day, puzzle FROM results WHERE player_id = ?").bind(anna.id).first();
    expect(row).toEqual({ day: "2026-10-23", puzzle: 98 });

    // Saturday: Ben sends Friday's #98 after midnight. Anna already placed #98 on Friday, which has closed.
    await handleUpdate(makeCtx(tg, SAT_NOON), dm(ben, share(98, 400)));
    expect(tg.lastTextTo(ben.id)).toContain("⛔ Size It Up #98 is for 2026-10-23, which has already closed.");

    // An archive puzzle: older than the newest number sent before today.
    await handleUpdate(makeCtx(tg, SAT_NOON), dm(ben, share(95, 480)));
    expect(tg.lastTextTo(ben.id)).toContain("⛔ Size It Up #95 is an older puzzle (from the archive?), so it doesn't count today.");

    // Saturday's own puzzle counts for Saturday.
    await handleUpdate(makeCtx(tg, SAT_NOON), dm(ben, share(99, 310)));
    expect(tg.lastTextTo(ben.id)).toContain("✅ Size It Up #99: 310/500 saved.");
    const saved = await env.DB.prepare("SELECT day FROM results WHERE player_id = ? AND puzzle = 99").bind(ben.id).first();
    expect(saved).toEqual({ day: "2026-10-24" });
  });

  it("saves inline numbered Size It Up shares with rounds and checks archive/same-day rules", async () => {
    await linkGroup();
    const inlineShare = [
      "Size It Up #137",
      "",
      "Score: 291/500",
      "",
      "🟥🟥🟥🟥⬜\uFE0F 75",
      "⬜\uFE0F⬜\uFE0F⬜\uFE0F⬜\uFE0F⬜\uFE0F 1",
      "🟥🟥🟥🟥⬜\uFE0F 72",
      "🟥🟥🟥⬜\uFE0F⬜\uFE0F 57",
      "🟥🟥🟥🟥⬜\uFE0F 86",
    ].join("\n");
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, inlineShare));
    expect(tg.lastTextTo(anna.id)).toContain("✅ Size It Up #137: 291/500 saved.");
    const row = await env.DB.prepare("SELECT day, puzzle, rounds_json FROM results WHERE player_id = ?")
      .bind(anna.id)
      .first();
    expect(row).toEqual({ day: "2026-10-23", puzzle: 137, rounds_json: JSON.stringify([75, 1, 72, 57, 86]) });

    // Saturday: Ben sends Friday's #137 after midnight -> refused as closed.
    await handleUpdate(makeCtx(tg, SAT_NOON), dm(ben, "Size It Up #137\n\nScore: 350/500"));
    expect(tg.lastTextTo(ben.id)).toContain("⛔ Size It Up #137 is for 2026-10-23, which has already closed.");

    // Older puzzle number -> refused as archive.
    await handleUpdate(makeCtx(tg, SAT_NOON), dm(ben, "Size It Up #130\n\nScore: 410/500"));
    expect(tg.lastTextTo(ben.id)).toContain("⛔ Size It Up #130 is an older puzzle (from the archive?), so it doesn't count today.");
  });
});

describe("results posted in the group", () => {
  it("keeps the paste and confirms with a 👍 reaction, without messaging anyone", async () => {
    await linkGroup();
    const update = inGroup(chris, [eralyShare(8, 500), sizeItUpShare(400)].join("\n\n"));
    await handleUpdate(makeCtx(tg, FRI_NOON), update);
    expect(tg.of("setMessageReaction")[0]!.params).toEqual({
      chat_id: GROUP,
      message_id: update.message!.message_id,
      reaction: [{ type: "emoji", emoji: "👍" }],
    });
    expect(tg.of("deleteMessage")).toHaveLength(0);
    expect(tg.sentTo(chris.id)).toHaveLength(0);
    const groupMessages = tg.sentTo(GROUP);
    expect(groupMessages).toHaveLength(1); // only the board
    expect(groupMessages[0]!.params.text).toContain("✅⬜✅ Chris");
    const saved = await env.DB.prepare("SELECT COUNT(*) AS n FROM results WHERE player_id = ?").bind(chris.id).first<{ n: number }>();
    expect(saved?.n).toBe(2);
  });

  it("reacts again to a repeated paste of the same result", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(chris, eralyShare(8, 500)));
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(chris, eralyShare(8, 500)));
    expect(tg.of("setMessageReaction")).toHaveLength(1);
    expect(tg.of("sendMessage")).toHaveLength(0);
  });

  it("replies in the group when a result can't be counted", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(dan, krillionShare(100, 300)));
    tg.clear();
    const update = inGroup(dan, `${krillionShare(100, 650)}\n\n${eralyShare(7, 400)}\n\n${sizeItUpShare(350)}`);
    await handleUpdate(makeCtx(tg, FRI_NOON), update);
    expect(tg.of("setMessageReaction")).toHaveLength(0);
    const answer = tg.sentTo(GROUP).find((c) => c.params.reply_parameters);
    expect(answer?.params.reply_parameters).toEqual({ message_id: update.message!.message_id, allow_sending_without_reply: true });
    expect(answer?.params.text).toBe(
      [
        "✅ Size It Up: 350/500 saved.",
        "⛔ Eraly #7 is for 2026-10-22, which has already closed.",
        "ℹ️ You already sent Krillion #100 (300/700). Only the first result counts.",
      ].join("\n"),
    );
  });

  it("replies instead when reactions are turned off in the group", async () => {
    await linkGroup();
    tg.fail("setMessageReaction", new TelegramError("setMessageReaction", 400, "Bad Request: REACTION_INVALID"));
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(dan, krillionShare(100, 300)));
    expect(tg.sentTo(GROUP).some((c) => c.params.text === "✅ Krillion #100: 300/700 saved.")).toBe(true);
  });

  it("ignores ordinary chat and other groups", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "Krillion was hard today"));
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, sizeItUpShare(300, "Size It Up: Pop Culture")));
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, eralyShare(8, 500), -100555));
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/today@SomeOtherBot"));
    expect(tg.calls).toEqual([]);
  });
});

describe("board upkeep", () => {
  it("posts a new board if the old one was deleted", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 500)));
    tg.fail("editMessageText", new TelegramError("editMessageText", 400, "Bad Request: message to edit not found"));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, eralyShare(8, 400)));
    const boards = tg.sentTo(GROUP);
    expect(boards).toHaveLength(2);
    expect(boards[1]!.params.text).toContain("✅⬜⬜ Ben");
  });

  it("treats 'message is not modified' as success", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 500)));
    tg.fail(
      "editMessageText",
      new TelegramError("editMessageText", 400, "Bad Request: message is not modified: specified new message content and reply markup are exactly the same"),
    );
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, eralyShare(8, 400)));
    expect(tg.sentTo(GROUP)).toHaveLength(1);
    tg.clear();
    await tick(makeCtx(tg, FRI_EVENING));
    expect(tg.calls).toEqual([]); // stored as up to date
  });

  it("repairs a missed board update on the next minute", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 500)));
    tg.fail("editMessageText", new TelegramError("editMessageText", 429, "Too Many Requests: retry after 5"));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, eralyShare(8, 400)));
    expect(tg.lastTextTo(ben.id)).toContain("saved"); // the player still got their confirmation
    tg.clear();
    await tick(makeCtx(tg, FRI_EVENING));
    expect(tg.of("editMessageText")[0]!.params.text).toContain("✅⬜⬜ Ben");
  });

  it("/today moves the board to the bottom of the chat", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 500)));
    const first = tg.sentTo(GROUP)[0]!;
    tg.clear();
    const command = inGroup(ben, "/today");
    await handleUpdate(makeCtx(tg, FRI_NOON), command);
    const deleted = tg.of("deleteMessage").map((c) => c.params.message_id);
    expect(deleted).toContain(command.message!.message_id);
    expect(deleted).toHaveLength(2);
    expect(tg.sentTo(GROUP)).toHaveLength(1);
    expect(tg.lastTextTo(GROUP)).toBe(first.params.text);
  });

  it("follows the group when Telegram upgrades it to a supergroup", async () => {
    await linkGroup();
    const NEW_ID = -1009876543210;
    tg.fail(
      "sendMessage",
      new TelegramError("sendMessage", 400, "Bad Request: group chat was upgraded to a supergroup chat", NEW_ID),
      (p) => p.chat_id === GROUP,
    );
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 500)));
    const boardCalls = tg.of("sendMessage").filter((c) => (c.params.text as string).includes("today's board"));
    expect(boardCalls.at(-1)!.params.chat_id).toBe(NEW_ID);
    expect((await getSettings(env.DB)).groupChatId).toBe(NEW_ID);
  });

  it("follows the migration service message", async () => {
    await linkGroup();
    const update = inGroup(anna, "");
    delete update.message!.text;
    update.message!.chat = { id: GROUP, type: "group" };
    update.message!.migrate_to_chat_id = -100777;
    await handleUpdate(makeCtx(tg, FRI_NOON), update);
    expect((await getSettings(env.DB)).groupChatId).toBe(-100777);
  });
});

describe("round breakdown storage and backwards compatibility", () => {
  it("stores rounds_json and raw_text in D1 without changing any bot output, and supports json_each queries", async () => {
    await linkGroup();
    const customSizeItUp = [
      "Size It Up",
      "Overall Score 461",
      "",
      "🟥🟥🟥🟥🟥 100",
      "🟥🟥🟥🟥⬜ 98",
      "🟥🟥🟥🟥🟥 92",
      "🟥🟥🟥🟥⬜ 87",
      "🟥🟥🟥🟥🟥 84",
      "https://magnitudle.com/size-it-up",
    ].join("\n");

    await handleUpdate(
      makeCtx(tg, FRI_NOON),
      dm(anna, [eralyShare(8, 640), krillionShare(100, 540), customSizeItUp].join("\n\n")),
    );

    const rows = await env.DB.prepare("SELECT game, score, rounds_json, raw_text FROM results WHERE player_id = ? ORDER BY game")
      .bind(anna.id)
      .all<{ game: string; score: number; rounds_json: string | null; raw_text: string | null }>();

    expect(rows.results).toEqual([
      {
        game: "eraly",
        score: 640,
        rounds_json: null,
        raw_text: eralyShare(8, 640),
      },
      {
        game: "krillion",
        score: 540,
        rounds_json: JSON.stringify(["🫧", "🐟", "🦑", "🏮", "🌟", "⬛", "🤡"]),
        raw_text: krillionShare(100, 540),
      },
      {
        game: "sizeitup",
        score: 461,
        rounds_json: JSON.stringify([100, 98, 92, 87, 84]),
        raw_text: customSizeItUp,
      },
    ]);

    // Verify D1 SQLite json_each() can query individual rounds directly.
    const roundQuery = await env.DB.prepare(
      `SELECT CAST(j.key AS INTEGER) + 1 AS round_num, CAST(j.value AS INTEGER) AS round_score
       FROM results, json_each(results.rounds_json) AS j
       WHERE player_id = ? AND game = 'sizeitup'
       ORDER BY round_num`,
    )
      .bind(anna.id)
      .all<{ round_num: number; round_score: number }>();

    expect(roundQuery.results).toEqual([
      { round_num: 1, round_score: 100 },
      { round_num: 2, round_score: 98 },
      { round_num: 3, round_score: 92 },
      { round_num: 4, round_score: 87 },
      { round_num: 5, round_score: 84 },
    ]);
  });

  it("works seamlessly when legacy rows in results have NULL rounds_json and raw_text", async () => {
    await linkGroup();
    // Simulate a legacy row inserted before migration 0002 (only the original 7 columns).
    await env.DB.prepare("INSERT INTO days (day) VALUES ('2026-10-23')").run();
    await env.DB.prepare("INSERT INTO players (id, first_name, created_at) VALUES (?, 'Anna', '2026-10-23T08:00:00Z')")
      .bind(anna.id)
      .run();
    await env.DB.prepare(
      "INSERT INTO results (player_id, game, day, puzzle, score, max_score, submitted_at) VALUES (?, 'sizeitup', '2026-10-23', NULL, 410, 500, '2026-10-23T08:00:00Z')",
    )
      .bind(anna.id)
      .run();

    // New submission from Ben on the same day includes round data.
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, sizeItUpShare(450)));

    // Close the day and verify podiums & stats work with mixed legacy + new rows.
    await tick(makeCtx(tg, SAT_0000));
    const summary = tg.lastTextTo(GROUP);
    expect(summary).toContain("🥇 Ben · 450");
    expect(summary).toContain("🥈 Anna · 410");
  });
});

describe("/regressio and blowout analysis", () => {
  it("replies with regression analysis in private chat", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 700)));
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, "/regressio"));
    expect(tg.lastTextTo(anna.id)).toContain("REGRESSIOANALYYSI: Anna");
    expect(tg.lastTextTo(anna.id)).toContain("Regressoitu taso:");
  });

  it("replies with regression analysis in group chat for specified user", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 700)));
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/regressio Anna"));
    expect(tg.lastTextTo(GROUP)).toContain("REGRESSIOANALYYSI: Anna");
  });

  it("keeps another player's private scores out of /regressio until the day closes", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 700)));
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/regressio anna"));
    expect(tg.lastTextTo(GROUP)).not.toContain("700");
    expect(tg.lastTextTo(GROUP)).toContain("Ei tallennettuja pelejä");

    await tick(makeCtx(tg, SAT_0000));
    await handleUpdate(makeCtx(tg, SAT_0001), inGroup(ben, "/regressio anna"));
    expect(tg.lastTextTo(GROUP)).toContain("eraly (700/700)");
  });

  it("keeps private scores out of /regressio sent as a reply to the player", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 700)));
    const chat = inGroup(anna, "moi");
    await handleUpdate(makeCtx(tg, FRI_NOON), chat);
    tg.clear();
    const replyCommand = inGroup(ben, "/regressio");
    replyCommand.message!.reply_to_message = chat.message;
    await handleUpdate(makeCtx(tg, FRI_NOON), replyCommand);
    expect(tg.lastTextTo(GROUP)).toContain("REGRESSIOANALYYSI: Anna");
    expect(tg.lastTextTo(GROUP)).not.toContain("700");
  });

  it("analyzes the leaderboard leader directly when /regressio is run without arguments", async () => {
    await linkGroup();
    // Anna submits 3 games, closing the day makes her the leaderboard leader
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 700)));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, krillionShare(100, 500)));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, sizeItUpShare(500)));
    await tick(makeCtx(tg, SAT_0000));
    tg.clear();

    // Now Ben calls /regressio without parameters
    await handleUpdate(makeCtx(tg, SAT_0001), inGroup(ben, "/regressio"));
    expect(tg.lastTextTo(GROUP)).toContain("REGRESSIOANALYYSI: Anna");
    expect(tg.lastTextTo(GROUP)).toContain("Tulostaulukon kärjen karsinta");
  });

  it("analyzes the specific game result when /regressio is a reply to a message", async () => {
    await linkGroup();
    // Anna posts a result in the group
    const pasteUpdate = inGroup(anna, eralyShare(8, 700));
    pasteUpdate.message!.message_id = 1234;
    await handleUpdate(makeCtx(tg, FRI_NOON), pasteUpdate);
    tg.clear();

    // Ben replies to Anna's paste with /regressio
    const replyCommand = inGroup(ben, "/regressio");
    replyCommand.message!.reply_to_message = pasteUpdate.message;
    await handleUpdate(makeCtx(tg, FRI_NOON), replyCommand);

    const reply = tg.lastTextTo(GROUP);
    expect(reply).toContain("REGRESSIOANALYYSI: Anna");
    expect(reply).toContain("Viestin pelituloksen (eraly) karsinta");
    expect(reply).toContain("eraly (700/700)");
  });

  it("includes blowout analysis in daily podium when winner leads by > 20%", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 700)));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, krillionShare(100, 500)));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, sizeItUpShare(500)));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, eralyShare(8, 350)));
    tg.clear();

    await tick(makeCtx(tg, SAT_0000));
    const summary = tg.lastTextTo(GROUP);
    expect(summary).toContain("Results · 2026-10-23");
    expect(summary).toContain("TILASTOVALVONTA: Epäilyttävä ylivoima havaittu!");
    expect(summary).toContain("Anna oli");
  });

  describe("early daily close when all 4 players finish", () => {
    it("automatically finalizes the day immediately when the 4th player submits their last game", async () => {
      await linkGroup();

      // Anna, Ben and Chris submit all 3 games on Friday afternoon
      for (const u of [anna, ben, chris]) {
        await handleUpdate(makeCtx(tg, FRI_NOON), dm(u, `${eralyShare(8, 500)}\n\n${krillionShare(100, 500)}\n\n${sizeItUpShare(450)}`));
      }

      // 3 players finished, but Dan hasn't finished yet. The day is NOT finalized yet.
      const finalizedBefore = () => env.DB.prepare("SELECT finalized_at AS f FROM days WHERE day = '2026-10-23'").first<{ f: string | null }>();
      expect((await finalizedBefore())?.f).toBeNull();
      expect(groupTexts().filter((t) => t.startsWith("🏁"))).toHaveLength(0);

      // Dan submits game 1 and game 2
      await handleUpdate(makeCtx(tg, FRI_EVENING), dm(dan, eralyShare(8, 400)));
      await handleUpdate(makeCtx(tg, FRI_EVENING), dm(dan, krillionShare(100, 400)));
      expect((await finalizedBefore())?.f).toBeNull();
      expect(groupTexts().filter((t) => t.startsWith("🏁"))).toHaveLength(0);

      // Dan submits game 3 (Size It Up) -> All 4 players have now completed all 3 games!
      tg.clear();
      await handleUpdate(makeCtx(tg, FRI_EVENING), dm(dan, sizeItUpShare(400)));

      // Dan receives confirmation noting that everyone finished and results are being posted
      expect(tg.lastTextTo(dan.id)).toContain("Everyone has finished — posting today's results now!");

      // The podium summary was immediately posted in the group without waiting for midnight!
      const posted = groupTexts().filter((t) => t.startsWith("🏁"));
      expect(posted).toHaveLength(1);
      expect(posted[0]).toContain("🏁 <b>Results · 2026-10-23</b>");
      expect(posted[0]).toContain("🏆 <b>Overall</b> (out of 300)");

      // The day is marked finalized in DB
      expect((await finalizedBefore())?.f).not.toBeNull();

      // /today responds that the day is closed
      tg.clear();
      await handleUpdate(makeCtx(tg, FRI_EVENING), inGroup(anna, "/today"));
      expect(tg.lastTextTo(GROUP)).toContain("Today's results are closed. The next board opens at midnight.");

      // Later at midnight, tick() does not re-post or crash
      tg.clear();
      await tick(makeCtx(tg, SAT_0000));
      expect(groupTexts().filter((t) => t.startsWith("🏁"))).toHaveLength(0);
    });
  });
});

describe("/name", () => {
  it("is only for players who have sent a result", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, "/name Karppi"));
    expect(tg.lastTextTo(ben.id)).toContain("after your first result");
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM players").first<{ n: number }>();
    expect(count?.n).toBe(0); // no row that would hold up auto-finalize
  });

  it("shows the current name and how to change it", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, eralyShare(8, 500)));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, "/name"));
    expect(tg.lastTextTo(ben.id)).toContain("Your name on the board, podiums and leaderboard is <b>Ben</b>.");
    expect(tg.lastTextTo(ben.id)).toContain("<code>/name Karppi</code>");
  });

  it("renames the player everywhere: board, podium, leaderboard and /me", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 640)));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, eralyShare(8, 500)));
    tg.clear();

    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, "/name   Karppi   the Great "));
    expect(tg.lastTextTo(ben.id)).toBe("✅ You're now <b>Karppi the Great</b> on the board, podiums, leaderboard and stats.");
    // Today's board is edited straight away.
    expect(tg.of("editMessageText").at(-1)!.params.text).toContain("✅⬜⬜ Karppi the Great");

    await tick(makeCtx(tg, SAT_0000));
    const podium = groupTexts().find((t) => t.startsWith("🏁"))!;
    expect(podium).toContain("🥈 Karppi the Great · 500");
    expect(podium).not.toContain("Ben");

    await handleUpdate(makeCtx(tg, SAT_0001), inGroup(anna, "/leaderboard"));
    expect(tg.lastTextTo(GROUP)).toContain("2. Karppi the Great  🥇0 🥈1 🥉0");

    await handleUpdate(makeCtx(tg, SAT_0001), inGroup(ben, "/me"));
    expect(tg.lastTextTo(GROUP)).toContain("📊 <b>Karppi the Great</b> · 1 day played");
  });

  it("works in the group, with /nimi too, and /name reset goes back to the Telegram name", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(chris, eralyShare(8, 500)));
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(chris, "/nimi@PodiumTestBot Kalle"));
    expect(tg.lastTextTo(GROUP)).toContain("You're now <b>Kalle</b>");
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(chris, "/name reset"));
    expect(tg.lastTextTo(GROUP)).toContain("You're now <b>Chris</b>");
  });

  it("refuses a name someone else has, a too-long name and a name starting with /", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 640)));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, eralyShare(8, 500)));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, "/name Karppi"));

    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, "/name karppi"));
    expect(tg.lastTextTo(ben.id)).toContain("Someone is already called karppi");
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, "/name ANNA"));
    expect(tg.lastTextTo(ben.id)).toContain("Someone is already called ANNA");
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, `/name ${"x".repeat(25)}`));
    expect(tg.lastTextTo(ben.id)).toContain("too long");
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, "/name /today"));
    expect(tg.lastTextTo(ben.id)).toContain("can't start with /");

    // 24 emoji are 24 characters, even though each is several bytes.
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, `/name ${"🦐".repeat(24)}`));
    expect(tg.lastTextTo(ben.id)).toContain("You're now");
    // Keeping your own name, in another case, is fine.
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, "/name KARPPI"));
    expect(tg.lastTextTo(anna.id)).toContain("You're now <b>KARPPI</b>");
  });

  it("escapes HTML in names", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, eralyShare(8, 500)));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, "/name <b>Boss</b>"));
    expect(tg.lastTextTo(ben.id)).toContain("<b>&lt;b&gt;Boss&lt;/b&gt;</b>");
  });
});

describe("command menus", () => {
  const menus = () => env.DB.prepare("SELECT value FROM settings WHERE key = 'command_menus'").first<{ value: string }>();

  it("updates Telegram's menus once after a deploy that changed them, even before /setup", async () => {
    await env.DB.prepare("UPDATE settings SET value = '[]' WHERE key = 'command_menus'").run(); // the old commands
    await tick(makeCtx(tg, FRI_NOON));
    expect(tg.of("setMyCommands").map((c) => c.params)).toEqual([
      { commands: PRIVATE_COMMANDS, scope: { type: "all_private_chats" } },
      { commands: GROUP_COMMANDS, scope: { type: "all_group_chats" } },
    ]);
    expect((await menus())?.value).toBe(COMMAND_MENUS);

    tg.clear();
    await tick(makeCtx(tg, FRI_NOON));
    expect(tg.calls).toEqual([]);
  });

  it("tries again next minute if Telegram fails, without holding up the podium", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 640)));
    await env.DB.prepare("DELETE FROM settings WHERE key = 'command_menus'").run();
    tg.fail("setMyCommands", new TelegramError("setMyCommands", 502, "Bad Gateway"));
    await tick(makeCtx(tg, SAT_0000));
    expect(groupTexts().some((t) => t.startsWith("🏁"))).toBe(true);
    expect(await menus()).toBeNull();

    tg.clear();
    await tick(makeCtx(tg, SAT_0001));
    expect(tg.of("setMyCommands")).toHaveLength(2);
    expect((await menus())?.value).toBe(COMMAND_MENUS);
  });
});

describe("!vote-leaderboard", () => {
  it("tells the group if nobody has played yet", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "!vote-leaderboard"));
    expect(tg.lastTextTo(GROUP)).toContain("Kukaan ei ole vielä pelannut tänään.");
  });

  it("runs an interim vote with Joo/Ei buttons, lets voters switch votes, and posts interim standings at 4 Joo votes without closing the day", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 640)));
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, eralyShare(8, 550)));
    tg.clear();

    // Anna starts the vote
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "!vote-leaderboard"));
    const sentVote = tg.sentTo(GROUP)[0]!;
    expect(sentVote.params.text).toContain("Äänestys: Julkaistaanko päivän väliaikatilanne?");
    expect(sentVote.params.reply_markup).toEqual({
      inline_keyboard: [
        [
          { text: "👍 Joo (0/4)", callback_data: "vote:interim:yes" },
          { text: "👎 Ei (0)", callback_data: "vote:interim:no" },
        ],
      ],
    });
    const voteMsgId = tg.nextMessageId - 1;

    // Anna, Ben, Chris vote Joo; Dan votes Ei first
    await handleUpdate(makeCtx(tg, FRI_NOON), clickButton(anna, "vote:interim:yes", voteMsgId));
    await handleUpdate(makeCtx(tg, FRI_NOON), clickButton(ben, "vote:interim:yes", voteMsgId));
    await handleUpdate(makeCtx(tg, FRI_NOON), clickButton(chris, "vote:interim:yes", voteMsgId));
    await handleUpdate(makeCtx(tg, FRI_NOON), clickButton(dan, "vote:interim:no", voteMsgId));

    const lastEdit = tg.of("editMessageText").at(-1)!;
    expect(lastEdit.params.text).toContain("👍 <b>Joo (3/4):</b> Anna, Ben, Chris");
    expect(lastEdit.params.text).toContain("👎 <b>Ei (1):</b> Dan");

    // Dan changes mind from Ei to Joo -> 4/4 Joo reached!
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), clickButton(dan, "vote:interim:yes", voteMsgId));

    // Vote message is updated to completed without buttons
    const finalVoteEdit = tg.of("editMessageText").at(-1)!;
    expect(finalVoteEdit.params.text).toContain("✅ <b>Äänestys hyväksytty (4/4) – julkaistaan väliaikatilanne!</b>");
    expect(finalVoteEdit.params.reply_markup).toBeUndefined();

    // Interim summary is posted in the group
    const interimPost = tg.sentTo(GROUP)[0]!;
    expect(interimPost.params.text).toContain("⏱️ <b>Väliaikatilanne · 2026-10-23</b>");
    expect(interimPost.params.text).toContain("🥇 Anna · 640");
    expect(interimPost.params.text).toContain("🥈 Ben · 550");
    expect(interimPost.params.text).toContain('Vastaa tähän viestiin "finalize"');
    const interimMsgId = tg.nextMessageId - 1;

    // Day is STILL open: Chris can submit a game after the interim leaderboard!
    const dayRow = await env.DB.prepare("SELECT finalized_at AS f FROM days WHERE day = '2026-10-23'").first<{ f: string | null }>();
    expect(dayRow?.f).toBeNull();
    await handleUpdate(makeCtx(tg, FRI_EVENING), dm(chris, eralyShare(8, 690)));
    expect(tg.lastTextTo(chris.id)).toContain("✅ Eraly #8: 690/700 saved.");

    // Now Ben replies "finalize" to the interim summary message -> launches finalize vote!
    tg.clear();
    const replyUpdate = inGroup(ben, "finalize");
    replyUpdate.message!.reply_to_message = {
      message_id: interimMsgId,
      from: { id: 999, is_bot: true, first_name: "Podium" },
      chat: { id: GROUP, type: "supergroup" },
      text: interimPost.params.text as string,
    };
    await handleUpdate(makeCtx(tg, FRI_EVENING), replyUpdate);

    const finalizeVote = tg.sentTo(GROUP)[0]!;
    expect(finalizeVote.params.text).toContain("Äänestys: Suljetaanko päivän kisa ja julkaistaan lopulliset tulokset?");
    const finalizeVoteMsgId = tg.nextMessageId - 1;

    // All 4 vote Joo on the finalize vote
    for (const u of [anna, ben, chris, dan]) {
      await handleUpdate(makeCtx(tg, FRI_EVENING), clickButton(u, "vote:finalize:yes", finalizeVoteMsgId));
    }

    // Final results are posted with Chris's new score included, and the day is finalized!
    const finalSummary = groupTexts().find((t) => t.startsWith("🏁"))!;
    expect(finalSummary).toContain("🏁 <b>Results · 2026-10-23</b>");
    expect(finalSummary).toContain("🥇 Chris · 690");
    expect(finalSummary).toContain("🥈 Anna · 640");

    const dayRowAfter = await env.DB.prepare("SELECT finalized_at AS f FROM days WHERE day = '2026-10-23'").first<{ f: string | null }>();
    expect(dayRowAfter?.f).not.toBeNull();
  });

  it("supports direct '!vote-leaderboard finalize' command to close the day with 4 Joo votes", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 640)));
    tg.clear();

    await handleUpdate(makeCtx(tg, FRI_EVENING), inGroup(anna, "!vote-leaderboard finalize"));
    const sentVote = tg.sentTo(GROUP)[0]!;
    expect(sentVote.params.text).toContain("Suljetaanko päivän kisa ja julkaistaan lopulliset tulokset?");
    const voteMsgId = tg.nextMessageId - 1;

    for (const u of [anna, ben, chris, dan]) {
      await handleUpdate(makeCtx(tg, FRI_EVENING), clickButton(u, "vote:finalize:yes", voteMsgId));
    }

    expect(groupTexts().some((t) => t.startsWith("🏁 <b>Results · 2026-10-23</b>"))).toBe(true);
    const dayRow = await env.DB.prepare("SELECT finalized_at AS f FROM days WHERE day = '2026-10-23'").first<{ f: string | null }>();
    expect(dayRow?.f).not.toBeNull();
  });

  it("supports '/vote-leaderboard', '/vote_leaderboard', and '/finalize' slash commands", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyShare(8, 640)));
    tg.clear();

    // /vote-leaderboard starts interim vote
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/vote-leaderboard"));
    expect(tg.sentTo(GROUP)[0]!.params.text).toContain("Julkaistaanko päivän väliaikatilanne?");
    tg.clear();

    // /vote_leaderboard finalize starts finalize vote
    await handleUpdate(makeCtx(tg, FRI_EVENING), inGroup(anna, "/vote_leaderboard finalize"));
    expect(tg.sentTo(GROUP)[0]!.params.text).toContain("Suljetaanko päivän kisa ja julkaistaan lopulliset tulokset?");
    tg.clear();

    // /finalize starts finalize vote
    await handleUpdate(makeCtx(tg, FRI_EVENING), inGroup(anna, "/finalize"));
    expect(tg.sentTo(GROUP)[0]!.params.text).toContain("Suljetaanko päivän kisa ja julkaistaan lopulliset tulokset?");
  });
});

describe("/tulos", () => {
  it("shows caller's own per-round results while the day is open, and blocks querying others until closed", async () => {
    await linkGroup();
    await handleUpdate(
      makeCtx(tg, FRI_NOON),
      dm(anna, [eralyShare(8, 640), krillionShare(100, 540), sizeItUpShare(402)].join("\n\n")),
    );
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, krillionShare(100, 300)));
    tg.clear();

    // Anna can view her own Krillion breakdown while the day is still open
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/tulos krillion"));
    const annaKrill = tg.lastTextTo(GROUP);
    expect(annaKrill).toContain("🎯 <b>Anna · 2026-10-23</b>");
    expect(annaKrill).toContain("<b>Krillion #100</b> · 540/700");
    expect(annaKrill).toContain("🫧🐟🦑🏮🌟⬛🤡");
    expect(annaKrill).toContain("1. 🫧 10p · 2. 🐟 30p · 3. 🦑 60p · 4. 🏮 85p · 5. 🌟 100p · 6. ⬛ 0p · 7. 🤡 15p");

    // Anna can also view all her own games for today with /tulos
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, "/tulos"));
    const annaAll = tg.lastTextTo(anna.id);
    expect(annaAll).toContain("<b>Eraly #8</b> · 640/700");
    expect(annaAll).toContain("I travelled to 1450 AD");
    expect(annaAll).toContain("<b>Krillion #100</b> · 540/700");
    expect(annaAll).toContain("<b>Size It Up</b> · 402/500");
    expect(annaAll).toContain("1. 🟥🟥🟥🟥⬜ 80");

    // Ben tries to poll Anna's Krillion while the day is still open -> blocked!
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, "/tulos Anna krillion"));
    expect(tg.lastTextTo(GROUP)).toContain("🔒 Päivän pelit ovat vielä auki.");
    expect(tg.lastTextTo(GROUP)).not.toContain("540/700");

    // After the day closes at midnight, Ben can poll Anna's Krillion and Size It Up
    tg.clear();
    await tick(makeCtx(tg, SAT_0000));
    tg.clear();

    await handleUpdate(makeCtx(tg, SAT_0001), inGroup(ben, "/tulos Anna krillion"));
    const afterClose = tg.lastTextTo(GROUP);
    expect(afterClose).toContain("🎯 <b>Anna · 2026-10-23</b>");
    expect(afterClose).toContain("<b>Krillion #100</b> · 540/700");
    expect(afterClose).toContain("1. 🫧 10p");

    // Order of arguments doesn't matter (/tulos sizeitup Anna)
    tg.clear();
    await handleUpdate(makeCtx(tg, SAT_0001), inGroup(ben, "/tulos sizeitup Anna"));
    expect(tg.lastTextTo(GROUP)).toContain("<b>Size It Up</b> · 402/500");
    expect(tg.lastTextTo(GROUP)).toContain("1. 🟥🟥🟥🟥⬜ 80");
  });

  it("allows polling anyone's results on the same day once the day is finalized", async () => {
    await linkGroup();
    const allThree = [eralyShare(8, 640), krillionShare(100, 540), sizeItUpShare(402)].join("\n\n");
    for (const u of [anna, ben, chris, dan]) {
      await handleUpdate(makeCtx(tg, FRI_NOON), dm(u, allThree));
    }
    tg.clear();

    // All 4 players finished -> Friday is finalized even at FRI_EVENING
    await handleUpdate(makeCtx(tg, FRI_EVENING), inGroup(ben, "/tulos Anna eraly"));
    expect(tg.lastTextTo(GROUP)).toContain("🎯 <b>Anna · 2026-10-23</b>");
    expect(tg.lastTextTo(GROUP)).toContain("<b>Eraly #8</b> · 640/700");
  });

  it("renders round breakdown for Eraly when share text includes symbols", async () => {
    await linkGroup();
    const eralyWithSymbols = eralyShare(8, 510, "🟨🟩🟦🟧🟥🟨💤");
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, eralyWithSymbols));
    tg.clear();

    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, "/tulos eraly"));
    const text = tg.lastTextTo(anna.id);
    expect(text).toContain("<b>Eraly #8</b> · 510/700");
    expect(text).toContain("🟨🟩🟦🟧🟥🟨💤");
    expect(text).toContain("1. 🟨 100p · 2. 🟩 60p · 3. 🟦 85p · 4. 🟧 30p · 5. 🟥 10p · 6. 🟨 100p · 7. 💤 0p");
  });

  it("handles Size It Up with iOS variation selectors and allows updating incomplete rounds", async () => {
    await linkGroup();
    const sizeIos = [
      "Magnitudle — Size It Up",
      "2026-10-23",
      "",
      "Score: 398/500",
      "",
      "🟥🟥🟥🟥🟥 100",
      "🟥🟥🟥🟥⬜\uFE0F 85",
      "🟥🟥🟥🟥⬜\uFE0F 75",
      "🟥🟥🟥⬜\uFE0F⬜\uFE0F 68",
      "🟥🟥🟥⬜\uFE0F⬜\uFE0F 70",
      "",
      "https://magnitudle.com/size-it-up",
    ].join("\n");

    // Anna submits Size It Up with iOS emojis
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, sizeIos));
    tg.clear();

    await handleUpdate(makeCtx(tg, FRI_NOON), dm(anna, "/tulos size it up"));
    const annaSize = tg.lastTextTo(anna.id);
    expect(annaSize).toContain("<b>Size It Up</b> · 398/500");
    expect(annaSize).toContain("1. 🟥🟥🟥🟥🟥 100");
    expect(annaSize).toContain("2. 🟥🟥🟥🟥⬜ 85");
    expect(annaSize).toContain("3. 🟥🟥🟥🟥⬜ 75");
    expect(annaSize).toContain("4. 🟥🟥🟥⬜⬜ 68");
    expect(annaSize).toContain("5. 🟥🟥🟥⬜⬜ 70");

    // If result was previously saved with only 1 round in rounds_json, re-pasting full rounds updates it
    tg.clear();
    const truncated = [
      "Magnitudle — Size It Up",
      "2026-10-23",
      "",
      "Score: 300/500",
      "",
      "🟥🟥🟥🟥🟥 100",
    ].join("\n");
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, truncated));
    tg.clear();

    const fullBen = [
      "Magnitudle — Size It Up",
      "2026-10-23",
      "",
      "Score: 300/500",
      "",
      "🟥🟥🟥🟥🟥 100",
      "🟥🟥🟥⬜\uFE0F⬜\uFE0F 50",
      "🟥🟥🟥⬜\uFE0F⬜\uFE0F 50",
      "🟥🟥🟥⬜\uFE0F⬜\uFE0F 50",
      "🟥🟥🟥⬜\uFE0F⬜\uFE0F 50",
      "",
      "https://magnitudle.com/size-it-up",
    ].join("\n");
    await handleUpdate(makeCtx(tg, FRI_NOON), dm(ben, fullBen));
    expect(tg.lastTextTo(ben.id)).toContain("kierrostiedot päivitetty");
  });
});

describe("animepiste", () => {
  it("awards anime points via group message 'animepiste [name] [amount]'", async () => {
    await linkGroup();
    // First let Ben participate so Ben exists in players
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, eralyShare(8, 500)));
    tg.clear();

    // Anna awards Ben 1 anime point
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "animepiste Ben 1"));
    expect(tg.lastTextTo(GROUP)).toContain("Annettiin <b>+1</b> animepiste käyttäjälle <b>Ben</b>!");
    expect(tg.lastTextTo(GROUP)).toContain("yhteensä <b>1</b> animepistettä");

    // Anna awards Ben 2 more points
    tg.clear();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "animepiste Ben 2"));
    expect(tg.lastTextTo(GROUP)).toContain("Annettiin <b>+2</b> animepistettä käyttäjälle <b>Ben</b>!");
    expect(tg.lastTextTo(GROUP)).toContain("yhteensä <b>3</b> animepistettä");
  });

  it("awards anime points by replying to a message with 'animepiste'", async () => {
    await linkGroup();
    tg.clear();

    const replyUpdate: Update = {
      update_id: 9999,
      message: {
        message_id: 8888,
        from: anna,
        chat: { id: GROUP, type: "supergroup" },
        text: "animepiste!",
        reply_to_message: {
          message_id: 7777,
          from: ben,
          chat: { id: GROUP, type: "supergroup" },
          text: "Dattebayo!",
        },
      },
    };

    await handleUpdate(makeCtx(tg, FRI_NOON), replyUpdate);
    expect(tg.lastTextTo(GROUP)).toContain("Annettiin <b>+1</b> animepiste käyttäjälle <b>Ben</b>!");

    // Also works with capitalized "Animepiste!"
    tg.clear();
    const replyCapital: Update = {
      update_id: 10000,
      message: {
        message_id: 8889,
        from: anna,
        chat: { id: GROUP, type: "supergroup" },
        text: "Animepiste!",
        reply_to_message: {
          message_id: 7777,
          from: ben,
          chat: { id: GROUP, type: "supergroup" },
          text: "Dattebayo!",
        },
      },
    };
    await handleUpdate(makeCtx(tg, FRI_NOON), replyCapital);
    expect(tg.lastTextTo(GROUP)).toContain("Annettiin <b>+1</b> animepiste käyttäjälle <b>Ben</b>!");
    expect(tg.lastTextTo(GROUP)).toContain("yhteensä <b>2</b> animepistettä");
  });

  it("prevents players from awarding anime points to themselves", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, eralyShare(8, 500)));
    tg.clear();

    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "animepiste Anna 1"));
    expect(tg.lastTextTo(GROUP)).toContain("B-Baka!");
    expect(tg.lastTextTo(GROUP)).toContain("Et voi antaa animepisteitä itsellesi!");
  });

  it("shows the anime leaderboard with sarcastic congratulations", async () => {
    await linkGroup();
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(ben, eralyShare(8, 500)));
    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "animepiste Ben 5"));
    tg.clear();

    await handleUpdate(makeCtx(tg, FRI_NOON), inGroup(anna, "/animepiste"));
    const text = tg.lastTextTo(GROUP);
    expect(text).toContain("Ben~senpai!");
    expect(text).toContain("Hokage / Giga-Weeb");
    expect(text).toContain("5 p");
  });
});
