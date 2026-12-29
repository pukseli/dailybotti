#!/usr/bin/env python3
"""24/7 dailybotti AI job watcher and headless Antigravity trigger daemon."""

from __future__ import annotations

import glob
import json
import os
import signal
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common  # noqa: E402

PROMPT_TEMPLATE = (
    "Uusi dailybotti AI -työ #{job_id} (tyyppi: {kind}, päivä: {target_day}). "
    "Lue ensin projektin AGENTS.md-ohjeet. "
    "Aja sitten /usr/bin/python3 /home/akseli/dailybotti_ai/collect_context.py --job-id {job_id}. "
    "Noudata kontekstin custom_prompt-tyyliohjetta (jos asetettu) rikkomatta AGENTS.md:n lukittuja ydinsääntöjä. "
    "Tarvittaessa varmista luvut tai tee lisäanalyysi read-only SQL:llä komennolla "
    "/usr/bin/python3 /home/akseli/dailybotti_ai/query_db.py \"SELECT ...\" "
    "(älä koskaan arvaa tai keksi tilastoja päästä). "
    "Formatoi tulokset ja tilastot nätisti omille riveilleen (ei tekstiseinää, tyhjä rivi osioiden väliin, mitaliemojit + · -erotin, EI bulletteja, EI <b>-lihavointia, päivämäärät ISO-8601 YYYY-MM-DD). "
    "Pidä kommentti erittäin tiiviinä, hauskana ja sarkastisena (1-2 iskevää virkettä + siististi rivitetty tulosblokki) "
    "ja julkaise se ajamalla /usr/bin/python3 /home/akseli/dailybotti_ai/publish_comment.py --stdin "
    "JSON-muodossa: {{\"job_id\":{job_id},\"kind\":\"{kind}\",\"action\":\"post\",\"html\":\"...\",\"summary_fi\":\"...\"}}. "
    "Lopeta 1-2 rivin kuittaukseen."
)

_STOP = False


def _handle_stop(signum: int, _frame: Any) -> None:
    global _STOP
    print(f"[INFO] Received signal {signum}, stopping cleanly.", flush=True)
    _STOP = True


def _discover_antigravity_server() -> tuple[int, str]:
    ls_files = sorted(glob.glob(os.path.expanduser("~/.gemini/antigravity/daemon/ls_*.json")))
    if not ls_files:
        raise RuntimeError("No Antigravity daemon ls_*.json file found")
    data = json.loads(Path(ls_files[-1]).read_text(encoding="utf-8"))
    return int(data["httpPort"]), str(data["csrfToken"])


def check_and_record_rate_limit(
    now_ts: float,
    cfg: dict[str, Any],
    wstate: dict[str, Any],
) -> tuple[bool, str | None]:
    """Check sliding 1h and 24h Antigravity trigger budgets. Records timestamp if allowed."""
    max_hour = int(cfg.get("max_runs_per_hour", 40))
    max_day = int(cfg.get("max_runs_per_day", 40))

    raw_ts = wstate.get("trigger_timestamps")
    timestamps: list[float] = [float(t) for t in raw_ts if isinstance(t, (int, float))] if isinstance(raw_ts, list) else []
    cutoff_day = now_ts - 86400.0
    cutoff_hour = now_ts - 3600.0
    timestamps = [t for t in timestamps if t >= cutoff_day]
    recent_hour = [t for t in timestamps if t >= cutoff_hour]

    if len(recent_hour) >= max_hour:
        wstate["trigger_timestamps"] = timestamps
        return False, f"rate limit exceeded ({len(recent_hour)}/{max_hour} per hour)"
    if len(timestamps) >= max_day:
        wstate["trigger_timestamps"] = timestamps
        return False, f"rate limit exceeded ({len(timestamps)}/{max_day} per day)"

    timestamps.append(now_ts)
    wstate["trigger_timestamps"] = timestamps
    return True, None


def _ag_request(http_port: int, csrf: str, method: str, payload: dict[str, Any], timeout: int = 15) -> dict[str, Any]:
    url = f"http://127.0.0.1:{http_port}/product.v1.ConversationService/{method}"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "x-antigravity-csrf-token": csrf,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw.strip() else {}


def trigger_antigravity_job(job: dict[str, Any], cfg: dict[str, Any]) -> str:
    http_port, csrf = _discover_antigravity_server()
    project_id = str(cfg.get("antigravity_project_id", "")).strip()
    job_id = int(job["id"])
    kind = str(job.get("kind", "unknown"))
    target_day = str(job.get("target_day") or "-")
    prompt_text = PROMPT_TEMPLATE.format(job_id=job_id, kind=kind, target_day=target_day)

    body: dict[str, Any] = {
        "title": f"Dailybotti AI ({kind} #{job_id})",
        "model": cfg.get("antigravity_model", "flash"),
        "tags": ["dailybotti-ai", kind],
        "prompt": [{"text": prompt_text}],
    }
    if project_id:
        body["projectId"] = project_id

    result = _ag_request(http_port, csrf, "CreateConversation", body)
    conv_id = str((result.get("conversation") or {}).get("id") or "")
    print(f"[INFO] Triggered Antigravity job #{job_id} ({kind}): conv_id={conv_id}", flush=True)
    if conv_id:
        try:
            _ag_request(
                http_port,
                csrf,
                "UpdateConversation",
                {"conversationId": conv_id, "annotations": {"archived": True}},
                timeout=10,
            )
        except Exception as exc:
            print(f"[WARN] Failed to archive conversation {conv_id}: {exc}", flush=True)
    return conv_id


