#!/usr/bin/env python3
"""ecs-bill-reconcile.py - compare quote-settled ECS rentals with the provider bill.

Purpose
  Rentals settle from the quoted price when the provider usage-detail bill is not
  published yet; that bill appears days later, and it may keep filling in. This
  tool re-reads the provider bill and reports the difference per machine so a quote
  settlement can be reconciled against what the cloud actually charged.

Contract
  Read-only. It never writes the database, never calls a mutating cloud API and
  never adjusts credits.

  status per machine:
    pending   the provider has no bill row for this resource yet
    partial   bill rows cover less than --min-coverage of the delivered time, so a
              difference proves nothing yet (the provider is still publishing)
    match     coverage is complete and the amount is within tolerance
    mismatch  coverage is complete and the amount differs beyond tolerance

  Exit code 0 means no mismatch; 1 means at least one mismatch; 2 is a usage or
  environment error.

Environment
  OC_DB_DSN              Postgres DSN. Read from --env-file when not exported.
  CATSCO_ECS_CONTAINER   Server container with the bill CLI (default catscompany_prod-server-1)
  CATSCO_ECS_BILL_CLI    CLI name inside the container (default ctyun-rental-cli)

Units
  1 credit = 1,000,000 units = CNY 0.01, so CNY 1 = 100,000,000 units.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone

UNITS_PER_CREDIT = 1_000_000
UNITS_PER_YUAN = 100_000_000
# The provider numbers an on-demand cycle in Beijing time, like the platform does.
BILLING_TZ = timezone(timedelta(hours=8))
DEFAULT_CONTAINER = "catscompany_prod-server-1"
DEFAULT_CLI = "ctyun-rental-cli"


def parse_env_file(text: str) -> dict:
    """Parse KEY=VALUE lines, ignoring comments and surrounding quotes."""
    values = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def split_dsn(dsn: str) -> tuple[str, str]:
    """psql rejects ?search_path=..., so peel it off and return it separately."""
    schema = ""
    match = re.search(r"[?&]search_path=([^&]*)", dsn)
    if match:
        schema = match.group(1)
    return dsn.split("?", 1)[0], schema


def units_from_yuan(value) -> int:
    """Convert a provider amount in CNY to platform units."""
    try:
        amount = float(str(value).strip() or 0)
    except (TypeError, ValueError):
        return 0
    if amount <= 0:
        return 0
    return int(round(amount * UNITS_PER_YUAN))


def parse_stamp(value) -> datetime | None:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone(timezone.utc)
    except ValueError:
        return None


def cycles_for(ready_at, released_at) -> list[str]:
    """Billing cycles that can hold usage for this machine, oldest first.

    The provider numbers an on-demand cycle by the month it is published, which is
    the month after the usage, so the month after release is always included.
    """
    stamps = [s for s in (parse_stamp(ready_at), parse_stamp(released_at)) if s]
    if not stamps:
        return []
    first = min(stamps).astimezone(BILLING_TZ)
    last = max(stamps).astimezone(BILLING_TZ)
    cycles = []
    year, month = first.year, first.month
    while (year, month) <= (last.year, last.month):
        cycles.append(f"{year:04d}{month:02d}")
        month += 1
        if month > 12:
            year, month = year + 1, 1
    cycles.append(f"{last.year + (1 if last.month == 12 else 0):04d}{(last.month % 12) + 1:02d}")
    return cycles


def parse_consume_seconds(text) -> int:
    """Seconds covered by a 'YYYY-MM-DD HH:MM:SS - YYYY-MM-DD HH:MM:SS' bill row."""
    parts = str(text or "").split(" - ")
    if len(parts) != 2:
        return 0
    stamps = []
    for part in parts:
        try:
            stamps.append(datetime.strptime(part.strip(), "%Y-%m-%d %H:%M:%S"))
        except ValueError:
            return 0
    delta = (stamps[1] - stamps[0]).total_seconds()
    return int(delta) if delta > 0 else 0


def summarize_machine(rows) -> tuple[int, int]:
    """Return (units, covered seconds) for the bill rows of one machine."""
    units = 0
    seconds = 0
    for row in rows:
        units += units_from_yuan(row.get("payableAmount"))
        seconds += parse_consume_seconds(row.get("consumeDate"))
    return units, seconds


def delivered_seconds(ready_at, released_at) -> int:
    """Seconds between delivery and release, which is what the quote charged for."""
    start, end = parse_stamp(ready_at), parse_stamp(released_at)
    if not start or not end:
        return 0
    seconds = int((end - start).total_seconds())
    return seconds if seconds > 0 else 0


def classify(cloud_units: int, quote_units: int, covered: int, delivered: int,
             tolerance: int, min_coverage: float) -> str:
    if cloud_units <= 0:
        return "pending"
    if delivered > 0 and covered < delivered * min_coverage:
        return "partial"
    return "match" if abs(cloud_units - quote_units) <= tolerance else "mismatch"


def render(entries) -> str:
    header = (f"{'rental':38s} {'#':>2s} {'flavor':16s} {'quote_units':>12s} "
              f"{'cloud_units':>12s} {'covered_s':>10s} {'delivered_s':>11s} {'diff':>12s} status")
    lines = [header, "-" * len(header)]
    for entry in entries:
        diff = entry["cloud_units"] - entry["quote_units"]
        lines.append(
            f"{entry['rental']:38s} {entry['index']:2d} {entry['flavor'][:16]:16s} "
            f"{entry['quote_units']:12,d} {entry['cloud_units']:12,d} "
            f"{entry['covered_seconds']:10,d} {entry['delivered_seconds']:11,d} "
            f"{diff:12,d} {entry['status']}"
        )
    return "\n".join(lines)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Reconcile quote-settled ECS rentals with the provider bill.")
    parser.add_argument("--env-file", help="file holding OC_DB_DSN, usually the production env file")
    parser.add_argument("--dsn", help="Postgres DSN; overrides the environment")
    parser.add_argument("--container", default=os.environ.get("CATSCO_ECS_CONTAINER", DEFAULT_CONTAINER))
    parser.add_argument("--cli", default=os.environ.get("CATSCO_ECS_BILL_CLI", DEFAULT_CLI))
    parser.add_argument("--tolerance-units", type=int, default=0,
                        help="absolute difference still counted as a match")
    parser.add_argument("--min-coverage", type=float, default=0.9,
                        help="share of the delivered time the bill must cover before a difference counts")
    parser.add_argument("--json", action="store_true", help="emit machine-readable JSON")
    parser.add_argument("--limit", type=int, default=200, help="maximum machines to inspect")
    args = parser.parse_args(argv)

    dsn = args.dsn or os.environ.get("OC_DB_DSN", "")
    if not dsn and args.env_file:
        try:
            with open(args.env_file, encoding="utf-8", errors="ignore") as handle:
                dsn = parse_env_file(handle.read()).get("OC_DB_DSN", "")
        except OSError as exc:
            print(f"error: cannot read {args.env_file}: {exc}", file=sys.stderr)
            return 2
    if not dsn:
        print("error: OC_DB_DSN is required; export it or pass --env-file/--dsn", file=sys.stderr)
        return 2
    dsn, schema = split_dsn(dsn)

    query = (
        "select r.id, idx - 1,"
        " coalesce(m->'spec'->>'flavor',''), coalesce(m->'cloud'->>'resource_id',''),"
        " coalesce(m->>'charged_units','0'), coalesce(m->>'ready_at',''), coalesce(m->>'released_at','')"
        " from ecs_rentals r,"
        " jsonb_array_elements(r.document->'machines') with ordinality as t(m, idx)"
        " where r.document->'machines' @> '[{\"billed\": true, \"bill_source\": \"quote\"}]'"
        " order by r.created_at desc"
        f" limit {int(args.limit)}"
    )
    env = dict(os.environ)
    if schema:
        env["PGOPTIONS"] = f"-c search_path={schema}"
    try:
        raw = subprocess.run(["psql", dsn, "-At", "-F", "\t", "-c", query],
                             capture_output=True, text=True, timeout=120, env=env)
    except (OSError, subprocess.TimeoutExpired) as exc:
        print(f"error: psql failed: {exc}", file=sys.stderr)
        return 2
    if raw.returncode != 0:
        print(f"error: psql exited {raw.returncode}: {(raw.stderr or '').strip()[:300]}", file=sys.stderr)
        return 2

    entries = []
    for line in raw.stdout.strip().splitlines():
        rental, index, flavor, resource_id, charged, ready_at, released_at = \
            (line.split("\t") + [""] * 7)[:7]
        delivered = delivered_seconds(ready_at, released_at)
        cloud_units = 0
        covered = 0
        if resource_id:
            for cycle in cycles_for(ready_at, released_at):
                try:
                    out = subprocess.run(
                        ["docker", "exec", args.container, args.cli, "bill", "QueryUsageDetailBill",
                         "--billMode", "2", "--billingCycleId", cycle, "--resourceId", resource_id,
                         "--pageNo", "1", "--pageSize", "200"],
                        capture_output=True, text=True, timeout=120)
                except (OSError, subprocess.TimeoutExpired) as exc:
                    print(f"warn: {rental} cycle {cycle}: {exc}", file=sys.stderr)
                    continue
                try:
                    payload = json.loads(out.stdout or "{}")
                except ValueError:
                    print(f"warn: {rental} cycle {cycle}: unparsable bill response", file=sys.stderr)
                    continue
                rows = (payload.get("returnObj") or {}).get("result") or []
                units, seconds = summarize_machine(rows)
                cloud_units += units
                covered += seconds
        quote_units = int(charged or 0)
        entries.append({
            "rental": rental,
            "index": int(index or 0),
            "flavor": flavor,
            "resource_id": resource_id,
            "quote_units": quote_units,
            "cloud_units": cloud_units,
            "covered_seconds": covered,
            "delivered_seconds": delivered,
            "status": classify(cloud_units, quote_units, covered, delivered,
                               args.tolerance_units, args.min_coverage),
        })

    totals = {
        "machines": len(entries),
        "quote_units": sum(e["quote_units"] for e in entries),
        "cloud_units": sum(e["cloud_units"] for e in entries),
    }
    for status in ("pending", "partial", "match", "mismatch"):
        totals[status] = sum(1 for e in entries if e["status"] == status)

    if args.json:
        print(json.dumps({"entries": entries, "totals": totals}, ensure_ascii=False, indent=2))
    else:
        print(render(entries) if entries else "no quote-settled machines to reconcile")
        print(f"\nmachines={totals['machines']} pending={totals['pending']} partial={totals['partial']} "
              f"match={totals['match']} mismatch={totals['mismatch']} "
              f"quote_units={totals['quote_units']:,} cloud_units={totals['cloud_units']:,}")
        if totals["pending"] or totals["partial"]:
            print("pending/partial machines are waiting on the provider bill; run this again later")
    return 1 if totals["mismatch"] else 0


if __name__ == "__main__":
    sys.exit(main())
