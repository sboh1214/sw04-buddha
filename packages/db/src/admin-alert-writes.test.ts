import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../../../', import.meta.url);

/**
 * Who writes and who sends admin alerts (#397, ADR-0218 결정 1·3, docs/GUARDS.md '관리자 알림을
 * 쓰고 보내는 곳의 고정'). Production's outbound switch (ADMIN_ALERT_OUTBOUND_IN_PRODUCTION), the
 * role and consent checks, the `not_sent` records and the shared SMS daily limit hold only because
 * every admin alert and delivery is written by `enqueueAdminAlert`
 * (packages/db/src/admin-alerts.ts) and every admin text and mail goes out through the API's one
 * dispatcher, which alone moves a delivery on. So, in the production sources (`apps/<app>/src`,
 * `packages/<package>/src`, no test, spec or test helper):
 *
 * - `admin_alerts` and `admin_alert_deliveries` are inserted into by the write path alone, the
 *   deliveries updated by the dispatcher alone, and neither table updated otherwise, deleted from
 *   or truncated (buddha_app may not either, migration 0087). Builder calls (`.insert(…)`, bare,
 *   through `schema.` or through a name the file binds the table to — `const deliveries =
 *   schema.adminAlertDeliveries;`) and raw SQL (`${table}` in a template or the table's name, any
 *   case) both count.
 * - `sendAdminAlert` — the SmsSender's admin text — is named by the interface and its two senders
 *   and called by the dispatcher alone; the admin alert's mail (`MAIL_TEMPLATES.adminAlert`) is
 *   built by the dispatcher alone, and the text's template (`SMS_TEMPLATES.adminAlert`) and its
 *   development mail (`MAIL_TEMPLATES.devAdminAlertSms`) by the senders alone.
 *
 * Comments are left out before the scan, so a comment naming a call is no call. A new writer or
 * sender fails here until it goes through the write path or the dispatcher. Reads files only.
 */

/** The production sources: no test, spec, test helper, build output or dependency. */
function productionSources(): { path: string; source: string }[] {
  const files: { path: string; source: string }[] = [];
  for (const group of ['apps', 'packages']) {
    for (const name of readdirSync(new URL(`${group}/`, ROOT))) {
      const src = new URL(`${group}/${name}/src/`, ROOT);
      let entries: string[];
      try {
        entries = readdirSync(src, { recursive: true, encoding: 'utf8' });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const path = `${group}/${name}/src/${entry.replaceAll('\\', '/')}`;
        if (!/\.(?:ts|tsx|mts|js|mjs)$/.test(entry)) continue;
        if (/(?:^|[/\\])(?:test|tests|__tests__|e2e|node_modules)[/\\]/.test(entry)) continue;
        if (/\.(?:test|spec)\.[a-z]+$/.test(entry)) continue;
        files.push({ path, source: withoutComments(readFileSync(new URL(path, ROOT), 'utf8')) });
      }
    }
  }
  return files;
}

/**
 * `source` without its block and line comments. A block comment's opening right after a word, a
 * quote, a dot, a star or a slash is a path's glob in a string, not a comment; a `//` right after
 * `:` or a quote is a URL's.
 */
