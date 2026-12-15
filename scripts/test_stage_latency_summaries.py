"""Local artifact fixtures only. Never invoke the GitHub CLI."""

import io
import json
import os
from pathlib import Path
import runpy
import subprocess
import unittest
import zipfile
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from unittest.mock import patch


SCRIPT = Path(__file__).with_name("stage-latency-summaries.py")
ENV = {
    "GH_TOKEN": "fixture",
    "GITHUB_SHA": "a" * 40,
    "GITHUB_REPOSITORY": "example/test",
    "GITHUB_EVENT_NAME": "push",
}
NOW = datetime.now(timezone.utc) - timedelta(days=1)


def stamp(offset):
    return (NOW + timedelta(minutes=offset)).strftime("%Y-%m-%dT%H:%M:%SZ")


def archive(doc, name="summary.json", extra=None):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(name, doc if isinstance(doc, str) else json.dumps(doc))
        z.writestr("summary.md", "irrelevant")
        if extra:
            z.writestr(extra, "ignored")
    return data.getvalue()


class Stage(unittest.TestCase):
    def setUp(self):
        self.runs = []
        self.artifacts = {}
        self.archives = {}
        self.requests = []
        self.add(1)

    def add(self, n):
        sha = f"{n:040x}"
        repo = {"full_name": ENV["GITHUB_REPOSITORY"]}
        origin = dict(id=n, head_sha=sha, head_branch="main")
        self.runs.append(dict(**origin, event="push", repository=repo,
                              head_repository=repo, path=".github/workflows/ci.yml"))
        self.artifacts[n] = dict(id=n, expired=False, created_at=stamp(n),
                                 expires_at=stamp(10000), workflow_run=origin,
                                 name="latency-summary-" + sha, size_in_bytes=1024)
        rows = [
            dict(project=project, topic=topic, count=count, expected=count,
                 p95Ms=ms, maxMs=1200, passed=True)
            for project, ms in [("mobile-375", 1000), ("desktop-1280", 160)]
            for topic, count in [("book", 40), ("trade", 20)]
        ]
        self.doc = dict(commit=sha, passed=True, targetMs=1000, rows=rows)
        self.archives[n] = archive(self.doc)

    def gh(self, args, **options):
        self.requests.append((args, options))
        path = args[-1].split("/actions/")[-1]
        if path.startswith("workflows/"):
            data = json.dumps({"workflow_runs": self.runs}).encode()
        elif path.startswith("runs/"):
            artifact = self.artifacts[int(path.split("/")[1])]
            data = json.dumps({"artifacts": [{"name": "other"}, artifact]}).encode()
        else:
            data = self.archives[int(path.split("/")[1])]
        return subprocess.CompletedProcess(args, 0, data)

    def stage(self, **env):
        output = io.StringIO()
        with patch.dict(os.environ, {**ENV, **env}), redirect_stdout(output), \
                patch("subprocess.run", side_effect=self.gh):
            runpy.run_path(str(SCRIPT), run_name="__main__")
        return json.loads(output.getvalue())

    def test_exact_output_and_bounded_requests(self):
        self.assertEqual(self.stage(), [{
            "commit": self.doc["commit"], "passed": True,
            "createdAt": stamp(1)[:-1] + ".000Z",
            "mobile": {"count": 20, "p95Ms": 1000, "maxMs": 1200},
            "desktop": {"count": 20, "p95Ms": 160, "maxMs": 1200},
        }])
        self.assertEqual(len(self.requests), 3)
        self.assertIn("workflows/ci.yml/runs?event=push&branch=main", self.requests[0][0][-1])
        for args, options in self.requests:
            self.assertEqual(args[:4], ["gh", "api", "--hostname", "github.com"])
            self.assertNotIn("fixture", " ".join(args))
            self.assertTrue(0 < options["timeout"] <= 5)
            self.assertEqual(options["stderr"], subprocess.DEVNULL)

    def test_preserves_slow_result_and_nulls_only_incomplete_measurement(self):
        self.doc["passed"] = False
        self.doc["rows"][1].update(p95Ms=1100, passed=False)
        for count in (0, 19, 20, 21):
            self.doc["rows"][3].update(p95Ms=None, count=count, maxMs=200 if count else None,
                                       passed=False)
            self.archives[1] = archive(self.doc)
            row, = self.stage()
            self.assertFalse(row["passed"])
            self.assertIsNone(row["desktop"])
            self.assertEqual(row["mobile"]["p95Ms"], 1100)

    def test_rejects_wrong_schema_aggregate_or_archive(self):
        bad = [
            b"invalid", archive(self.doc, "nested/summary.json"),
            archive(self.doc, extra="../extra"), archive(" " * 8193),
            archive({**self.doc, "commit": "b" * 40}), archive({**self.doc, "targetMs": 5000}),
            archive({**self.doc, "passed": 1}), archive({**self.doc, "samples": []}),
            archive('{"passed":false,' + json.dumps(self.doc)[1:]),
        ]
        for change in [
            {"topic": "trade", "count": 20, "expected": 20}, {"project": "other"},
            {"expected": 20}, {"count": 39}, {"count": 41}, {"p95Ms": True},
            {"p95Ms": -1}, {"p95Ms": 1001}, {"maxMs": 900}, {"passed": False},
            {"maxMs": 2**53}, {"p95Ms": None}, {"samples": []},
        ]:
            rows = [{**self.doc["rows"][0], **change}, *self.doc["rows"][1:]]
            bad.append(archive({**self.doc, "rows": rows}))
        for data in bad:
            self.archives[1] = data
            self.assertEqual(self.stage(), [])

    def test_skips_unrelated_runs_before_listing_artifacts(self):
        for env in ({"GH_TOKEN": ""}, {"GITHUB_SHA": "invalid"},
                    {"GITHUB_EVENT_NAME": "pull_request"}):
            self.assertEqual(self.stage(**env), [])
        self.assertEqual(self.requests, [])
        run = self.runs[0]
        self.runs = [{**run, **change} for change in [
            {"event": "pull_request"}, {"head_branch": "other"}, {"path": "other.yml"},
            {"head_repository": {"full_name": "fork/test"}}, {"head_sha": "invalid"},
        ]]
        self.assertEqual(self.stage(), [])
        self.assertEqual(len(self.requests), 1)

    def test_invalid_artifact_metadata_is_never_downloaded(self):
        artifact = self.artifacts[1]
        for change in [
            {"expired": True}, {"expires_at": stamp(1)}, {"name": "wrong"},
            {"created_at": "bad"}, {"size_in_bytes": 1000000},
            {"workflow_run": {**artifact["workflow_run"], "id": 2}},
            {"workflow_run": {**artifact["workflow_run"], "head_sha": "b" * 40}},
        ]:
            self.artifacts[1] = {**artifact, **change}
            self.assertEqual(self.stage(), [])
        self.assertFalse(any(args[-1].endswith("/zip") for args, _ in self.requests))

    def test_latest_ten_by_artifact_time_skip_bad_run_and_bound_history(self):
        for n in range(2, 23):
            self.add(n)
        self.archives[20] = b"invalid"
        self.assertEqual([row["commit"] for row in self.stage()],
                         [f"{n:040x}" for n in range(19, 9, -1)])
        self.assertEqual(len(self.requests), 1 + 20 + 11)

    def test_slow_listings_leave_time_for_the_newest_downloads(self):
        for n in range(2, 8):
            self.add(n)
        self.runs.reverse()
        elapsed = 0
        fixture = self.gh

        def slow_request(args, **options):
            nonlocal elapsed
            response = fixture(args, **options)
            elapsed += min(4.5, options["timeout"])
            if options["timeout"] < 4.5:
                raise subprocess.TimeoutExpired("fixture", options["timeout"])
            return response

        with patch("time.monotonic", side_effect=lambda: elapsed), \
                patch.object(self, "gh", side_effect=slow_request):
            result = self.stage()
        self.assertEqual([row["commit"] for row in result], [f"{n:040x}" for n in (7, 6)])
        self.assertEqual(elapsed, 30)

    def test_unavailable_and_timeout_are_empty_without_diagnostics(self):
        with patch.object(self, "gh", side_effect=subprocess.TimeoutExpired("fixture", 5)):
            self.assertEqual(self.stage(), [])
        with patch("time.monotonic", side_effect=[0, 1, 31]):
            self.assertEqual(self.stage(), [])
        self.assertEqual(len(self.requests), 1)


if __name__ == "__main__":
    unittest.main()
