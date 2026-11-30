#!/usr/bin/env python3
"""Apply an explicitly provided recruiting configuration to the server environment."""

import argparse
import json
import os
import re
import sys
import tempfile
from pathlib import Path


def parse_config(raw: bytes) -> dict[str, str]:
    config = json.loads(raw)
    if not isinstance(config, dict) or set(config) != {"openings", "admins"}:
        raise ValueError("expected openings and admins in the recruiting configuration")
    openings, admins = config["openings"], config["admins"]
    if not isinstance(openings, list) or not isinstance(admins, list):
        raise ValueError("openings and admins must be arrays")
    if openings and not admins:
        raise ValueError("opening positions requires at least one recruiting administrator")

    ids: set[str] = set()
    jobs: list[dict[str, str]] = []
    for opening in openings:
        if not isinstance(opening, dict) or set(opening) != {"id", "title"}:
            raise ValueError("each opening requires an id and a title")
        job_id, title = opening["id"], opening["title"]
        if not isinstance(job_id, str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,99}", job_id) or job_id in ids:
            raise ValueError("opening IDs must be valid and unique")
        if not isinstance(title, str) or not 1 <= len(title.strip()) <= 120 or len(title.splitlines()) != 1:
            raise ValueError("opening titles must be single lines of at most 120 characters")
        jobs.append({"id": job_id, "title": title.strip()})
        ids.add(job_id)

    accounts: list[str] = []
    for account in admins:
        if not isinstance(account, str) or not re.fullmatch(r"[^\s,\x00-\x1f'\\]{1,254}", account.strip()):
            raise ValueError("administrator entries must be individual usernames or email addresses")
        accounts.append(account.strip())

    # Keep each value literal in Compose and preserve apostrophes in job titles.
    jobs_json = json.dumps(jobs, separators=(",", ":")).replace("'", r"\u0027")
    return {
        "CATSCO_RECRUITING_OPENINGS": f"'{jobs_json}'",
        "CATSCO_RECRUITING_ADMINS": f"'{','.join(accounts)}'",
    }


def update_file(env_file: Path, raw: bytes) -> None:
    updates = parse_config(raw)
    lines = env_file.read_text(encoding="utf-8").splitlines()
    kept = [line for line in lines if line.partition("=")[0].strip().removeprefix("export ").strip() not in updates]
    kept.extend(f"{key}={value}" for key, value in updates.items())
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", newline="\n", dir=env_file.parent,
            prefix=f".{env_file.name}.", suffix=".tmp", delete=False,
        ) as handle:
            temporary = Path(handle.name)
            handle.write("\n".join(kept) + "\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temporary, 0o600)
        os.replace(temporary, env_file)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("env_file", type=Path)
    args = parser.parse_args()
    try:
        update_file(args.env_file, sys.stdin.buffer.read())
    except (OSError, ValueError) as error:
        raise SystemExit(f"failed to apply recruiting configuration: {error}") from error


if __name__ == "__main__":
    main()
