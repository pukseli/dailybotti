#!/usr/bin/env python3
"""Shared helpers for dailybotti AI analyst & commentator (pure Python stdlib)."""

from __future__ import annotations

import datetime as dt
import html.parser
import json
import os
import re
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

APP_DIR = Path(os.environ.get("DAILYBOTTI_AI_HOME", "/home/akseli/dailybotti_ai"))
ENV_PATH = Path(os.environ.get("DAILYBOTTI_AI_ENV", str(APP_DIR / ".env")))
CONFIG_PATH = APP_DIR / "config.json"
DB_PATH = APP_DIR / "analytics.db"
HISTORY_PATH = APP_DIR / "history.jsonl"
WATCHER_STATE_PATH = APP_DIR / "watcher_state.json"

ALLOWED_HTML_TAGS = frozenset({"b", "i", "u", "s", "code", "pre", "blockquote"})

DEFAULT_CONFIG: dict[str, Any] = {
    "timezone": "Europe/Helsinki",
    "poll_interval_sec": 30,
    "dry_run": True,
    "max_runs_per_hour": 40,
    "max_runs_per_day": 40,
    "enabled_kinds": [
        "league_closed",
        "analyst_query",
    ],
    "max_comment_chars": 500,
    "max_analyst_chars": 700,
    "antigravity_model": "flash",
    "antigravity_project_id": "d4117b07-71a1-4b07-8a1e-da117b077101",
}

_FORBIDDEN_DATE_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("suomalainen pistepäivämäärä", re.compile(r"\b\d{1,2}\.\d{1,2}\.(?:\d{2,4}\b)?")),
    (
        "englanninkielinen päivämäärä",
        re.compile(r"\b\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\b", re.IGNORECASE),
    ),
    (
        "englanninkielinen päivämäärä",
        re.compile(r"\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*\s+\d{1,2}\b", re.IGNORECASE),
    ),
    (
        "amerikkalainen päivämäärä",
        re.compile(r"\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:,\s*\d{4})?\b", re.IGNORECASE),
    ),
]


def get_tz(cfg: dict[str, Any] | None = None) -> ZoneInfo:
    return ZoneInfo((cfg or {}).get("timezone", "Europe/Helsinki"))


def now_local(cfg: dict[str, Any] | None = None) -> dt.datetime:
    return dt.datetime.now(get_tz(cfg))


def load_env(path: Path = ENV_PATH) -> dict[str, str]:
    env: dict[str, str] = {}
    if path.exists():
        for raw_line in path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            env[key.strip()] = val.strip().strip('"').strip("'")
    for key in ("DAILYBOTTI_API_URL", "DAILYBOTTI_AI_SECRET"):
        if key in os.environ and os.environ[key]:
            env[key] = os.environ[key]
    return env


def load_config(path: Path = CONFIG_PATH) -> dict[str, Any]:
    cfg = dict(DEFAULT_CONFIG)
    if path.exists():
        loaded = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(loaded, dict):
            cfg.update(loaded)
    return cfg


def read_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


def write_json_atomic(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def append_jsonl(path: Path, entry: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    line = json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n"
    with path.open("a", encoding="utf-8") as fh:
        fh.write(line)


def read_recent_jsonl(path: Path, limit: int = 5) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    lines = path.read_text(encoding="utf-8").splitlines()
    out: list[dict[str, Any]] = []
    for raw in lines[-limit:]:
        raw = raw.strip()
        if not raw:
            continue
        try:
            obj = json.loads(raw)
            if isinstance(obj, dict):
                out.append(obj)
        except json.JSONDecodeError:
            continue
    return out


def api_request(
    env: dict[str, str],
    path: str,
    method: str = "GET",
    payload: dict[str, Any] | None = None,
    timeout: int = 25,
) -> Any:
    base_url = env.get("DAILYBOTTI_API_URL", "").rstrip("/")
    secret = env.get("DAILYBOTTI_AI_SECRET", "")
    if not base_url:
        raise RuntimeError("DAILYBOTTI_API_URL missing from .env")
    if not secret:
        raise RuntimeError("DAILYBOTTI_AI_SECRET missing from .env")
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers = {
        "Authorization": f"Bearer {secret}",
        "Content-Type": "application/json",
        "User-Agent": "dailybotti-ai/1.0",
    }
    req = urllib.request.Request(base_url + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw.strip() else None
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:400]
        raise RuntimeError(f"API {method} {path} returned HTTP {exc.code}: {body}") from exc


def validate_iso_dates(text: str) -> list[str]:
    """Return list of human-readable errors for forbidden non-ISO-8601 date strings."""
    plain = re.sub(r"<[^>]+>", " ", text or "")
    hits: list[str] = []
    for label, pattern in _FORBIDDEN_DATE_PATTERNS:
        for m in pattern.finditer(plain):
            hits.append(f"{label}: '{m.group(0)}' (käytä ISO-8601 muotoa YYYY-MM-DD)")
    return hits


def validate_style_rules(text: str) -> list[str]:
    """Enforce tight, no-bold, no-bullet style rules for Telegram messages."""
    errors: list[str] = []
    if re.search(r"</?b\b", text or "", re.IGNORECASE):
        errors.append("EI lihavointia (<b> / </b> -tageja) — käytä puhdasta tekstiä ja emojeja")
    plain = re.sub(r"<[^>]+>", "", text or "")
    if re.search(r"(?m)^\s*(?:[•●▪◦]|[-*]\s+)", plain):
        errors.append("EI bullet-listoja (•, -, *) — kirjoita lyhyet ja tiiviit virkkeet")
    stripped = plain.strip()
    if len(stripped) > 280 and "\n" not in stripped:
        errors.append(
            "Vastaus on yhtä tekstiseinää ilman rivinvaihtoja — jaa tulokset ja kommentti siististi omille riveilleen"
        )
    return errors


class _TelegramHtmlValidator(html.parser.HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=False)
        self.stack: list[str] = []
        self.errors: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        low = tag.lower()
        if low not in ALLOWED_HTML_TAGS:
            self.errors.append(f"Ei-sallittu HTML-tagi: <{tag}>")
            return
        if attrs:
            self.errors.append(f"Tagin <{tag}> attribuutit eivät ole sallittuja Telegram HTML:ssä")
        self.stack.append(low)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.errors.append(f"Itse-sulkeutuva tagi <{tag}/> ei ole sallittu Telegram HTML:ssä")

    def handle_endtag(self, tag: str) -> None:
        low = tag.lower()
        if low not in ALLOWED_HTML_TAGS:
            self.errors.append(f"Ei-sallittu sulkutagi: </{tag}>")
            return
        if not self.stack or self.stack[-1] != low:
            self.errors.append(f"Epätasapainoinen sulkutagi </{tag}>")
            return
        self.stack.pop()


def validate_telegram_html(text: str) -> None:
    """Validate that `text` uses only balanced Telegram HTML formatting tags."""
    if not text or not text.strip():
        raise ValueError("HTML-teksti on tyhjä")
    parser = _TelegramHtmlValidator()
    parser.feed(text)
    parser.close()
    if parser.stack:
        parser.errors.append(f"Sulkemattomia tageja: {', '.join(parser.stack)}")
    if parser.errors:
        raise ValueError("; ".join(parser.errors))
