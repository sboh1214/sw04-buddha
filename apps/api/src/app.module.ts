import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AccountClosureModule } from './account-closure/account-closure.module.js';
import { AdminAccountsModule } from './admin-accounts/admin-accounts.module.js';
import { AdminAlertsModule } from './admin-alerts/admin-alerts.module.js';
import { AdminModule } from './admin/admin.module.js';
import { ApprovalsModule } from './approvals/approvals.module.js';
import { AuthModule } from './auth/auth.module.js';
import { AuthoredModule } from './authored/authored.module.js';
import { CalendarModule } from './calendar/calendar.module.js';
import { CategoriesModule } from './categories/categories.module.js';
import { CommentsModule } from './comments/comments.module.js';
import { CommonModule } from './common/common.module.js';
import { envFilePaths, envSchema } from './config/env.js';
import { HealthController } from './health/health.controller.js';
import { DbModule } from './infra/db/db.module.js';
import { RedisModule } from './infra/redis/redis.module.js';
import { IssuesModule } from './issues/issues.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { LikesModule } from './likes/likes.module.js';
import { MarketVisitsModule } from './market-visits/market-visits.module.js';
import { AdminLinkFlagsModule } from './link-review/admin-link-flags.module.js';
import { MarketsModule } from './markets/markets.module.js';
import { MediaModule } from './media/media.module.js';
import { MeModule } from './me/me.module.js';
import { NoticesModule } from './notices/notices.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { ModerationModule } from './moderation/moderation.module.js';
import { OnboardingModule } from './onboarding/onboarding.module.js';
import { ObservationMetricsModule } from './observation-metrics/observation-metrics.module.js';
import { OperationsModule } from './operations/operations.module.js';
import { AdminSmsStatusModule } from './phone-verification/admin-sms-status.module.js';
import { PhoneVerificationModule } from './phone-verification/phone-verification.module.js';
import { PostsModule } from './posts/posts.module.js';
import { ProfileImageModule } from './profile-image/profile-image.module.js';
import { ProfilesModule } from './profiles/profiles.module.js';
import { ProposalsModule } from './proposals/proposals.module.js';
import { RateLimitModule } from './rate-limit/rate-limit.module.js';
import { RealtimeModule } from './realtime/realtime.module.js';
import { RegrantModule } from './regrant/regrant.module.js';
import { ReleaseSettingsModule } from './release-settings/release-settings.module.js';
import { RetentionModule } from './retention/retention.module.js';
import { SearchHistoryModule } from './search-history/search-history.module.js';
import { SeriesModule } from './series/series.module.js';
import { SignupAllowlistModule } from './signup-allowlist/signup-allowlist.module.js';
import { SourcesModule } from './sources/sources.module.js';
import { StartGrantModule } from './start-grant/start-grant.module.js';
import { ThemesModule } from './themes/themes.module.js';
import { TradesModule } from './trades/trades.module.js';
import { WalletModule } from './wallet/wallet.module.js';
import { WatchlistModule } from './watchlist/watchlist.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      // Absolute paths (apps/api/.env, then the repo-root .env); first match wins per key.
      envFilePath: envFilePaths,
      validationSchema: envSchema,
    }),
    // Global pipe / envelope interceptor / error filter (PLAN 7).
    CommonModule,
    DbModule,
    RedisModule,
    AuthModule,
    // Global rate-limit guard (PLAN 7.5). After AuthModule: its `user` scope reads sessions
    // through the same better-auth instance, and a guard is only reachable once routing exists.
    RateLimitModule,
    MeModule,
    PhoneVerificationModule,
    WalletModule,
    AdminModule,
    RealtimeModule,
    JobsModule,
    MarketsModule,
    TradesModule,
    WatchlistModule,
    SearchHistoryModule,
    // 방문 기록 (#151, ADR-0170): the market detail's one write, read by the observation metrics.
    MarketVisitsModule,
    ThemesModule,
    ReleaseSettingsModule,
    AdminAccountsModule,
    AdminSmsStatusModule,
    ApprovalsModule,
    // No routes (ADR-0071): the start grant is an internal service the onboarding (#58) calls.
    StartGrantModule,
    // 가입 직후 온보딩 (#58): the consent and nickname steps — the start grant's one caller — and the
    // interest categories; exports OnboardedGuard for the actions #57-8 keeps from the rest. Last,
    // after the modules it imports, so the document keeps their routes where they were.
    OnboardingModule,
    // 근거 글 (#46): the community list, a post page and the author's writes, and the images they
    // show (upload, public read, the media store). After the onboarding, whose guard they use.
    PostsModule,
    MediaModule,
    // 댓글·대댓글 (#48): a post's comments and their authors' writes. After the posts, whose
    // routes it follows in the document, and the onboarding, whose guard it uses.
    CommentsModule,
    // 좋아요 (#49): likes of posts and comments, and what the caller liked on a post page. After the
    // comments, whose routes it follows in the document, and the onboarding, whose guard it uses.
    LikesModule,
    // 운영 공지 (#138): the pinned notices above the community list, a notice page and the admins'
    // writes, pins and unpins. After the posts and the comments, whose community it joins.
    NoticesModule,
    // 공개 프로필 (#41): a member's public profile. After the modules above, so the document keeps
    // the routes before it where they were.
    ProfilesModule,
    // 프로필 이미지 (#141): the member's upload and deletion of its profile image, into the media
    // store. After MediaModule and MeModule, whose store, body parser and answer it uses.
    ProfileImageModule,
    // 작성자별 글·댓글 목록 (#51): the profile's 글·댓글 tabs and MY '내 글'. After the profile, whose
    // member lookup it uses.
    AuthoredModule,
    // 신고와 운영 처리 (#50): the reports, the operators' queue and actions, and MY's records of
    // both. After the modules above, so the document keeps the routes before it where they were.
    ModerationModule,
    // 반복 링크 검토 목록 (#187): the operators' review list of repeated links. After the modules
    // above, so the document keeps every route before it where it was. Its screen is a page of
    // #50's area.
    AdminLinkFlagsModule,
    // 탈퇴 (#140): the member's closure of the account. After the modules above, so the document
    // keeps the routes before it where they were.
    AccountClosureModule,
    // 개인정보 보존기간 (#184): the admins' read of what the worker's retention purge deleted. After
    // the modules above, so the document keeps the routes before it where they were.
    RetentionModule,
    // 시장 제안 (#77): the proposer's /me/proposals and the operators' /admin/proposals. After the
    // modules above, so the document keeps their routes where they were.
    ProposalsModule,
    // 카테고리 관리 (#17): the operators' /admin/categories. After the modules above, so the
    // document keeps their routes where they were.
    CategoriesModule,
    // 제한적 재지급 (#74, ADR-0155): the member's /me/regrant and the admins' /admin/regrants. After
    // the modules above, so the document keeps their routes where they were.
    RegrantModule,
    // 앱 내 알림함 (#53, ADR-0157): the member's /me/notifications — the list, the unread count and
    // the read marks. After the modules above, so the document keeps their routes where they were.
    NotificationsModule,
    // 운영 대기열 (#145, ADR-0163): the operators' /admin/operations lists and the 정산 다시 시도
    // of a settling market. After the modules above, so the document keeps their routes where
    // they were.
    OperationsModule,
    // 관측 지표 (#96, ADR-0169): the admins' weekly /admin/observation-metrics. After the modules
    // above, so the document keeps their routes where they were.
    ObservationMetricsModule,
    // 가입 허용 목록 (#330, ADR-0174): the admins' /admin/signup-allowlist and its clear's approval.
    // After the modules above, so the document keeps their routes where they were.
    SignupAllowlistModule,
    // 관리자 알림 (#397, ADR-0218): the admin alert dispatcher and the admins' /admin/alerts. After
    // the modules above, so the document keeps their routes where they were.
    AdminAlertsModule,
    // 허용 출처와 관심 키워드 (#434, ADR-0233): the admins' /admin/sources and
    // /admin/interest-keywords. After the modules above, so the document keeps their routes where
    // they were.
    SourcesModule,
    SeriesModule,
    // 운영 캘린더 (#435), with links to the sources and admins already in the system.
    CalendarModule,
    IssuesModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
