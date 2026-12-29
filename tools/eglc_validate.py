#!/usr/bin/env python3
"""Validate an EGLC 0.17.0 JSONL log file against the SDK record schema.

Usage:
    python3 eglc_validate.py <file.jsonl> [--schema <eglc-log.schema.json>] [--json]

Checks:
  * every non-empty line parses as one JSON object;
  * required EGLC record fields are present with the right shape;
  * `level` is one of the six EGLC levels;
  * `fields` is a JSON object;
  * when `jsonschema` is installed, the record is validated against the
    official schema file (SDK/schema/eglc-log.schema.json).

Exit code 0 = all records valid; 1 = at least one invalid line or unreadable file.
"""

import argparse
import json
import sys
from collections import Counter

REQUIRED_FIELDS = [
    "seq", "ts_ns", "ts", "level", "target", "message", "fields",
    "file", "line", "thread",
]
LEVELS = {"trace", "debug", "info", "warn", "error", "fatal"}


def load_schema(path):
    if not path:
        return None
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except OSError as exc:
        print(f"warning: cannot read schema {path}: {exc}", file=sys.stderr)
        return None


def main():
    parser = argparse.ArgumentParser(description="Validate EGLC JSONL records")
    parser.add_argument("file", help="JSONL log file to validate")
    parser.add_argument("--schema", help="path to eglc-log.schema.json")
    parser.add_argument("--json", action="store_true", help="machine-readable summary")
    args = parser.parse_args()

    schema = load_schema(args.schema)
    validator = None
    if schema is not None:
        try:
            import jsonschema  # type: ignore

            validator = jsonschema.Draft202012Validator(schema)
        except ImportError:
            print("warning: jsonschema not installed; falling back to structural checks",
                  file=sys.stderr)

    errors = []
    levels = Counter()
    targets = Counter()
    count = 0

    try:
        fh = open(args.file, encoding="utf-8")
    except OSError as exc:
        print(f"error: cannot open {args.file}: {exc}", file=sys.stderr)
        return 1

    with fh:
        for lineno, raw in enumerate(fh, start=1):
            if not raw.strip():
                continue
            count += 1
            try:
                record = json.loads(raw)
            except json.JSONDecodeError as exc:
                errors.append((lineno, f"invalid JSON: {exc}"))
                continue
            if not isinstance(record, dict):
                errors.append((lineno, "record is not a JSON object"))
                continue

            missing = [k for k in REQUIRED_FIELDS if k not in record]
            if missing:
                errors.append((lineno, f"missing fields: {missing}"))

            level = record.get("level")
            if level not in LEVELS:
                errors.append((lineno, f"invalid level: {level!r}"))
            else:
                levels[level] += 1

            target = record.get("target")
            if isinstance(target, str):
                targets[target] += 1

            fields = record.get("fields")
            if fields is not None and not isinstance(fields, dict):
                errors.append((lineno, "fields is not a JSON object"))

            if validator is not None:
                for err in validator.iter_errors(record):
                    errors.append((lineno, f"schema: {err.message}"))

    summary = {
        "file": args.file,
        "records": count,
        "valid": count - len({e[0] for e in errors}),
        "errors": len(errors),
        "level_distribution": dict(levels),
        "target_distribution": dict(targets),
    }
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(f"file: {args.file}")
        print(f"records: {count}  valid: {summary['valid']}  errors: {len(errors)}")
        print(f"levels: {dict(levels)}")
        print(f"targets: {dict(targets)}")
        for lineno, message in errors[:20]:
            print(f"  line {lineno}: {message}")
        if len(errors) > 20:
            print(f"  ... {len(errors) - 20} more errors")

    return 0 if not errors else 1


if __name__ == "__main__":
    sys.exit(main())
