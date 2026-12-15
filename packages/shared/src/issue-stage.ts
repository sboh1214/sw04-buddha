// The considering-stage template uses Korean dates or YYYY-MM-DD, in KST.
// The date is required in both fields. An explicit year or time must also match.
const until =
  /(?<!\d)(?:(?:(\d{4})년)?(\d{1,2})월(\d{1,2})일|(\d{4})-(\d{2})-(\d{2}))(?:(\d{1,2})(?:시(?:(\d{1,2})분)?|:(\d{2})))?까지/u;
const koreaTime = /(?:KST|한국(?:표준시|시간|시각)(?:\(KST\))?)(?:기준)?(?:으로)?$/iu;
const otherTime =
  /\d[년월일시분초]|\d:\d|\d{4}[-/.]\d|올해|내년|작년|금년|오전|오후|현지|시간|시각|표준시|UTC|GMT/iu;
const announcement = /공식(?:적으로|연기|취소|사임|사퇴)?발표/u;
const otherClaim =
  /까지|비공식|비공개|내부|보도(?!자료)|기사|소문|연기설|사임설|추측|전망|예상|가능성|이미|확정된|결정된/u;
const question = /^(?:를?할|될|가?(?:있을|나올|이뤄질|이루어질))까\??$/u;
const condition =
  /^(?:를?(?:하면|한경우|한다)|되면|된경우|된다|가?(?:있으면|있을경우|있다|나오면|나온경우|이뤄지면|이루어지면))(?:YES)?\.?$/iu;

function matches(value: string, kst: Date, predicate: RegExp): boolean {
  const text = value.normalize('NFKC').replace(/\s+/gu, '');
  const date = until.exec(text);
  if (!date) return false;
  const [, year, month, day, isoYear, isoMonth, isoDay, hour, minute, colonMinute] = date;
  if (
    Number(year ?? isoYear ?? kst.getUTCFullYear()) !== kst.getUTCFullYear() ||
    Number(month ?? isoMonth) !== kst.getUTCMonth() + 1 ||
    Number(day ?? isoDay) !== kst.getUTCDate() ||
    (hour !== undefined &&
      (Number(hour) !== kst.getUTCHours() ||
        Number(minute ?? colonMinute ?? 0) !== kst.getUTCMinutes()))
  )
    return false;

  // The deadline can come first or follow a subject, object or announcement.
  // Don't let a partial date match absorb a qualifier into the subject
  // (e.g. "2028년도" or "UTC 기준" before a matching month and day).
  const before = text.slice(0, date.index).replace(koreaTime, '');
  if (before && !/(?:[은는이가을를의]|에서|발표)$/u.test(before)) return false;
  const clause = before + text.slice(date.index + date[0].length);
  if (otherTime.test(clause) || otherClaim.test(clause)) return false;
  const event = announcement.exec(clause);
  if (!event || (predicate === question && !event.index)) return false;
  const end = event.index + event[0].length;
  // The date can sit after the noun, as in "공식 발표가 12월 20일까지 있을까?"
  if (before.length > end + 1 || clause.slice(0, event.index).includes('발표')) return false;
  return predicate.test(clause.slice(end));
}

/** A narrow wording check for considering issues. A reviewer still verifies the facts. */
export function isOfficialAnnouncementQuestion(input: {
  title: string;
  yesCondition: string;
  eventDeadline: string | Date | null;
}): boolean {
  const deadline = input.eventDeadline;
  if (deadline === null) return false;
  if (typeof deadline === 'string' && !/(?:Z|[+-]\d\d:\d\d)$/.test(deadline)) return false;
  const at = typeof deadline === 'string' ? Date.parse(deadline) : deadline.getTime();
  if (!Number.isFinite(at)) return false;
  const kst = new Date(at + 9 * 60 * 60_000);
  return matches(input.title, kst, question) && matches(input.yesCondition, kst, condition);
}
