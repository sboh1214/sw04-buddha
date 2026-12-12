import { MarketReviewScreen } from './market-review-screen';

/**
 * 질문 검토 화면 (#403, ADR-0225; N07 §9): one market's 사용자 노출 미리보기 beside its 근거, 자동 검증,
 * 운영 설정 and 승인 칸, opened from the 검수 대기 list and the admin detail. Access is checked in the
 * admin layout; the API checks it on every call. An unknown id is the client's 찾을 수 없습니다 alert
 * (the API answers 404), and a malformed one gets the same alert without a request.
 */
export default async function MarketReviewScreenPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <MarketReviewScreen id={id} />;
}
