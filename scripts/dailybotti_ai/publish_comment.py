#!/usr/bin/env python3
"""Validate and publish (or dry-run log) an AI-generated dailybotti comment via Worker API."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common  # noqa: E402

VALID_ACTIONS = ("post", "skip")


def validate_payload(payload: dict[str, Any], cfg: dict[str, Any], is_analyst: bool = False) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("Payload täytyy olla JSON-objekti")
    if "job_id" not in payload:
        raise ValueError("job_id puuttuu")
    job_id = int(payload["job_id"])
    action = str(payload.get("action", "")).strip().lower()
    if action not in VALID_ACTIONS:
        raise ValueError(f"Virheellinen action '{action}', sallitut: {VALID_ACTIONS}")
    summary_fi = str(payload.get("summary_fi", "")).strip()[:250]

    if action == "skip":
        return {"job_id": job_id, "action": "skip", "html": "", "summary_fi": summary_fi}

    html_text = str(payload.get("html", "")).strip()
    if not html_text:
        raise ValueError("html-kenttä on pakollinen kun action == 'post'")

    max_chars = int(cfg.get("max_analyst_chars", 1200)) if is_analyst else int(cfg.get("max_comment_chars", 900))
    if len(html_text) > max_chars:
        raise ValueError(f"html on liian pitkä ({len(html_text)} > {max_chars} merkkiä). Tiivistä tekstiä.")

    common.validate_telegram_html(html_text)
    style_errors = common.validate_style_rules(html_text)
    if style_errors:
        raise ValueError("Tyylisääntörikkomus: " + "; ".join(style_errors))
    date_errors = common.validate_iso_dates(html_text)
    if date_errors:
        raise ValueError("Päivämäärät täytyy aina olla ISO-8601 (YYYY-MM-DD): " + "; ".join(date_errors))

    return {"job_id": job_id, "action": "post", "html": html_text, "summary_fi": summary_fi}


def publish(
    payload: dict[str, Any],
    cfg: dict[str, Any] | None = None,
    env: dict[str, str] | None = None,
    dry_run_local: bool = False,
    history_path: Path = common.HISTORY_PATH,
) -> dict[str, Any]:
    cfg = cfg if cfg is not None else common.load_config()
    now = common.now_local(cfg)

    job_kind = str(payload.get("kind", "")).strip().lower()
    is_analyst = job_kind == "analyst_query" or payload.get("is_analyst") is True
    # Allow slightly longer check when kind wasn't passed; Worker also enforces exact per-kind limit.
    if not job_kind and len(str(payload.get("html", ""))) > int(cfg.get("max_comment_chars", 1500)):
        is_analyst = True

    validated = validate_payload(payload, cfg, is_analyst=is_analyst)
    effective_action = validated["action"]
    if effective_action == "post" and bool(cfg.get("dry_run", True)):
        effective_action = "dry_run"

    api_resp: dict[str, Any] = {"ok": True, "local_only": True, "status": effective_action}
    if not dry_run_local:
        env = env if env is not None else common.load_env()
        api_body = {
            "action": effective_action,
            "html": validated["html"],
            "summary_fi": validated["summary_fi"],
        }
        api_resp = common.api_request(env, f"/ai/jobs/{validated['job_id']}/complete", method="POST", payload=api_body)

    common.append_jsonl(
        history_path,
        {
            "ts_local": now.isoformat(timespec="seconds"),
            "job_id": validated["job_id"],
            "requested_action": validated["action"],
            "effective_action": effective_action,
            "summary_fi": validated["summary_fi"],
            "html": validated["html"],
            "api_status": api_resp.get("status"),
        },
    )
    return {"ok": True, "effective_action": effective_action, "api": api_resp}


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate and publish dailybotti AI comment.")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--stdin", action="store_true", help="Read JSON payload from stdin")
    group.add_argument("--file", type=Path, help="Read JSON payload from file")
    parser.add_argument("--dry-run-local", action="store_true", help="Do not call Worker API (for unit tests)")
    args = parser.parse_args()

    raw = sys.stdin.read() if args.stdin else args.file.read_text(encoding="utf-8")
    payload = json.loads(raw)
    result = publish(payload, dry_run_local=args.dry_run_local)
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
