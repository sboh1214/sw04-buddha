import { DRAFT_REVIEW_TIMING as timing } from '@buddha/shared';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const KST = 9 * 60 * MINUTE;

function shift(at: Date) {
  const midnight = Math.floor((at.getTime() + KST) / DAY) * DAY - KST;
  const start = midnight + timing.openingHour * 60 * MINUTE;
  const end = midnight + timing.closingHour * 60 * MINUTE;
  return { start, end };
}

export function inReviewHours(at: Date) {
  const { start, end } = shift(at);
  return at.getTime() >= start && at.getTime() < end;
}

export function nextReviewOpening(at: Date) {
  const { start } = shift(at);
  return new Date(at.getTime() < start ? start : start + DAY);
}

// Count only minutes inside the daily shift. An item arriving at 22:55
// has five minutes today and ten the next day. This target never authorizes publication.
export function reviewTarget(at: Date) {
  const { start, end } = shift(at);
  const duration = timing.targetMinutes * MINUTE;
  const due = Math.max(at.getTime(), start) + duration;
  if (due <= end) return new Date(due);
  return new Date(start + DAY + duration - Math.max(0, end - at.getTime()));
}
