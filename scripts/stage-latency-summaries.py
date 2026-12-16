"""Stage only #431's aggregate screen timings from recent main CI artifacts."""

import io
import json
import os
import re
import subprocess
import time
import zipfile
from datetime import datetime, timezone


PROJECTS = {"mobile-375": "mobile", "desktop-1280": "desktop"}
EXPECTED = {"book": 40, "trade": 20}
TARGET_MS = 1000
MAX_ZIP = 64 * 1024
DOWNLOAD_RESERVE_SECONDS = 10
SHA = re.compile(r"[0-9a-f]{40}")


def require(ok):
    if not ok:
        raise ValueError("invalid latency evidence")


def integer(value, low=0, high=2**53 - 1):
    return type(value) is int and low <= value <= high


def unique_object(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs))
    return obj


def utc(value):
    require(re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z", value))
    fmt = "%Y-%m-%dT%H:%M:%S.%fZ" if "." in value else "%Y-%m-%dT%H:%M:%SZ"
    return datetime.strptime(value, fmt).replace(tzinfo=timezone.utc)


def summary(data, sha, created):
    # Read in memory. Never extract files, follow paths or export Markdown.
    require(len(data) <= MAX_ZIP)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = archive.namelist()
        require(len(names) == len(set(names)) and set(names) <= {"summary.json", "summary.md"})
        info = archive.getinfo("summary.json")
        require(info.file_size <= 8192 and not info.flag_bits & 1)
        require(info.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED))
        doc = json.loads(archive.read(info).decode("utf-8"), object_pairs_hook=unique_object)
    require(set(doc) == {"commit", "passed", "targetMs", "rows"})
    require(doc["commit"] == sha and SHA.fullmatch(sha))
    require(integer(doc["targetMs"]) and doc["targetMs"] == TARGET_MS)
    require(type(doc["passed"]) is bool and isinstance(doc["rows"], list) and len(doc["rows"]) == 4)
    result = {
        "commit": sha,
        "createdAt": created.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "passed": doc["passed"],
    }
    remaining = {(p, t) for p in PROJECTS for t in EXPECTED}
    project_passed = {}
    for row in doc["rows"]:
        require(set(row) == {"project", "topic", "count", "expected", "p95Ms", "maxMs", "passed"})
        project, topic = row["project"], row["topic"]
        remaining.remove((project, topic))
        expected = EXPECTED[topic]
        count, p95, peak = row["count"], row["p95Ms"], row["maxMs"]
        require(integer(row["expected"]) and row["expected"] == expected)
        require(integer(count))
        require(integer(peak) if count else peak is None)
        require(p95 is None or (count == expected and integer(p95, high=peak)))
        # A failed test may still have valid measurements, including p95 > 1s.
        require(type(row["passed"]) is bool and (not doc["passed"] or row["passed"]))
        if p95 is not None and p95 <= TARGET_MS:
            # Both topics share the same Playwright project outcome.
            require(project_passed.setdefault(project, row["passed"]) == row["passed"])
        else:
            require(not row["passed"])
        if topic == "trade":
            result[PROJECTS[project]] = (
                None if p95 is None else {"count": count, "p95Ms": p95, "maxMs": peak}
            )
    return result


def collect():
    repo = os.environ["GITHUB_REPOSITORY"]
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_.-]+", repo))
    require(repo.split("/")[1] not in (".", ".."))
    require(SHA.fullmatch(os.environ["GITHUB_SHA"]) and os.environ.get("GH_TOKEN"))
    require(os.environ.get("GITHUB_EVENT_NAME", "push") in ("push", "workflow_dispatch"))
    deadline = time.monotonic() + 30

    def api(path, *, reserve=0):
        remaining = deadline - reserve - time.monotonic()
        if remaining <= 0:
            raise TimeoutError()
        return subprocess.run(
            ["gh", "api", "--hostname", "github.com", f"repos/{repo}/actions/{path}"],
            stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdout=subprocess.PIPE,
            check=True, timeout=min(5, remaining),
        ).stdout

    # Only use per-run artifact listings. A PR can upload a matching name.
    runs = json.loads(api("workflows/ci.yml/runs?event=push&branch=main&per_page=20"))["workflow_runs"]
    candidates = []
    now = datetime.now(timezone.utc)
    for run in runs[:20]:
        try:
            require(run["event"] == "push" and run["head_branch"] == "main")
            require(run["path"] == ".github/workflows/ci.yml")
            require(run["head_repository"]["full_name"] == run["repository"]["full_name"] == repo)
            run_id, sha = run["id"], run["head_sha"]
            require(integer(run_id, 1) and SHA.fullmatch(sha))
            name = "latency-summary-" + sha
            # Leave time for two full download attempts even if older listings stall.
            path = f"runs/{run_id}/artifacts?name={name}&per_page=20"
            listing = json.loads(api(path, reserve=DOWNLOAD_RESERVE_SECONDS))
            artifact, = (a for a in listing["artifacts"] if a["name"] == name)
            origin = artifact["workflow_run"]
            require(origin["id"] == run_id and origin["head_sha"] == sha and origin["head_branch"] == "main")
            require(artifact["name"] == name and artifact["expired"] is False)
            require(integer(artifact["id"], 1) and integer(artifact["size_in_bytes"], 1, MAX_ZIP))
            created = utc(artifact["created_at"])
            require(created <= now < utc(artifact["expires_at"]))
            candidates.append((created, artifact["id"], sha))
        except TimeoutError:
            break
        except Exception:
            # Optional evidence. Missing/expired runs must not expose CLI errors.
            continue

    staged = {}
    for created, artifact_id, sha in sorted(candidates, reverse=True):
        if sha in staged:
            continue
        try:
            staged[sha] = summary(api(f"artifacts/{artifact_id}/zip"), sha, created)
        except TimeoutError:
            break
        except Exception:
            continue
        if len(staged) == 10:
            break
    return list(staged.values())


if __name__ == "__main__":
    try:
        rows = collect()
    except Exception:
        rows = []
    print(json.dumps(rows, separators=(",", ":")))
