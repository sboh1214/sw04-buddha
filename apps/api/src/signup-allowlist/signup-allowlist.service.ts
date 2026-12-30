import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { lockAdminRoles, lockSignupAllowlist, schema, type Db } from '@buddha/db';
import {
  type SignupAllowlist,
  type SignupAllowlistAddBody,
  type SignupAllowlistAddResult,
  type SignupAllowlistClearBody,
  type SignupAllowlistNotAllowedDetails,
  type SignupAllowlistRemoveBody,
} from '@buddha/shared';
import { count, desc, eq } from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { PhoneHasher } from '../identity/phone-hash.js';
import { DB } from '../infra/db/db.provider.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Db | Tx;

const { signupAllowlist: entries } = schema;

/** admin_actions.target_type of every record of the list's writes. */
const TARGET = 'signup_allowlist';

function signupAllowlistNotAllowed(details: SignupAllowlistNotAllowedDetails): AppError {
  const messages = {
    last_entry: 'The last entry is removed only by a clear of the list',
    empty: 'The list has no entry to clear',
    stale: 'The list is not the one the request saw',
  } as const satisfies Record<SignupAllowlistNotAllowedDetails['reason'], string>;
  return new AppError('SIGNUP_ALLOWLIST_NOT_ALLOWED', {
    message: messages[details.reason],
    details,
  });
}

/** The entries as one value. Ids are random and never come back, so no later list has the same. */
function revisionOf(rows: readonly { id: string }[]): string {
  const ids = rows.map((row) => row.id).sort();
  return createHash('sha256').update(ids.join()).digest('hex');
}

/**
 * 가입 허용 목록 (#330, ADR-0174; owner answers 330-1…330-12), the admins' side. The confirmation
 * that reads the list is PhoneVerificationService's (`signupAllowlistRefuses`).
 *
 * - An add and a removal are one admin's, each with a reason, recorded in the same transaction
 *   (330-1: `signup_allowlist_add`, `signup_allowlist_remove`). Numbers arrive as digits
 *   (`phoneSchema`) and are stored as their keyed hash alone (330-8, ADR-0071); the records name
 *   entry ids and counts, never a number.
 * - Emptying the list — public launch, which opens the signup to everyone — is one admin's too,
 *   with a reason and the typed confirmation: it deletes every entry at once, recorded as
 *   `signup_allowlist_clear` (330-2, 330-4). It deletes the list it names and no other (`stale`):
 *   a late repeat of a finished clear leaves a list filled since as it is.
 * - The last entry is never removed one by one (I2: `last_entry`), and every write takes the
 *   list's lock first (`lockSignupAllowlist`, after the admin-roles lock), so two removals of the
 *   last two entries cannot empty it between them: only the clear empties it.
 * - Every write re-reads the actor's role under the admin-roles lock (a revoke in flight is waited
 *   for; FORBIDDEN after it), as the treasury's do.
 *
 * The summary #149 checks (330-9) is computed here when asked: the open accounts whose verified
 * number's keyed hash is not on the list, members and admins apart. The number never leaves this
 * service; only the counts do.
 */
