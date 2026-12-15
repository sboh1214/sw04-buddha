import * as z from 'zod';
import { jsonbTextProblem } from './release-settings.js';
import { isFeedCredentialParam } from './allowed-sources.js';
import { isSportsText } from './issue-draft-candidate.js';

const publicText = z
  .string()
  .max(64 * 1024)
  .refine((value) => value.trim().length > 0 && jsonbTextProblem(value) === null);
// #440. Even a wider database row cannot add IDs, background, notes, links,
// operator attributes or unversioned opening times to the actual message.
// Vetted free text can still contain a pasted URL, credential or contact
// detail. Reject the entire input rather than reviewing a rewritten version.
const linkOrContact = /(?:https?|ftp|mailto|tel)\s*:|www[.。]|@/iu;
const bareAddress =
  /\/\/|[\p{L}\d][.。](?:[a-z]{2,63}(?![a-z\d-])|xn--[a-z\d-]+|한국)|(?:\d{1,3}\.){3}\d{1,3}|\[[a-f\d:]*::[a-f\d:]*\]|\blocalhost\b/iu;
const credential = /(?:authorization|비밀번호|인증키)\s*[:=]|bearer\s+\S|sk-(?:ant|proj)-/iu;
export function hasGenerationCredential(text: string): boolean {
  return credential.test(text);
}
const phone = /(?:^|\D)(?:0|\+82 ?(?:0 ?)?)(?:1[016789]|2|[3-6]\d|70) ?\d{3,4} ?\d{4}(?!\d)/u;
export function hasGenerationPhone(text: string): boolean {
  const digits = text.replaceAll(/[()]/gu, '').replaceAll(/[.\s\p{Pd}−]+/gu, ' ');
  return phone.test(digits);
}
export const reviewedGenerationText = publicText.refine((value) => {
  // Inspect a copy only. Handle quoted JSON keys, escaped quotes, URL-encoded
  // text and full-width variants, without recursively decoding arbitrary input.
  let text = value;
  for (let depth = 0; ; depth++) {
    text = text.normalize('NFKC').replaceAll(/[\p{Cf}\p{Quotation_Mark}\\]/gu, '');
    if (!/%[\da-f]{2}/iu.test(text)) break;
    if (depth === 3) return false;
    try {
      text = text.replaceAll(/(?:%[\da-f]{2})+/giu, (encoded) => decodeURIComponent(encoded));
    } catch {
      return false;
    }
  }
  if (linkOrContact.test(text) || bareAddress.test(text) || hasGenerationCredential(text))
    return false;
  // Query fragments and pasted JSON fields can contain a feed credential
  // without its host. Use the collector's parameter names and suffix rules.
  for (const [, name] of text.matchAll(/(?<![a-z\d_-])([a-z\d_-]+)\s*[:=]/giu)) {
    if (name && isFeedCredentialParam(name)) return false;
  }
  return !hasGenerationPhone(text);
});
export const seriesPlanText = reviewedGenerationText.refine((value) => !isSportsText(value));