function withoutComments(source: string): string {
  return source.replace(/(?<![\w'"`*/.])\/\*[\s\S]*?\*\/|(?<![:'"`\\])\/\/.*$/gm, '');
}

/** The two tables: the schema's name of each and its SQL name. */
const TABLES = {
  adminAlerts: 'admin_alerts',
  adminAlertDeliveries: 'admin_alert_deliveries',
} as const;
type Table = keyof typeof TABLES;

/** The names `source` refers to `table` by: its own, and each `const name = (schema.)table;`. */
function handlesOf(source: string, table: Table): string[] {
  const names: string[] = [table];
  const alias = new RegExp(
    String.raw`\b(?:const|let|var)\s+(\w+)\s*(?::[^=;]+)?=\s*(?:schema\.)?${table}\s*(?=[;,)])`,
    'g',
  );
  for (const match of source.matchAll(alias)) names.push(match[1]!);
  return names;
}

type Write = 'insert' | 'update' | 'delete';

/** Whether `source` writes `table` that way: a builder call or a raw statement. */
function writes(source: string, table: Table, write: Write): boolean {
  const handles = handlesOf(source, table).join('|');
  const builder = new RegExp(String.raw`\.${write}\(\s*(?:schema\.)?(?:${handles})\s*\)`);
  const keyword = {
    insert: String.raw`INSERT\s+INTO`,
    update: String.raw`UPDATE(?:\s+ONLY)?`,
    delete: String.raw`(?:DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?(?:\s+ONLY)?)`,
  }[write];
  const raw = new RegExp(
    String.raw`\b${keyword}\s+(?:\$\{\s*(?:schema\.)?(?:${handles})\s*\}|(?:public\.)?"?${TABLES[table]}\b(?!_))`,
    'i',
  );
  return builder.test(source) || raw.test(source);
}

const SENDS_ADMIN_TEXT = /\.\s*sendAdminAlert\s*\(/;
const NAMES_ADMIN_TEXT = /\bsendAdminAlert\b/;
/** `TEMPLATES.name` or `TEMPLATES['name']`. */
const template = (map: string, name: string) =>
  new RegExp(String.raw`\b${map}\s*(?:\.\s*${name}\b|\[\s*['"\`]${name}['"\`]\s*\])`);
const BUILDS_ALERT_MAIL = template('MAIL_TEMPLATES', 'adminAlert');
const BUILDS_ALERT_TEXT = template('SMS_TEMPLATES', 'adminAlert');
const BUILDS_DEV_ALERT_MAIL = template('MAIL_TEMPLATES', 'devAdminAlertSms');
/** The template functions by their own names: their file alone may (MAIL_/SMS_TEMPLATES). */
const NAMES_TEMPLATE_FUNCTION = /\b(?:adminAlertEmail|adminAlertSms|devAdminAlertSmsEmail)\b/;

const WRITE_PATH = 'packages/db/src/admin-alerts.ts';
const DISPATCHER = 'apps/api/src/admin-alerts/admin-alert-dispatcher.ts';

describe('who writes and who sends admin alerts (#397, ADR-0218; static)', () => {
  it('matches each way to write, send or build, and nothing else (positive and negative controls)', () => {
    const table: [string, (source: string) => boolean, boolean][] = [
      ['tx.insert(adminAlerts).values(row)', (s) => writes(s, 'adminAlerts', 'insert'), true],
      [
        'executor.insert(schema.adminAlertDeliveries)',
        (s) => writes(s, 'adminAlertDeliveries', 'insert'),
        true,
      ],
      [
        'sql`INSERT INTO ${adminAlertDeliveries} (alert_id)`',
        (s) => writes(s, 'adminAlertDeliveries', 'insert'),
        true,
      ],
      [
        'client.query(\'insert into "admin_alerts" (type) values ($1)\')',
        (s) => writes(s, 'adminAlerts', 'insert'),
        true,
      ],
      // The other table, and the alerts' name inside the deliveries'.
      [
        'INSERT INTO admin_alert_deliveries (alert_id)',
        (s) => writes(s, 'adminAlerts', 'insert'),
        false,
      ],
      ['tx.insert(notifications)', (s) => writes(s, 'adminAlerts', 'insert'), false],
      [
        'const deliveries = schema.adminAlertDeliveries;\nawait db.update(deliveries).set(x);',
        (s) => writes(s, 'adminAlertDeliveries', 'update'),
        true,
      ],
      [
        'UPDATE public.admin_alert_deliveries SET status = $1',
        (s) => writes(s, 'adminAlertDeliveries', 'update'),
        true,
      ],
      [
        'sql`UPDATE ONLY ${schema.adminAlerts} SET params = ${p}`',
        (s) => writes(s, 'adminAlerts', 'update'),
        true,
      ],
      // A column's reference is no alias; a read is no write.
      [
        'const at = schema.adminAlertDeliveries.claimedAt;\nawait db.update(at);',
        (s) => writes(s, 'adminAlertDeliveries', 'update'),
        false,
      ],
      [
        'await db.select().from(deliveries).for("update")',
        (s) => writes(s, 'adminAlertDeliveries', 'update'),
        false,
      ],
      [
        'GRANT UPDATE ("status") ON TABLE "admin_alert_deliveries"',
        (s) => writes(s, 'adminAlertDeliveries', 'update'),
        false,
      ],
      ['tx.delete(schema.adminAlerts).where(old)', (s) => writes(s, 'adminAlerts', 'delete'), true],
      [
        'TRUNCATE TABLE admin_alert_deliveries',
        (s) => writes(s, 'adminAlertDeliveries', 'delete'),
        true,
      ],
      ['delete from "admin_alerts" where id = $1', (s) => writes(s, 'adminAlerts', 'delete'), true],
      ['await this.sms.sendAdminAlert({ to })', (s) => SENDS_ADMIN_TEXT.test(s), true],
      ['async sendAdminAlert(sms: AdminAlertSms) {', (s) => SENDS_ADMIN_TEXT.test(s), false],
      ['MAIL_TEMPLATES.adminAlert({ url })', (s) => BUILDS_ALERT_MAIL.test(s), true],
      ["MAIL_TEMPLATES['adminAlert']({ url })", (s) => BUILDS_ALERT_MAIL.test(s), true],
      ['MAIL_TEMPLATES.adminAlerts', (s) => BUILDS_ALERT_MAIL.test(s), false],
      ['MAIL_TEMPLATES.devAdminAlertSms()', (s) => BUILDS_ALERT_MAIL.test(s), false],
      ['MAIL_TEMPLATES.devAdminAlertSms()', (s) => BUILDS_DEV_ALERT_MAIL.test(s), true],
      ['SMS_TEMPLATES.adminAlert().text', (s) => BUILDS_ALERT_TEXT.test(s), true],
      [
        "import { adminAlertEmail } from '../mail/templates.js'",
        NAMES_TEMPLATE_FUNCTION.test.bind(NAMES_TEMPLATE_FUNCTION),
        true,
      ],
      [
        'copy.adminAlertsReasonNoConsent',
        NAMES_TEMPLATE_FUNCTION.test.bind(NAMES_TEMPLATE_FUNCTION),
        false,
      ],
      [
        '// await sms.sendAdminAlert({ to })',
        (s) => SENDS_ADMIN_TEXT.test(withoutComments(s)),
        false,
      ],
      [
        "const link = 'https://x.test/a'; sms.sendAdminAlert(m)",
        (s) => SENDS_ADMIN_TEXT.test(withoutComments(s)),
        true,
      ],
    ];
    for (const [source, matches, expected] of table) {
      expect(matches(source), source).toBe(expected);
    }
  });

  const sources = productionSources();
  const where = (test: (source: string) => boolean) =>
    sources
      .filter(({ source }) => test(source))
      .map(({ path }) => path)
      .sort();

  it('finds the write path, the dispatcher and the senders where they are (the scan is not blind)', () => {
    const paths = sources.map(({ path }) => path);
    for (const path of [
      WRITE_PATH,
      DISPATCHER,
      'apps/api/src/sms/aligo-sms-sender.ts',
      'packages/db/src/schema/admin-alerts.ts',
    ]) {
      expect(paths).toContain(path);
    }
    expect(paths).not.toContain('apps/api/src/test/memory-sms-sender.ts');
  });

  it('inserts admin alerts and their deliveries in the write path alone (enqueueAdminAlert)', () => {
    expect(where((source) => writes(source, 'adminAlerts', 'insert'))).toEqual([WRITE_PATH]);
    expect(where((source) => writes(source, 'adminAlertDeliveries', 'insert'))).toEqual([
      WRITE_PATH,
    ]);
  });

  it('moves a delivery on in the dispatcher alone, and changes or removes nothing else', () => {
    expect(where((source) => writes(source, 'adminAlertDeliveries', 'update'))).toEqual([
      DISPATCHER,
    ]);
    expect(where((source) => writes(source, 'adminAlerts', 'update'))).toEqual([]);
    for (const name of Object.keys(TABLES) as Table[]) {
      expect(
        where((source) => writes(source, name, 'delete')),
        name,
      ).toEqual([]);
    }
  });

  it('texts and mails an admin alert from the dispatcher alone, through the senders’ templates', () => {
    expect(where((source) => SENDS_ADMIN_TEXT.test(source))).toEqual([DISPATCHER]);
    expect(where((source) => NAMES_ADMIN_TEXT.test(source))).toEqual([
      DISPATCHER,
      'apps/api/src/sms/aligo-sms-sender.ts',
      'apps/api/src/sms/dev-sms-sender.ts',
      'apps/api/src/sms/sms-sender.ts',
    ]);
    expect(where((source) => BUILDS_ALERT_MAIL.test(source))).toEqual([DISPATCHER]);
    expect(where((source) => BUILDS_ALERT_TEXT.test(source))).toEqual([
      'apps/api/src/sms/aligo-sms-sender.ts',
    ]);
    expect(where((source) => BUILDS_DEV_ALERT_MAIL.test(source))).toEqual([
      'apps/api/src/sms/dev-sms-sender.ts',
    ]);
    expect(where((source) => NAMES_TEMPLATE_FUNCTION.test(source))).toEqual([
      'apps/api/src/mail/templates.ts',
      'apps/api/src/sms/templates.ts',
    ]);
  });
});
