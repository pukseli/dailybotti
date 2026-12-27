#!/usr/bin/env python3
"""Deploy dailybotti AI analyst scripts, AGY project config, and systemd user unit to neroluola."""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
REMOTE = "neroluola"
REMOTE_APP_DIR = "/home/akseli/dailybotti_ai"
REMOTE_UNIT_PATH = "/home/akseli/.config/systemd/user/dailybotti-ai.service"
PROJECT_ID = "d4117b07-71a1-4b07-8a1e-da117b077101"
REMOTE_PROJECT_PATH = f"/home/akseli/.gemini/config/projects/{PROJECT_ID}.json"

CODE_FILES = (
    "common.py",
    "collect_context.py",
    "query_db.py",
    "publish_comment.py",
    "watcher.py",
    "AGENTS.md",
    "config.default.json",
)

SYSTEMD_UNIT = """[Unit]
Description=Dailybotti AI Commentator and Analyst Watcher
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/home/akseli/dailybotti_ai
ExecStart=/usr/bin/python3 /home/akseli/dailybotti_ai/watcher.py
Restart=always
RestartSec=10
Environment=PYTHONUNBUFFERED=1
Environment=DAILYBOTTI_AI_HOME=/home/akseli/dailybotti_ai
Environment=DAILYBOTTI_AI_ENV=/home/akseli/dailybotti_ai/.env

[Install]
WantedBy=default.target
"""

PROJECT_CONFIG = {
    "id": PROJECT_ID,
    "name": "dailybotti_ai",
    "projectResources": {
        "resources": [
            {
                "folderUri": f"file://{REMOTE_APP_DIR}",
            }
        ]
    },
    "permissionGrants": {
        "v2Migrated": True,
    },
    "settings": {},
    "isWorkspaceOnly": False,
}


def run(cmd: list[str], input_bytes: bytes | None = None, check: bool = True) -> subprocess.CompletedProcess:
    print("+", " ".join(cmd), flush=True)
    return subprocess.run(cmd, input=input_bytes, check=check)


def _sync_code() -> None:
    run(["ssh", REMOTE, f"mkdir -p {REMOTE_APP_DIR} ~/.config/systemd/user ~/.gemini/config/projects"])
    src_paths = [str(HERE / name) for name in CODE_FILES]
    run(["scp", *src_paths, f"{REMOTE}:{REMOTE_APP_DIR}/"])
    run(
        [
            "ssh",
            REMOTE,
            (
                f"chmod 755 {REMOTE_APP_DIR}/collect_context.py {REMOTE_APP_DIR}/query_db.py "
                f"{REMOTE_APP_DIR}/publish_comment.py {REMOTE_APP_DIR}/watcher.py && "
                f"test -f {REMOTE_APP_DIR}/config.json || cp {REMOTE_APP_DIR}/config.default.json {REMOTE_APP_DIR}/config.json"
            ),
        ]
    )
    print(f"[OK] Synced scripts and AGENTS.md to {REMOTE}:{REMOTE_APP_DIR}/", flush=True)


def deploy_code_only() -> int:
    _sync_code()
    run(["ssh", REMOTE, f"cat > {REMOTE_UNIT_PATH}"], input_bytes=SYSTEMD_UNIT.encode("utf-8"))
    run(
        [
            "ssh",
            REMOTE,
            "systemctl --user daemon-reload && systemctl --user enable --now dailybotti-ai.service && systemctl --user restart dailybotti-ai.service",
        ]
    )
    print("[OK] Restarted dailybotti-ai.service.", flush=True)
    return 0


def deploy() -> int:
    _sync_code()
    project_bytes = (json.dumps(PROJECT_CONFIG, indent=2) + "\n").encode("utf-8")
    run(["ssh", REMOTE, f"cat > {REMOTE_PROJECT_PATH}"], input_bytes=project_bytes)
    print(f"[OK] Registered Antigravity project {PROJECT_ID} -> {REMOTE_APP_DIR}", flush=True)

    run(["ssh", REMOTE, f"cat > {REMOTE_UNIT_PATH}"], input_bytes=SYSTEMD_UNIT.encode("utf-8"))
    run(
        [
            "ssh",
            REMOTE,
            "systemctl --user daemon-reload && systemctl --user enable --now dailybotti-ai.service && systemctl --user restart dailybotti-ai.service",
        ]
    )
    print("[OK] Installed and started dailybotti-ai.service.", flush=True)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Deploy dailybotti AI watcher to neroluola.")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--deploy", action="store_true", help="Full deploy including AGY project and systemd unit")
    group.add_argument("--code-only", action="store_true", help="Sync scripts and restart watcher")
    args = parser.parse_args()
    if args.code_only:
        return deploy_code_only()
    return deploy()


if __name__ == "__main__":
    raise SystemExit(main())
