import { afterEach, describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { type LegalDocument, effectiveDateText } from './document';
import { LegalVersionView } from './legal-version-view';
import {
  LEGAL_DOCUMENT_KINDS,
  LEGAL_VERSIONS,
  currentLegalDocument,
  effectiveDateOf,
  legalDocumentOn,
} from './versions';

/**
 * The page of one version (owner answer 137-2c): its 시행일 alone while a document has one version,
 * and once a revision adds one, the list of the versions and the note on a past one.
 */
describe('LegalVersionView', () => {
  const terms = LEGAL_VERSIONS.terms as unknown as LegalDocument[];
  const versions = [...terms];
  afterEach(() => {
    terms.splice(0, terms.length, ...versions);
  });

  it('shows the 시행일 and no list of versions while there is one', () => {
    for (const kind of LEGAL_DOCUMENT_KINDS) {
      const document = currentLegalDocument(kind);
      const html = renderWithQueries(<LegalVersionView kind={kind} document={document} />);
      expect(byTestId(html, `legal-${kind}-effective-date`)?.text).toBe(
        copy.legalEffectiveDate.replace('{date}', effectiveDateText(effectiveDateOf(document))),
      );
      expect(testIdsStartingWith(html, `legal-${kind}-versions`)).toEqual([]);
      expect(testIdsStartingWith(html, `legal-${kind}-past-version`)).toEqual([]);
    }
  });

  it('lists the versions newest first once there are two, and says a past one is past', () => {
    const current = currentLegalDocument('terms');
    const past: LegalDocument = { ...current, effectiveDate: '2000-01-01' };
    terms.unshift(past);
    expect(legalDocumentOn('terms', '2000-01-01')).toBe(past);

    const now = renderWithQueries(<LegalVersionView kind="terms" document={current} />);
    const list = byTestId(now, 'legal-terms-versions')?.text ?? '';
    const newest = list.indexOf(
      `${effectiveDateText(effectiveDateOf(current))} 시행 (${copy.legalVersionCurrent})`,
    );
    expect(newest).toBeGreaterThan(-1);
    expect(list.indexOf('2000년 1월 1일 시행')).toBeGreaterThan(newest);
    expect(now).toContain('href="/terms/2000-01-01"');
    expect(testIdsStartingWith(now, 'legal-terms-past-version')).toEqual([]);

    const old = renderWithQueries(<LegalVersionView kind="terms" document={past} />);
    expect(byTestId(old, 'legal-terms-past-version')?.text).toContain(copy.legalPastVersion);
  });
});