def cleanup_finished_conversations(ag_req_fn: Any = None, discover_fn: Any = None) -> dict[str, int]:
    """Archive running and delete finished conversations tagged 'dailybotti-ai'."""
    discover = discover_fn or _discover_antigravity_server
    ag_req = ag_req_fn or _ag_request
    http_port, csrf = discover()
    res = ag_req(
        http_port,
        csrf,
        "ListConversations",
        {"pageSize": 50, "tags": ["dailybotti-ai"], "includeArchived": True},
    )
    convs = res.get("conversations") or []
    stats = {"deleted": 0, "archived": 0}
    for c in convs:
        meta = c.get("metadata") or {}
        tags = meta.get("tags") or []
        # Safety check: never touch sahkonhintavahti or any unrelated conversation.
        if "dailybotti-ai" not in tags:
            continue
        conv_id = str(c.get("id") or "")
        if not conv_id:
            continue
        run_state = str((c.get("state") or {}).get("runState") or "")
        archived = bool((c.get("annotations") or {}).get("archived"))
        if run_state == "RUN_STATE_IDLE":
            ag_req(http_port, csrf, "DeleteConversation", {"conversationId": conv_id})
            print(f"[INFO] Deleted finished conversation {conv_id}", flush=True)
            stats["deleted"] += 1
        elif not archived:
            ag_req(
                http_port,
                csrf,
                "UpdateConversation",
                {"conversationId": conv_id, "annotations": {"archived": True}},
            )
            stats["archived"] += 1
    return stats


def _report_job_status(env: dict[str, str], job_id: int, action: str, error_text: str) -> None:
    try:
        common.api_request(
            env,
            f"/ai/jobs/{job_id}/complete",
            method="POST",
            payload={"action": action, "error_text": error_text[:400]},
            timeout=15,
        )
    except Exception as exc:
        print(f"[WARN] Failed to report {action} for job #{job_id}: {exc}", flush=True)


def run_once(
    cfg: dict[str, Any] | None = None,
    env: dict[str, str] | None = None,
    now_ts: float | None = None,
    state_path: Path = common.WATCHER_STATE_PATH,
    trigger_fn: Any = None,
    cleanup_fn: Any = None,
) -> str:
    cfg = cfg if cfg is not None else common.load_config()
    env = env if env is not None else common.load_env()
    ts = time.time() if now_ts is None else now_ts

    if cleanup_fn is not None or trigger_fn is None:
        try:
            cleaner = cleanup_fn or cleanup_finished_conversations
            cleaner()
        except Exception as exc:
            print(f"[WARN] Conversation cleanup failed: {exc}", flush=True)

    resp = common.api_request(env, "/ai/jobs/next", method="GET", timeout=15)
    job = resp.get("job") if isinstance(resp, dict) else None
    if not job:
        return "idle"

    job_id = int(job["id"])
    kind = str(job.get("kind", ""))
    enabled_kinds = set(cfg.get("enabled_kinds") or [])
    if kind not in enabled_kinds:
        print(f"[INFO] Skipping job #{job_id}: kind '{kind}' disabled in config.json", flush=True)
        _report_job_status(env, job_id, "skip", f"kind '{kind}' disabled")
        return "skipped_disabled"

    wstate = common.read_json(state_path, default={})
    if not isinstance(wstate, dict):
        wstate = {}
    allowed, reason = check_and_record_rate_limit(ts, cfg, wstate)
    common.write_json_atomic(state_path, wstate)
    if not allowed:
        print(f"[WARN] Skipping job #{job_id}: {reason}", flush=True)
        _report_job_status(env, job_id, "skip", reason or "rate_limited")
        return "skipped_rate_limit"

    try:
        launcher = trigger_fn or trigger_antigravity_job
        launcher(job, cfg)
        return "triggered"
    except Exception as exc:
        print(f"[ERROR] Failed to trigger Antigravity for job #{job_id}: {exc}", flush=True)
        _report_job_status(env, job_id, "fail", str(exc))
        return "failed_trigger"


def main() -> int:
    signal.signal(signal.SIGTERM, _handle_stop)
    signal.signal(signal.SIGINT, _handle_stop)
    print("[INFO] dailybotti-ai watcher starting...", flush=True)
    while not _STOP:
        cfg = common.load_config()
        interval = max(10, int(cfg.get("poll_interval_sec", 30)))
        try:
            run_once(cfg=cfg)
        except Exception as exc:
            print(f"[ERROR] Watcher tick failed: {exc}", flush=True)
        for _ in range(interval):
            if _STOP:
                break
            time.sleep(1)
    print("[INFO] dailybotti-ai watcher stopped.", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
