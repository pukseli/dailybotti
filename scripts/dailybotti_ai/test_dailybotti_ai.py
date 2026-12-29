#!/usr/bin/env python3
"""Unit tests for dailybotti AI scripts (pure stdlib unittest)."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import collect_context  # noqa: E402
import common  # noqa: E402
import publish_comment  # noqa: E402
import query_db  # noqa: E402
import watcher  # noqa: E402


class TestValidationHelpers(unittest.TestCase):
    def test_validate_iso_dates(self) -> None:
        self.assertEqual(common.validate_iso_dates("<b>Tulokset 2026-12-27</b> · 245.5 pistettä · +12.3 %"), [])
        self.assertTrue(common.validate_iso_dates("Päivänä 27.12. pelattiin hyvin"))
        self.assertTrue(common.validate_iso_dates("Päivänä 27.12.2026 pelattiin hyvin"))
        self.assertTrue(common.validate_iso_dates("Results on Fri 23 Oct"))
        self.assertTrue(common.validate_iso_dates("Results on 23 Oct"))

    def test_validate_telegram_html(self) -> None:
        common.validate_telegram_html("<b>Otsikko</b>\n<i>Teksti</i> <code>2026-12-27</code>\n<blockquote>Lainaus</blockquote>")
        with self.assertRaises(ValueError):
            common.validate_telegram_html("<b>Unclosed")
        with self.assertRaises(ValueError):
            common.validate_telegram_html("<script>alert(1)</script>")
        with self.assertRaises(ValueError):
            common.validate_telegram_html('<a href="https://evil.example">x</a>')


class TestSnapshotAndQuery(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "analytics.db"
        self.snapshot = {
            "generated_at": "2026-12-27T12:00:00Z",
            "tables": {
                "players": [
                    {"id": 1, "name": "Anna", "created_at": "2026-12-01T00:00:00Z"},
                    {"id": 2, "name": "Ben", "created_at": "2026-12-01T00:00:00Z"},
                ],
                "days": [{"day": "2026-12-26", "finalized_at": "2026-12-26T22:00:00Z"}],
                "results": [
                    {
                        "player_id": 1,
                        "game": "eraly",
                        "day": "2026-12-26",
                        "puzzle": 72,
                        "score": 500,
                        "max_score": 700,
                        "submitted_at": "2026-12-26T10:00:00Z",
                        "rounds_json": '["🟨","🟦"]',
                    }
                ],
                "placements": [{"day": "2026-12-26", "category": "overall", "player_id": 1, "rank": 1, "value": 210.5}],
                "anime_points": [{"id": 1, "giver_id": 1, "receiver_id": 2, "amount": 3, "created_at": "2026-12-26T12:00:00Z"}],
                "matto_characters": [
                    {
                        "id": 10,
                        "name": "Batman",
                        "strength": "strong",
                        "str": 16,
                        "dex": 17,
                        "con": 16,
                        "int": 20,
                        "wis": 18,
                        "cha": 16,
                        "retired_at": None,
                        "added_by": 1,
                        "added_at": "2026-12-01T00:00:00Z",
                    }
                ],
            },
        }

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_sync_and_readonly_queries(self) -> None:
        counts = collect_context.sync_snapshot_to_sqlite(self.snapshot, self.db_path)
        self.assertEqual(counts["players"], 2)
        self.assertEqual(counts["anime_points"], 1)
        self.assertEqual(counts["matto_characters"], 1)

        res = query_db.run_readonly_query("SELECT name FROM players ORDER BY id", db_path=self.db_path)
        self.assertEqual(res["rows"], [{"name": "Anna"}, {"name": "Ben"}])

        with_res = query_db.run_readonly_query(
            "WITH top AS (SELECT name, int FROM matto_characters) SELECT * FROM top",
            db_path=self.db_path,
        )
        self.assertEqual(with_res["rows"][0]["name"], "Batman")

        # String literal containing keyword 'drop' is allowed
        lit_res = query_db.run_readonly_query("SELECT 'drop' AS word", db_path=self.db_path)
        self.assertEqual(lit_res["rows"], [{"word": "drop"}])

        # Write and multi-statement queries blocked
        for bad in (
            "DELETE FROM players",
            "DROP TABLE players",
            "INSERT INTO players VALUES (3, 'X', '2026-12-27')",
            "SELECT 1; DROP TABLE players",
            "PRAGMA table_info(players)",
        ):
            with self.assertRaises(ValueError, msg=bad):
                query_db.run_readonly_query(bad, db_path=self.db_path)

        summary = collect_context.build_event_summary(self.db_path, "day_finalized", "2026-12-26")
        self.assertEqual(summary["day_results"][0]["name"], "Anna")
        self.assertEqual(summary["players"][1]["anime_points"], 3)


class TestPublishAndWatcher(unittest.TestCase):
    def test_publish_respects_dry_run_and_style_rules(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            hist = Path(td) / "history.jsonl"
            cfg = dict(common.DEFAULT_CONFIG, dry_run=True)
            res = publish_comment.publish(
                {
                    "job_id": 7,
                    "kind": "day_finalized",
                    "action": "post",
                    "html": "🔥 Hyvä päivä 2026-12-27! Tulos oli tiukka 5-1 voitto.",
                    "summary_fi": "ok",
                },
                cfg=cfg,
                dry_run_local=True,
                history_path=hist,
            )
            self.assertEqual(res["effective_action"], "dry_run")
            lines = hist.read_text(encoding="utf-8").splitlines()
            self.assertEqual(len(lines), 1)
            self.assertEqual(json.loads(lines[0])["effective_action"], "dry_run")

            # Reject non-ISO date, bold tags, bullet lists, and single-line wall of text
            wall_of_text = (
                "Pukselin voittamina overall-päivinä jaksolla 2026-10-26 mitalikärkeä pitää pukseli itse. "
                "Overall-mitalit jakautuvat näinä päivinä seuraavasti: pukseli 12/0/0 (12), Könö 1/2/7 (10), "
                "Allu 0/6/3 (9) ja Oja 0/3/2 (5). Kolmen päiväpelin yhteismitaleissa pukseli johtaa myös "
                "ylivoimaisesti ja Könö seuraa kakkosena keräten pronssia."
            )
            for bad_html in (
                "Päivä 27.12.2026",
                "<b>Lihavoitu</b> 2026-12-27",
                "Yhteenveto 2026-12-27\n• Eka kohta",
                "Yhteenveto 2026-12-27\n- Eka kohta",
                wall_of_text,
            ):
                with self.assertRaises(ValueError, msg=bad_html):
                    publish_comment.publish(
                        {"job_id": 8, "kind": "day_finalized", "action": "post", "html": bad_html},
                        cfg=cfg,
                        dry_run_local=True,
                        history_path=hist,
                    )

            # Well-formatted multi-line result passes cleanly
            nice_html = (
                "🏆 Overall (2026-10-26 – 2026-12-27)\n\n"
                "🥇 pukseli · 12/0/0 (12)\n"
                "🥈 Könö · 1/2/7 (10)\n\n"
                "Tiukkaa tekemistä kaikilta 🎯"
            )
            res_nice = publish_comment.publish(
                {"job_id": 9, "kind": "analyst_query", "action": "post", "html": nice_html},
                cfg=cfg,
                dry_run_local=True,
                history_path=hist,
            )
            self.assertEqual(res_nice["effective_action"], "dry_run")

    def test_cleanup_finished_conversations_only_touches_dailybotti_ai(self) -> None:
        calls: list[tuple[str, dict]] = []

        def fake_ag(_port, _csrf, method, payload):
            calls.append((method, payload))
            if method == "ListConversations":
                return {
                    "conversations": [
                        {
                            "id": "conv-idle-db",
                            "metadata": {"tags": ["dailybotti-ai", "analyst_query"]},
                            "annotations": {"archived": True},
                            "state": {"runState": "RUN_STATE_IDLE"},
                        },
                        {
                            "id": "conv-running-db",
                            "metadata": {"tags": ["dailybotti-ai", "day_finalized"]},
                            "annotations": {"archived": False},
                            "state": {"runState": "RUN_STATE_RUNNING"},
                        },
                        {
                            "id": "conv-idle-shv",
                            "metadata": {"tags": ["sahkonhintavahti", "scheduled_0515"]},
                            "annotations": {"archived": False},
                            "state": {"runState": "RUN_STATE_IDLE"},
                        },
                    ]
                }
            return {}

        stats = watcher.cleanup_finished_conversations(
            ag_req_fn=fake_ag,
            discover_fn=lambda: (12345, "tok"),
        )
        self.assertEqual(stats, {"deleted": 1, "archived": 1})
        self.assertIn(("DeleteConversation", {"conversationId": "conv-idle-db"}), calls)
        self.assertIn(
            ("UpdateConversation", {"conversationId": "conv-running-db", "annotations": {"archived": True}}),
            calls,
        )
        # Never touch sahkonhintavahti!
        self.assertFalse(any("conv-idle-shv" in json.dumps(p) for _, p in calls))

    def test_watcher_rate_limit_and_trigger(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            state_path = Path(td) / "watcher_state.json"
            cfg = dict(common.DEFAULT_CONFIG, max_runs_per_hour=1, max_runs_per_day=5)
            fake_env = {"DAILYBOTTI_API_URL": "https://example.invalid", "DAILYBOTTI_AI_SECRET": "x"}
            triggered: list[int] = []

            def fake_api(_env, path, method="GET", payload=None, timeout=15):
                if path == "/ai/jobs/next":
                    return {"job": {"id": 42, "kind": "analyst_query", "target_day": "2026-12-27"}}
                return {"ok": True}

            with mock.patch.object(common, "api_request", side_effect=fake_api):
                out1 = watcher.run_once(
                    cfg=cfg,
                    env=fake_env,
                    now_ts=1000.0,
                    state_path=state_path,
                    trigger_fn=lambda job, _cfg: triggered.append(job["id"]),
                )
                out2 = watcher.run_once(
                    cfg=cfg,
                    env=fake_env,
                    now_ts=1010.0,
                    state_path=state_path,
                    trigger_fn=lambda job, _cfg: triggered.append(job["id"]),
                )

            self.assertEqual(out1, "triggered")
            self.assertEqual(out2, "skipped_rate_limit")
            self.assertEqual(triggered, [42])


if __name__ == "__main__":
    unittest.main()
