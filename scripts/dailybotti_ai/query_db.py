#!/usr/bin/env python3
"""Read-only SQL query tool over local analytics.db for the dailybotti AI analyst."""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common  # noqa: E402

MAX_ROWS = 100
_FORBIDDEN_KEYWORDS = re.compile(
    r"\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|VACUUM|PRAGMA|REINDEX|LOAD_EXTENSION)\b",
    re.IGNORECASE,
)


def validate_select_sql(raw_sql: str) -> str:
    sql = (raw_sql or "").strip()
    if sql.endswith(";"):
        sql = sql[:-1].strip()
    if not sql:
        raise ValueError("SQL-kysely on tyhjä")
    if ";" in sql:
        raise ValueError("Vain yksi SQL-lause kerrallaan on sallittu")
    if not re.match(r"^(?:SELECT|WITH)\b", sql, re.IGNORECASE):
        raise ValueError("Vain read-only SELECT/WITH -kyselyt ovat sallittuja")
    # Strip string literals before keyword check so text values like 'create' don't false-positive.
    without_literals = re.sub(r"'(?:''|[^'])*'", "''", sql)
    match = _FORBIDDEN_KEYWORDS.search(without_literals)
    if match:
        raise ValueError(f"Kielletty SQL-avainsana: {match.group(0)}")
    return sql


def run_readonly_query(sql: str, db_path: Path = common.DB_PATH, max_rows: int = MAX_ROWS) -> dict[str, Any]:
    checked = validate_select_sql(sql)
    if not db_path.exists():
        raise FileNotFoundError(f"analytics.db ei löydy: {db_path}. Aja ensin collect_context.py.")
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5)
    try:
        conn.execute("PRAGMA query_only = ON")
        cur = conn.cursor()
        cur.execute(checked)
        cols = [d[0] for d in (cur.description or [])]
        fetched = cur.fetchmany(max_rows + 1)
        truncated = len(fetched) > max_rows
        rows = [dict(zip(cols, r)) for r in fetched[:max_rows]]
        return {
            "columns": cols,
            "rows": rows,
            "row_count": len(rows),
            "truncated": truncated,
        }
    finally:
        conn.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="Execute a read-only SELECT/WITH query against analytics.db.")
    parser.add_argument("sql", nargs="?", help="SQL query string")
    parser.add_argument("--stdin", action="store_true", help="Read SQL query from stdin")
    args = parser.parse_args()

    raw_sql = sys.stdin.read() if args.stdin else (args.sql or "")
    result = run_readonly_query(raw_sql)
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
