import { sql } from 'drizzle-orm';
import { check, jsonb, pgTable, text, varchar } from 'drizzle-orm/pg-core';
import { user } from './auth.js';
import { timestampTz } from './columns.js';
import { releaseSettingStatusEnum } from './enums.js';

/**
 * The stored status and value of each release setting (#170). What an item IS lives in code
 * (RELEASE_SETTINGS in @buddha/shared); a registered key with no row here is `undecided`, or holds
 * the launch value it has in force from the start as `approved` (`inForceUnset`), and a row is
 * first written by the first change.
 *
 * Changed only together with its record: the deferred constraint trigger
 * `release_settings_change_recorded` refuses, at COMMIT, an INSERT or UPDATE without an
 * `admin_actions` row of type `release_setting_change` naming this key (as target and as payload
 * `key`, a string), `updated_by`, `updated_at`, the new status and value (payload `after`), the
 * state it replaced (payload `before`: the old row's, or for a first write the value in force, or
 * undecided with no value) and a reason the API's reason schema takes (payload `reason`: a string
 * of 1 to 500 characters once trimmed), an UPDATE that changes `key`, and an UPDATE that does not
 * move `updated_at` forward — so a record an earlier write used cannot be replayed, and every
 * record a write used reads as releaseSettingChangePayloadSchema expects.
 * buddha_app cannot DELETE a row either — going back to `undecided` is a change like any other —
 * so the record is the whole history. Only the API's ReleaseSettingsService writes here, the
 * record in the same transaction; no seed or migration sets a value. Read the value through
 * `storedReleaseSettingValue` / `getReleaseSetting` (release-settings.ts), never the bare column.
 */
export const releaseSettings = pgTable(
  'release_settings',
  {
    /** RELEASE_SETTING_KEY_PATTERN, at most RELEASE_SETTING_KEY_MAX_LENGTH. */
    key: varchar({ length: 64 }).primaryKey(),
    /** The definition's schema output; SQL NULL exactly while `undecided` (never JSON null). */
    value: jsonb().$type<unknown>(),
    status: releaseSettingStatusEnum().notNull(),
    /**
     * The change's instant: equal to its admin_actions `created_at`, and later than the previous
     * one of the key. Written explicitly.
     */
    updatedAt: timestampTz().notNull(),
    updatedBy: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
  },
  (t) => [
    check(
      'release_settings_value_status_check',
      sql`(${t.status} = 'undecided') = (${t.value} IS NULL) AND jsonb_typeof(${t.value}) IS DISTINCT FROM 'null'`,
    ),
  ],
);
