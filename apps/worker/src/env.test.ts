import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';
import { SHUTDOWN_TIMEOUT_MS } from './shutdown.js';

const required = {
  REDIS_URL: 'redis://localhost:6379',
  DATABASE_URL: 'postgres://buddha_app:buddha@localhost:5432/buddha',
};

describe('parseEnv', () => {
  it('keeps keys out of shared env files and lets the shutdown watchdog fire before the container is killed', () => {
    const read = (path: string) =>
      readFileSync(new URL('../../../' + path, import.meta.url), 'utf8');
    expect(read('.env.example')).not.toMatch(/^\s*ANTHROPIC_API_KEY=/m);
    const compose = read('deploy/compose.yaml');
    const worker = compose.split('\n  worker:')[1]!.split('\n  migrate:')[0]!;
    expect(worker).toContain('ANTHROPIC_API_KEY:');
    expect(compose.replace(worker, '')).not.toContain('ANTHROPIC_API_KEY');
    expect(read('.env.example')).not.toMatch(/^\s*COLLECTION_KEYS_BASE64=/m);
    expect(worker).toContain('COLLECTION_KEYS_BASE64:');
    expect(compose.replace(worker, '')).not.toContain('COLLECTION_KEYS_BASE64');
    const seconds = Number(worker.match(/stop_grace_period: (\d+)s/)?.[1]);
    expect(seconds * 1000).toBeGreaterThan(SHUTDOWN_TIMEOUT_MS);
  });

  it('accepts the documented .env.example values', () => {
    expect(parseEnv({ ...required, NODE_ENV: 'test' })).toMatchObject({
      NODE_ENV: 'test',
      REDIS_URL: 'redis://localhost:6379',
    });
  });

  it('defaults NODE_ENV to development', () => {
    expect(parseEnv(required).NODE_ENV).toBe('development');
  });

  it('boots without an Anthropic key and never enables fake generation by default', () => {
    for (const key of [undefined, '', '   ']) {
      const env = parseEnv({ ...required, NODE_ENV: 'production', ANTHROPIC_API_KEY: key });
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.CLAUDE_FAKE_RESPONSES).toBe(false);
    }
    expect(parseEnv({ ...required, ANTHROPIC_API_KEY: '  fixture  ' }).ANTHROPIC_API_KEY).toBe(
      'fixture',
    );
  });

  it('accepts fake responses only in development and test', () => {
    for (const NODE_ENV of ['development', 'test']) {
      const env = parseEnv({ ...required, NODE_ENV, CLAUDE_FAKE_RESPONSES: 'true' });
      expect(env.CLAUDE_FAKE_RESPONSES).toBe(true);
    }
    const prod = { ...required, NODE_ENV: 'production', ANTHROPIC_API_KEY: 'private-fixture' };
    expect(parseEnv({ ...prod, CLAUDE_FAKE_RESPONSES: 'false' }).CLAUDE_FAKE_RESPONSES).toBe(false);
    for (const value of ['true', '1', 'invalid']) {
      const parse = () => parseEnv({ ...prod, CLAUDE_FAKE_RESPONSES: value });
      expect(parse).toThrow(/CLAUDE_FAKE_RESPONSES/);
      expect(parse).not.toThrow(/private-fixture/);
    }
  });

  it('rejects a non-redis URL and names the offending key', () => {
    expect(() => parseEnv({ ...required, REDIS_URL: 'http://localhost' })).toThrow(/REDIS_URL/);
  });

  it('takes the media store’s keys as the API does, refusing the local directory in production (#46)', () => {
    expect(parseEnv(required).MEDIA_STORAGE).toBeUndefined();
    expect(parseEnv(required).MEDIA_S3_BUCKET).toBeUndefined();
    expect(parseEnv({ ...required, MEDIA_S3_BUCKET: 'tf-buddha-prod-media' }).MEDIA_S3_BUCKET).toBe(
      'tf-buddha-prod-media',
    );
    expect(() => parseEnv({ ...required, NODE_ENV: 'production', MEDIA_STORAGE: 'local' })).toThrow(
      /MEDIA_STORAGE/,
    );
    expect(() => parseEnv({ ...required, MEDIA_S3_SECRET_ACCESS_KEY: 's' })).toThrow(
      /MEDIA_S3_ACCESS_KEY_ID/,
    );
  });

  it('rejects a missing DATABASE_URL', () => {
    expect(() => parseEnv({ REDIS_URL: required.REDIS_URL })).toThrow(/DATABASE_URL/);
  });

  it('defaults the health server to localhost:4100 (what the e2e runner polls)', () => {
    expect(parseEnv(required)).toMatchObject({
      WORKER_HEALTH_PORT: 4100,
      WORKER_HOST: 'localhost',
    });
  });

  it('accepts WORKER_HEALTH_PORT=0 (server disabled) and coerces the string', () => {
    expect(parseEnv({ ...required, WORKER_HEALTH_PORT: '0' }).WORKER_HEALTH_PORT).toBe(0);
    expect(
      parseEnv({ ...required, WORKER_HEALTH_PORT: '4101', WORKER_HOST: '0.0.0.0' }),
    ).toMatchObject({ WORKER_HEALTH_PORT: 4101, WORKER_HOST: '0.0.0.0' });
  });

  it('rejects a health port outside 0..65535 and names the key', () => {
    expect(() => parseEnv({ ...required, WORKER_HEALTH_PORT: '65536' })).toThrow(
      /WORKER_HEALTH_PORT/,
    );
    expect(() => parseEnv({ ...required, WORKER_HEALTH_PORT: '-1' })).toThrow(/WORKER_HEALTH_PORT/);
    expect(() => parseEnv({ ...required, WORKER_HEALTH_PORT: 'health' })).toThrow(
      /WORKER_HEALTH_PORT/,
    );
  });
});