@Injectable()
export class SignupAllowlistService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly hasher: PhoneHasher,
  ) {}

  /** The entries and the summary, from one snapshot. */
  get(): Promise<SignupAllowlist> {
    return this.db.transaction((tx) => this.read(tx), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  }

  add(adminId: string, body: SignupAllowlistAddBody): Promise<SignupAllowlistAddResult> {
    return this.db.transaction(async (tx) => {
      await this.currentAdmin(tx, adminId);
      await lockSignupAllowlist(tx);
      const hashes = [...new Set(body.phones.map((phone) => this.hasher.hash(phone)))];
      const added = await tx
        .insert(entries)
        .values(hashes.map((phoneHash) => ({ phoneHash })))
        .onConflictDoNothing({ target: entries.phoneHash })
        .returning({ id: entries.id });
      const addedCount = added.length;
      const skippedCount = body.phones.length - addedCount;
      await tx.insert(schema.adminActions).values({
        adminId,
        type: 'signup_allowlist_add',
        targetType: TARGET,
        targetId: null,
        payload: {
          entryIds: added.map((row) => row.id),
          addedCount,
          skippedCount,
          reason: body.reason,
        },
      });
      return { addedCount, skippedCount, allowlist: await this.read(tx) };
    });
  }

  remove(adminId: string, body: SignupAllowlistRemoveBody): Promise<SignupAllowlist> {
    return this.db.transaction(async (tx) => {
      await this.currentAdmin(tx, adminId);
      await lockSignupAllowlist(tx);
      const [entry] = await tx
        .select({ id: entries.id })
        .from(entries)
        .where(eq(entries.phoneHash, this.hasher.hash(body.phone)));
      if (!entry) throw new AppError('NOT_FOUND', { message: 'The number is not on the list' });
      if ((await this.entryCount(tx)) <= 1) {
        throw signupAllowlistNotAllowed({ reason: 'last_entry' });
      }
      await tx.delete(entries).where(eq(entries.id, entry.id));
      await tx.insert(schema.adminActions).values({
        adminId,
        type: 'signup_allowlist_remove',
        targetType: TARGET,
        targetId: entry.id,
        payload: { reason: body.reason },
      });
      return this.read(tx);
    });
  }

  clear(adminId: string, body: SignupAllowlistClearBody): Promise<SignupAllowlist> {
    return this.db.transaction(async (tx) => {
      await this.currentAdmin(tx, adminId);
      await lockSignupAllowlist(tx);
      const deleted = await tx.delete(entries).returning({ id: entries.id });
      if (deleted.length === 0) throw signupAllowlistNotAllowed({ reason: 'empty' });
      if (revisionOf(deleted) !== body.expectedRevision) {
        throw signupAllowlistNotAllowed({ reason: 'stale' });
      }
      await tx.insert(schema.adminActions).values({
        adminId,
        type: 'signup_allowlist_clear',
        targetType: TARGET,
        targetId: null,
        payload: { entryCount: deleted.length, reason: body.reason },
      });
      return this.read(tx);
    });
  }

  private async read(reader: Reader): Promise<SignupAllowlist> {
    const rows = await reader
      .select({ id: entries.id, phoneHash: entries.phoneHash, createdAt: entries.createdAt })
      .from(entries)
      .orderBy(desc(entries.createdAt), desc(entries.id));
    const listed = new Set(rows.map((row) => row.phoneHash));
    // Open accounts only: a withdrawal deletes the 본인확인 record (#140).
    const verified = await reader
      .select({ phone: schema.phoneVerifications.phone, role: schema.profiles.role })
      .from(schema.phoneVerifications)
      .leftJoin(schema.profiles, eq(schema.profiles.userId, schema.phoneVerifications.userId));
    let outsideVerifiedMembers = 0;
    let outsideVerifiedAdmins = 0;
    for (const { phone, role } of verified) {
      if (listed.has(this.hasher.hash(phone))) continue;
      if (role === 'admin') outsideVerifiedAdmins += 1;
      else outsideVerifiedMembers += 1;
    }
    return {
      entries: rows.map((row) => ({ id: row.id, createdAt: row.createdAt.toISOString() })),
      summary: { entryCount: rows.length, outsideVerifiedMembers, outsideVerifiedAdmins },
      revision: revisionOf(rows),
    };
  }

  private async entryCount(tx: Tx): Promise<number> {
    const [row] = await tx.select({ n: count() }).from(entries);
    return row?.n ?? 0;
  }

  private async currentAdmin(tx: Tx, id: string): Promise<void> {
    await lockAdminRoles(tx, 'shared');
    const [profile] = await tx
      .select({ role: schema.profiles.role, closedAt: schema.profiles.closedAt })
      .from(schema.profiles)
      .where(eq(schema.profiles.userId, id));
    if (profile?.role !== 'admin' || profile.closedAt !== null) {
      throw new AppError('FORBIDDEN', { message: 'Admin only' });
    }
  }
}
