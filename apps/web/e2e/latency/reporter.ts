import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { aggregate, PROJECTS, TARGET_MS, TOPICS } from './stats';

/** An allowlist instead of a Playwright report. Never retain pages, request
 * bodies, fixture errors, URLs, account or market IDs, or individual samples. */
export default class LatencyReporter implements Reporter {
  private readonly results = new Map<string, TestResult>();

  printsToStdio() {
    return true;
  }

  onTestEnd(test: TestCase, result: TestResult) {
    this.results.set(test.parent.project()!.name, result);
  }

  async onEnd(run: FullResult) {
    if (process.argv.includes('--list')) return;
    const head =
      process.env.GITHUB_SHA ??
      execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const { summary, record } = report(head, this.results, run.status === 'passed');
    await mkdir('latency-results', { recursive: true });
    await writeFile('latency-results/summary.json', JSON.stringify(record, null, 2) + '\n');
    await writeFile('latency-results/summary.md', summary);
    process.stdout.write(summary);
    if (!record.passed) return { status: 'failed' as const };
  }
}

export function report(
  head: string,
  results: ReadonlyMap<string, Pick<TestResult, 'annotations' | 'status'>>,
  succeeded: boolean,
) {
  const commit = /^[0-9a-f]{40}$/.test(head) ? head : 'unknown';
  const rows = PROJECTS.flatMap((project) => {
    const result = results.get(project);
    return TOPICS.map((topic) => {
      const observations = (result?.annotations ?? [])
        .filter((a) => a.type === topic)
        .map((a) => (/^\d+$/.test(a.description ?? '') ? Number(a.description) : NaN));
      const stats = aggregate(topic, observations);
      return { project, ...stats, passed: result?.status === 'passed' && stats.passed };
    });
  });
  const passed = succeeded && rows.every((row) => row.passed);
  const summary = [
    '## 화면 반영 지연 · Chromium',
    '',
    `커밋 \`${commit}\` · 서버 확정부터 화면 반영까지 p95 ≤ ${String(TARGET_MS)} ms`,
    '',
    '| 화면 | 이벤트 | 표본 수 / 예정 | p95 (ms) | 최대 (ms) | 판정 |',
    '|---|---|---:|---:|---:|---|',
    ...rows.map(
      ({ project, topic, count, expected, p95Ms, maxMs, passed: ok }) =>
        `| ${project} | market:${topic} | ${String(count)} / ${String(expected)} | ${String(p95Ms ?? '—')} | ${String(maxMs ?? '—')} | ${ok ? '통과' : '미통과'} |`,
    ),
    '',
  ].join('\n');

  return { summary, record: { commit, passed, targetMs: TARGET_MS, rows } };
}
