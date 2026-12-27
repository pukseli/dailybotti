#!/usr/bin/env python3
"""Sync read-only game snapshot from Worker to local SQLite analytics.db and build compact job context."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sqlite3
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common  # noqa: E402

SCHEMA_SQL = """
CREATE TABLE players (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE days (
  day TEXT PRIMARY KEY,
  finalized_at TEXT
);
CREATE TABLE results (
  player_id INTEGER NOT NULL,
  game TEXT NOT NULL,
  day TEXT NOT NULL,
  puzzle INTEGER,
  score INTEGER NOT NULL,
  max_score INTEGER NOT NULL,
  submitted_at TEXT NOT NULL,
  rounds_json TEXT,
  PRIMARY KEY (player_id, game, day)
);
CREATE INDEX idx_results_day ON results(day);
CREATE TABLE placements (
  day TEXT NOT NULL,
  category TEXT NOT NULL,
  player_id INTEGER NOT NULL,
  rank INTEGER NOT NULL,
  value REAL NOT NULL,
  PRIMARY KEY (day, category, player_id)
);
CREATE INDEX idx_placements_cat_day ON placements(category, day);
CREATE TABLE anime_points (
  id INTEGER PRIMARY KEY,
  giver_id INTEGER,
  receiver_id INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE imitation_suggestions (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  added_by INTEGER NOT NULL,
  added_at TEXT NOT NULL,
  used_on TEXT
);
CREATE TABLE imitation_days (
  day TEXT PRIMARY KEY,
  suggestion_id INTEGER,
  vote_opened_at TEXT,
  closed_at TEXT
);
CREATE TABLE imitation_entries (
  day TEXT NOT NULL,
  player_id INTEGER NOT NULL,
  submitted_at TEXT NOT NULL,
  PRIMARY KEY (day, player_id)
);
CREATE TABLE imitation_votes (
  day TEXT NOT NULL,
  voter_id INTEGER NOT NULL,
  first_id INTEGER,
  second_id INTEGER,
  updated_at TEXT,
  PRIMARY KEY (day, voter_id)
);
CREATE TABLE matto_characters (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  strength TEXT NOT NULL,
  str INTEGER NOT NULL,
  dex INTEGER NOT NULL,
  con INTEGER NOT NULL,
  int INTEGER NOT NULL,
  wis INTEGER NOT NULL,
  cha INTEGER NOT NULL,
  retired_at TEXT,
  added_by INTEGER NOT NULL,
  added_at TEXT NOT NULL
);
CREATE TABLE matto_themes (
  id INTEGER PRIMARY KEY,
  text TEXT NOT NULL,
  kind TEXT NOT NULL,
  win_stat TEXT NOT NULL,
  lose_stat TEXT NOT NULL,
  season_tag TEXT,
  added_by INTEGER NOT NULL,
  added_at TEXT NOT NULL
);
CREATE TABLE matto_days (
  day TEXT PRIMARY KEY,
  theme_id INTEGER NOT NULL,
  started_by INTEGER,
  vote_opened_at TEXT,
  closed_at TEXT
);
CREATE TABLE matto_offers (
  day TEXT NOT NULL,
  player_id INTEGER NOT NULL,
  position INTEGER NOT NULL,
  character_id INTEGER NOT NULL,
  decision TEXT,
  decided_at TEXT,
  PRIMARY KEY (day, player_id, position)
);
CREATE TABLE matto_teams (
  day TEXT NOT NULL,
  player_id INTEGER NOT NULL,
  label TEXT,
  completed_at TEXT,
  PRIMARY KEY (day, player_id)
);
CREATE TABLE matto_matchups (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  team_a INTEGER NOT NULL,
  team_b INTEGER NOT NULL
);
CREATE TABLE matto_votes (
  matchup_id INTEGER NOT NULL,
  voter_id INTEGER NOT NULL,
  choice INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (matchup_id, voter_id)
);
CREATE TABLE matto_stat_changes (
  day TEXT NOT NULL,
  character_id INTEGER NOT NULL,
  stat TEXT NOT NULL,
  delta INTEGER NOT NULL,
  PRIMARY KEY (day, character_id, stat)
);
CREATE TABLE matto_removed_characters (
  player_id INTEGER NOT NULL,
  character_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  removed_at TEXT NOT NULL,
  PRIMARY KEY (player_id, character_id)
);
CREATE TABLE matto_removal_polls (
  id INTEGER PRIMARY KEY,
  character_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  status TEXT NOT NULL,
  resolved_at TEXT
);
CREATE TABLE matto_removal_votes (
  poll_id INTEGER NOT NULL,
  voter_id INTEGER NOT NULL,
  choice TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (poll_id, voter_id)
);
"""

TABLE_COLUMNS: dict[str, tuple[str, ...]] = {
    "players": ("id", "name", "created_at"),
    "days": ("day", "finalized_at"),
    "results": ("player_id", "game", "day", "puzzle", "score", "max_score", "submitted_at", "rounds_json"),
    "placements": ("day", "category", "player_id", "rank", "value"),
    "anime_points": ("id", "giver_id", "receiver_id", "amount", "created_at"),
    "imitation_suggestions": ("id", "name", "added_by", "added_at", "used_on"),
    "imitation_days": ("day", "suggestion_id", "vote_opened_at", "closed_at"),
    "imitation_entries": ("day", "player_id", "submitted_at"),
    "imitation_votes": ("day", "voter_id", "first_id", "second_id", "updated_at"),
    "matto_characters": ("id", "name", "strength", "str", "dex", "con", "int", "wis", "cha", "retired_at", "added_by", "added_at"),
    "matto_themes": ("id", "text", "kind", "win_stat", "lose_stat", "season_tag", "added_by", "added_at"),
    "matto_days": ("day", "theme_id", "started_by", "vote_opened_at", "closed_at"),
    "matto_offers": ("day", "player_id", "position", "character_id", "decision", "decided_at"),
    "matto_teams": ("day", "player_id", "label", "completed_at"),
    "matto_matchups": ("id", "day", "sort_order", "team_a", "team_b"),
    "matto_votes": ("matchup_id", "voter_id", "choice", "updated_at"),
    "matto_stat_changes": ("day", "character_id", "stat", "delta"),
    "matto_removed_characters": ("player_id", "character_id", "day", "removed_at"),
    "matto_removal_polls": ("id", "character_id", "day", "status", "resolved_at"),
    "matto_removal_votes": ("poll_id", "voter_id", "choice", "updated_at"),
}


def sync_snapshot_to_sqlite(snapshot: dict[str, Any], db_path: Path = common.DB_PATH) -> dict[str, int]:
    """Rebuild local SQLite analytics.db atomically from a Worker /ai/snapshot payload."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = db_path.with_suffix(".db.tmp")
    if tmp_path.exists():
        tmp_path.unlink()

    tables = snapshot.get("tables") or {}
    counts: dict[str, int] = {}
    conn = sqlite3.connect(str(tmp_path))
    try:
        conn.executescript(SCHEMA_SQL)
        for table, cols in TABLE_COLUMNS.items():
            rows = tables.get(table) or []
            if rows:
                placeholders = ", ".join("?" for _ in cols)
                col_list = ", ".join(cols)
                sql = f"INSERT INTO {table} ({col_list}) VALUES ({placeholders})"
                conn.executemany(sql, [[r.get(c) for c in cols] for r in rows])
            counts[table] = len(rows)
        conn.commit()
    finally:
        conn.close()

    os.replace(tmp_path, db_path)
    return counts


def _dict_rows(cur: sqlite3.Cursor, sql: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
    cur.execute(sql, params)
    cols = [d[0] for d in (cur.description or [])]
    return [dict(zip(cols, row)) for row in cur.fetchall()]


def _week_end(monday_iso: str) -> str:
    d = dt.date.fromisoformat(monday_iso)
    return (d + dt.timedelta(days=6)).isoformat()


def _week_monday(day_iso: str) -> str:
    d = dt.date.fromisoformat(day_iso)
    return (d - dt.timedelta(days=d.weekday())).isoformat()


def build_event_summary(db_path: Path, kind: str, target_day: str | None) -> dict[str, Any]:
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5)
    try:
        cur = conn.cursor()
        player_overview = _dict_rows(
            cur,
            """
            SELECT p.id, p.name,
              COALESCE((SELECT COUNT(*) FROM placements pl WHERE pl.player_id = p.id AND pl.category = 'overall'), 0) AS days_played,
              COALESCE((SELECT SUM(pl.rank = 1) FROM placements pl WHERE pl.player_id = p.id AND pl.category = 'overall'), 0) AS overall_golds,
              COALESCE((SELECT ROUND(AVG(pl.value), 1) FROM placements pl WHERE pl.player_id = p.id AND pl.category = 'overall'), 0) AS avg_overall,
              COALESCE((SELECT SUM(pl.rank = 1) FROM placements pl WHERE pl.player_id = p.id AND pl.category = 'league'), 0) AS league_titles,
              COALESCE((SELECT SUM(ap.amount) FROM anime_points ap WHERE ap.receiver_id = p.id), 0) AS anime_points
            FROM players p
            ORDER BY overall_golds DESC, avg_overall DESC
            """,
        )

        summary: dict[str, Any] = {"players": player_overview}

        if kind == "day_finalized" and target_day:
            monday = _week_monday(target_day)
            sunday = _week_end(monday)
            summary["day_results"] = _dict_rows(
                cur,
                """
                SELECT p.name, r.game, r.puzzle, r.score, r.max_score, r.rounds_json
                FROM results r JOIN players p ON p.id = r.player_id
                WHERE r.day = ?
                ORDER BY r.game, r.score DESC
                """,
                (target_day,),
            )
            summary["day_placements"] = _dict_rows(
                cur,
                """
                SELECT pl.category, pl.rank, p.name, ROUND(pl.value, 1) AS value
                FROM placements pl JOIN players p ON p.id = pl.player_id
                WHERE pl.day = ?
                ORDER BY pl.category, pl.rank
                """,
                (target_day,),
            )
            summary["league_this_week"] = _dict_rows(
                cur,
                """
                SELECT p.name, ROUND(SUM(pl.value), 1) AS points, COUNT(*) AS days, SUM(pl.rank = 1) AS wins
                FROM placements pl JOIN players p ON p.id = pl.player_id
                WHERE pl.category = 'overall' AND pl.day BETWEEN ? AND ?
                GROUP BY pl.player_id
                ORDER BY points DESC
                """,
                (monday, sunday),
            )
            summary["recent_7d_avg"] = _dict_rows(
                cur,
                """
                SELECT p.name, r.game, ROUND(AVG(r.score), 1) AS avg_score, COUNT(*) AS games
                FROM results r JOIN players p ON p.id = r.player_id
                WHERE r.day BETWEEN date(?, '-7 days') AND date(?, '-1 day')
                GROUP BY r.player_id, r.game
                ORDER BY p.name, r.game
                """,
                (target_day, target_day),
            )

        elif kind == "league_closed" and target_day:
            sunday = _week_end(target_day)
            summary["week_range"] = {"monday": target_day, "sunday": sunday}
            summary["week_standings"] = _dict_rows(
                cur,
                """
                SELECT pl.rank, p.name, ROUND(pl.value, 1) AS points
                FROM placements pl JOIN players p ON p.id = pl.player_id
                WHERE pl.category = 'league' AND pl.day = ?
                ORDER BY pl.rank
                """,
                (target_day,),
            )
            summary["week_daily_overall"] = _dict_rows(
                cur,
                """
                SELECT pl.day, pl.rank, p.name, ROUND(pl.value, 1) AS value
                FROM placements pl JOIN players p ON p.id = pl.player_id
                WHERE pl.category = 'overall' AND pl.day BETWEEN ? AND ?
                ORDER BY pl.day, pl.rank
                """,
                (target_day, sunday),
            )
            summary["week_game_avgs"] = _dict_rows(
                cur,
                """
                SELECT p.name, r.game, ROUND(AVG(r.score), 1) AS avg_score, MAX(r.score) AS best, MIN(r.score) AS worst, COUNT(*) AS n
                FROM results r JOIN players p ON p.id = r.player_id
                WHERE r.day BETWEEN ? AND ?
                GROUP BY r.player_id, r.game
                ORDER BY r.game, avg_score DESC
                """,
                (target_day, sunday),
            )

        elif kind == "matto_closed" and target_day:
            summary["matto_day"] = _dict_rows(
                cur,
                """
                SELECT md.day, mt.text AS theme, mt.kind, mt.win_stat, mt.lose_stat, mt.season_tag
                FROM matto_days md JOIN matto_themes mt ON mt.id = md.theme_id
                WHERE md.day = ?
                """,
                (target_day,),
            )
            summary["matto_standings"] = _dict_rows(
                cur,
                """
                SELECT pl.rank, p.name, ROUND(pl.value, 1) AS value
                FROM placements pl JOIN players p ON p.id = pl.player_id
                WHERE pl.category = 'matto' AND pl.day = ?
                ORDER BY pl.rank
                """,
                (target_day,),
            )
            summary["matto_teams"] = _dict_rows(
                cur,
                """
                SELECT p.name AS player, mt.label, mc.name AS character, mc.strength,
                       mc.str, mc.dex, mc.con, mc.int, mc.wis, mc.cha
                FROM matto_teams mt
                JOIN players p ON p.id = mt.player_id
                JOIN matto_offers mo ON mo.day = mt.day AND mo.player_id = mt.player_id AND mo.decision IN ('keep', 'forced')
                JOIN matto_characters mc ON mc.id = mo.character_id
                WHERE mt.day = ?
                ORDER BY p.name, mc.name
                """,
                (target_day,),
            )
            summary["matto_matchups"] = _dict_rows(
                cur,
                """
                SELECT m.id, m.sort_order, pa.name AS team_a, pb.name AS team_b,
                  (SELECT COUNT(*) FROM matto_votes v WHERE v.matchup_id = m.id AND v.choice = m.team_a) AS votes_a,
                  (SELECT COUNT(*) FROM matto_votes v WHERE v.matchup_id = m.id AND v.choice = m.team_b) AS votes_b
                FROM matto_matchups m
                JOIN players pa ON pa.id = m.team_a
                JOIN players pb ON pb.id = m.team_b
                WHERE m.day = ?
                ORDER BY m.sort_order
                """,
                (target_day,),
            )
            summary["matto_stat_changes"] = _dict_rows(
                cur,
                """
                SELECT mc.name AS character, sc.stat, sc.delta
                FROM matto_stat_changes sc JOIN matto_characters mc ON mc.id = sc.character_id
                WHERE sc.day = ?
                ORDER BY sc.delta DESC, mc.name
                """,
                (target_day,),
            )

        elif kind == "imitation_closed" and target_day:
            summary["imitation_day"] = _dict_rows(
                cur,
                """
                SELECT id.day, s.name AS character, id.closed_at
                FROM imitation_days id LEFT JOIN imitation_suggestions s ON s.id = id.suggestion_id
                WHERE id.day = ?
                """,
                (target_day,),
            )
            summary["imitation_standings"] = _dict_rows(
                cur,
                """
                SELECT pl.rank, p.name, ROUND(pl.value, 1) AS value
                FROM placements pl JOIN players p ON p.id = pl.player_id
                WHERE pl.category = 'imitation' AND pl.day = ?
                ORDER BY pl.rank
                """,
                (target_day,),
            )
            summary["imitation_votes"] = _dict_rows(
                cur,
                """
                SELECT pv.name AS voter, p1.name AS first_pick, p2.name AS second_pick
                FROM imitation_votes v
                JOIN players pv ON pv.id = v.voter_id
                LEFT JOIN players p1 ON p1.id = v.first_id
                LEFT JOIN players p2 ON p2.id = v.second_id
                WHERE v.day = ?
                ORDER BY pv.name
                """,
                (target_day,),
            )

        else:
            # analyst_query: compact overview of recent days & available tables
            summary["recent_days"] = _dict_rows(
                cur,
                """
                SELECT pl.day, pl.rank, p.name, ROUND(pl.value, 1) AS value
                FROM placements pl JOIN players p ON p.id = pl.player_id
                WHERE pl.category = 'overall'
                  AND pl.day >= (SELECT MAX(day) FROM (SELECT DISTINCT day FROM placements WHERE category = 'overall' ORDER BY day DESC LIMIT 7))
                ORDER BY pl.day DESC, pl.rank
                """,
            )
            summary["recent_anime_points"] = _dict_rows(
                cur,
                """
                SELECT substr(ap.created_at, 1, 10) AS day, pg.name AS giver, pr.name AS receiver, ap.amount
                FROM anime_points ap
                LEFT JOIN players pg ON pg.id = ap.giver_id
                JOIN players pr ON pr.id = ap.receiver_id
                ORDER BY ap.id DESC
                LIMIT 10
                """,
            )

        return summary
    finally:
        conn.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync game snapshot and collect AI job context.")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--job-id", type=int, help="Job ID to inspect after syncing snapshot")
    group.add_argument("--sync-only", action="store_true", help="Only sync snapshot into analytics.db and print row counts")
    args = parser.parse_args()

    cfg = common.load_config()
    env = common.load_env()
    now = common.now_local(cfg)

    snapshot = common.api_request(env, "/ai/snapshot")
    table_counts = sync_snapshot_to_sqlite(snapshot, common.DB_PATH)

    if args.sync_only:
        print(
            json.dumps(
                {
                    "ok": True,
                    "generated_at": snapshot.get("generated_at"),
                    "db_path": str(common.DB_PATH),
                    "table_counts": table_counts,
                },
                ensure_ascii=False,
                separators=(",", ":"),
            )
        )
        return 0

    job_resp = common.api_request(env, f"/ai/jobs/{args.job_id}")
    job = job_resp.get("job") or {}
    summary = build_event_summary(common.DB_PATH, str(job.get("kind", "")), job.get("target_day"))

    out = {
        "now_local": now.isoformat(timespec="seconds"),
        "today_iso": now.strftime("%Y-%m-%d"),
        "ai_mode": job_resp.get("ai_mode"),
        "dry_run_config": bool(cfg.get("dry_run", True)),
        "db_path": str(common.DB_PATH),
        "table_counts": table_counts,
        "job": {
            "id": job.get("id"),
            "kind": job.get("kind"),
            "target_day": job.get("target_day"),
            "prompt_text": job.get("prompt_text"),
            "context_json": json.loads(job["context_json"]) if job.get("context_json") else None,
        },
        "summary": summary,
        "custom_prompt": job_resp.get("custom_prompt"),
        "recent_comments": job_resp.get("recent_comments") or [],
        "local_history": common.read_recent_jsonl(common.HISTORY_PATH, limit=5),
    }
    print(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
