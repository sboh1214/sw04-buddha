/**
 * Korean copy for transactional emails (PLAN 0.1-6: UI strings in Korean, code in English).
 * Templates are pure functions of their inputs so they can be unit-tested without SMTP.
 * The wording names nothing the plan leaves out — gambling words (D21) included — which
 * templates.test.ts checks against EXCLUDED_FEATURES (@buddha/shared, #113).
 *
 * Every mail the API sends is built here and registered in MAIL_TEMPLATES (docs/GUARDS.md, #113):
 * templates.test.ts renders each registered template and reads every string in this file, and
 * fails when an exported template is not registered or when anything outside this file writes the
 * subject, text or html of a message that reaches `Mailer.send`. So that every word a mail says is
 * a string of this file, a template takes only mail inputs (a link, an address, a number:
 * MAIL_INPUTS in the test), never words its caller picks, and this file imports nothing but types.
 */
export interface EmailContent {
  subject: string;
  text: string;
  html: string;
}

/** Display name until PLAN 17 Q7 (brand) is answered. */
export const SERVICE_NAME = 'buddha';

/** Minimal HTML escaping for values interpolated into the HTML body. */
function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function layout(title: string, paragraphs: string[], url: string, button: string): string {
  const body = paragraphs.map((p) => `<p style="margin:0 0 12px">${escapeHtml(p)}</p>`).join('');
  const href = escapeHtml(url);
  return (
    `<!doctype html><html lang="ko"><body style="font-family:Pretendard,-apple-system,` +
    `'Segoe UI',sans-serif;color:#1a1a1a;line-height:1.6;padding:24px">` +
    `<h1 style="font-size:18px;margin:0 0 16px">${escapeHtml(title)}</h1>${body}` +
    `<p style="margin:20px 0"><a href="${href}" style="display:inline-block;padding:10px 18px;` +
    `background:#4f46e5;color:#fff;border-radius:6px;text-decoration:none">${escapeHtml(button)}</a></p>` +
    `<p style="margin:0 0 12px;font-size:12px;color:#666">버튼이 동작하지 않으면 아래 주소를 복사해 ` +
    `브라우저에 붙여 넣으세요.<br><a href="${href}">${href}</a></p>` +
    `</body></html>`
  );
}

/**
 * 이메일 인증: 가입과 재발송의 링크 (better-auth `emailVerification.sendVerificationEmail`). 같은
 * 메일이 가입하는 사람(이메일 가입·재가입·소셜 가입, 가입 화면의 재발송)에게도, 이미 회원인
 * 사람(로그인 화면·MY 설정의 재발송)에게도 가고 훅은 둘을 가르지 않으므로, 가입을 말하지 않는 중립
 * 문구다 (ADR-0202). 같은 훅이 보내는 이메일 변경의 링크는 아래 두 양식이다 (ADR-0153).
 */
export function verificationEmail(input: { url: string; expiresInMinutes?: number }): EmailContent {
  // better-auth default emailVerification.expiresIn is 3600 s.
  const minutes = input.expiresInMinutes ?? 60;
  const title = `[${SERVICE_NAME}] 이메일 주소를 인증해 주세요`;
  const paragraphs = [
    `${SERVICE_NAME} 계정에서 이 이메일 주소를 인증하는 메일입니다.`,
    `아래 버튼을 눌러 이메일 주소를 인증해 주세요. 링크는 ${String(minutes)}분 동안만 유효합니다.`,
    '본인이 요청한 것이 아니라면 이 메일을 무시하셔도 됩니다.',
  ];
  return {
    subject: title,
    text: `${paragraphs.join('\n\n')}\n\n인증하기: ${input.url}\n`,
    html: layout(title, paragraphs, input.url, '이메일 인증하기'),
  };
}

/** 비밀번호 재설정 (better-auth `emailAndPassword.sendResetPassword`) */
export function passwordResetEmail(input: {
  url: string;
  expiresInMinutes?: number;
}): EmailContent {
  // better-auth default emailAndPassword.resetPasswordTokenExpiresIn is 3600 s.
  const minutes = input.expiresInMinutes ?? 60;
  const title = `[${SERVICE_NAME}] 비밀번호 재설정 안내`;
  const paragraphs = [
    '비밀번호 재설정 요청을 받았습니다.',
    `아래 버튼을 눌러 새 비밀번호를 설정해 주세요. 링크는 ${String(minutes)}분 동안만 유효합니다.`,
    '본인이 요청한 것이 아니라면 이 메일을 무시하셔도 됩니다. 비밀번호는 변경되지 않습니다.',
  ];
  return {
    subject: title,
    text: `${paragraphs.join('\n\n')}\n\n비밀번호 재설정: ${input.url}\n`,
    html: layout(title, paragraphs, input.url, '비밀번호 재설정하기'),
  };
}

/** 이메일 변경 확인 (better-auth `user.changeEmail.sendChangeEmailConfirmation`) */
export function changeEmailConfirmationEmail(input: {
  url: string;
  newEmail: string;
}): EmailContent {
  const title = `[${SERVICE_NAME}] 이메일 변경 확인`;
  const paragraphs = [
    `이메일 주소를 ${input.newEmail}(으)로 변경하는 요청을 받았습니다.`,
    '아래 버튼을 눌러 변경을 승인해 주세요.',
    '본인이 요청한 것이 아니라면 이 메일을 무시하셔도 됩니다. 이메일은 변경되지 않습니다.',
  ];
  return {
    subject: title,
    text: `${paragraphs.join('\n\n')}\n\n이메일 변경 승인: ${input.url}\n`,
    html: layout(title, paragraphs, input.url, '이메일 변경 승인하기'),
  };
}

/**
 * 이메일 변경: 새 주소로 가는 링크, 현재 주소가 인증된 계정 (better-auth
 * `emailVerification.sendVerificationEmail`, `change-email-verification`). 현재 주소로 간 확인
 * 메일 다음 단계이고, 누르면 주소가 바뀌고 인증된다 (ADR-0153).
 */
export function changeEmailVerifiedEmail(input: {
  url: string;
  expiresInMinutes?: number;
}): EmailContent {
  // better-auth default emailVerification.expiresIn is 3600 s.
  const minutes = input.expiresInMinutes ?? 60;
  const title = `[${SERVICE_NAME}] 이메일 변경을 완료해 주세요`;
  const paragraphs = [
    `${SERVICE_NAME} 계정의 이메일 주소를 이 주소로 변경하는 요청을 받았습니다.`,
    `아래 버튼을 누르면 이메일 주소가 이 주소로 바뀌고 인증이 완료됩니다. 링크는 ${String(minutes)}분 동안만 유효합니다.`,
    '본인이 요청한 것이 아니라면 이 메일을 무시하셔도 됩니다.',
  ];
  return {
    subject: title,
    text: `${paragraphs.join('\n\n')}\n\n새 이메일로 바꾸기: ${input.url}\n`,
    html: layout(title, paragraphs, input.url, '새 이메일로 바꾸기'),
  };
}

/**
 * 이메일 변경: 새 주소로 가는 링크, 현재 주소가 미인증인 계정 (better-auth
 * `emailVerification.sendVerificationEmail`, `change-email-verification`; 카카오·네이버의 대체 주소
 * 포함). 누르면 주소만 바뀌고, 인증은 MY 설정의 '인증 메일 다시 보내기'로 한다 (ADR-0151·ADR-0153).
 */
export function changeEmailUnverifiedEmail(input: {
  url: string;
  expiresInMinutes?: number;
}): EmailContent {
  // better-auth default emailVerification.expiresIn is 3600 s.
  const minutes = input.expiresInMinutes ?? 60;
  const title = `[${SERVICE_NAME}] 새 이메일로 바꾼 뒤 인증해 주세요`;
  const paragraphs = [
    `${SERVICE_NAME} 계정의 이메일 주소를 이 주소로 변경하는 요청을 받았습니다.`,
    `아래 버튼을 누르면 이메일 주소가 이 주소로 바뀝니다. 링크는 ${String(minutes)}분 동안만 유효합니다.`,
    '이메일 인증은 주소가 바뀐 뒤 따로 해야 합니다.',
    "로그인한 뒤 MY 설정에서 '인증 메일 다시 보내기'를 누르고, 새로 받은 메일의 링크를 눌러 주세요.",
    '본인이 요청한 것이 아니라면 이 메일을 무시하셔도 됩니다.',
  ];
  return {
    subject: title,
    text: `${paragraphs.join('\n\n')}\n\n새 이메일로 바꾸기: ${input.url}\n`,
    html: layout(title, paragraphs, input.url, '새 이메일로 바꾸기'),
  };
}

/**
 * 개발용 SMS 발송기의 본인확인 인증번호 (SMS_PROVIDER=dev, ADR-0070): the code the development
 * sender texts to nobody, mailed to Mailpit instead (`sms-<number>@sms.buddha.local`). Never sent
 * in production, where the env schema refuses that sender.
 */
export function devVerificationCodeEmail(input: {
  code: string;
  expiresInMinutes: number;
}): EmailContent {
  const title = `[${SERVICE_NAME}] 개발용 SMS: 본인확인 인증번호 ${input.code}`;
  const paragraphs = [
    '개발용 발송기가 SMS 대신 보낸 메일입니다. 받는 주소의 숫자가 인증번호를 받을 휴대전화 번호입니다.',
    `본인확인 인증번호는 ${input.code}입니다. ${String(input.expiresInMinutes)}분 안에 입력해 주세요.`,
  ];
  const body = paragraphs.map((p) => `<p style="margin:0 0 12px">${escapeHtml(p)}</p>`).join('');
  return {
    subject: title,
    text: `${paragraphs.join('\n\n')}\n`,
    html:
      `<!doctype html><html lang="ko"><body style="font-family:Pretendard,-apple-system,` +
      `'Segoe UI',sans-serif;color:#1a1a1a;line-height:1.6;padding:24px">` +
      `<h1 style="font-size:18px;margin:0 0 16px">${escapeHtml(title)}</h1>${body}</body></html>`,
  };
}

/**
 * 관리자 알림 (#397, ADR-0218): a regular alert waits on the admin screen (M15-Q5 '정기 이메일'). The
 * words are fixed and the link is the admin list's (`<web origin>/admin/alerts`): what happened is
 * on the screen, so no producer's value reaches the mail.
 */
export function adminAlertEmail(input: { url: string }): EmailContent {
  const title = `[${SERVICE_NAME}] 관리자 알림이 있습니다`;
  const paragraphs = [
    '관리자 화면의 관리자 알림 목록에 새 알림이 있습니다.',
    '아래 버튼을 눌러 관리자 화면에서 확인해 주세요. 관리자 계정으로 로그인해야 열립니다.',
  ];
  return {
    subject: title,
    text: `${paragraphs.join('\n\n')}\n\n확인하기: ${input.url}\n`,
    html: layout(title, paragraphs, input.url, '관리자 알림 확인하기'),
  };
}

/**
 * The development SMS sender's mail of the urgent admin alert's text (ADR-0218), as
 * `devVerificationCodeEmail` is of the code: never sent in production.
 */
export function devAdminAlertSmsEmail(): EmailContent {
  const title = `[${SERVICE_NAME}] 개발용 SMS: 긴급 관리자 알림`;
  const paragraphs = [
    '개발용 발송기가 SMS 대신 보낸 메일입니다. 받는 주소의 숫자가 알림을 받을 관리자의 휴대전화 번호입니다.',
    `[${SERVICE_NAME}] 긴급 관리자 알림이 있습니다. 관리자 화면에서 확인해 주세요.`,
  ];
  const body = paragraphs.map((p) => `<p style="margin:0 0 12px">${escapeHtml(p)}</p>`).join('');
  return {
    subject: title,
    text: `${paragraphs.join('\n\n')}\n`,
    html:
      `<!doctype html><html lang="ko"><body style="font-family:Pretendard,-apple-system,` +
      `'Segoe UI',sans-serif;color:#1a1a1a;line-height:1.6;padding:24px">` +
      `<h1 style="font-size:18px;margin:0 0 16px">${escapeHtml(title)}</h1>${body}</body></html>`,
  };
}

/**
 * Every mail template, by name: functions declared in this file. The mail code sends what these
 * build and nothing else; a new mail is a new line here (with its example inputs in
 * templates.test.ts, which the compiler asks for, and any new input in its MAIL_INPUTS).
 */
export const MAIL_TEMPLATES = {
  verification: verificationEmail,
  passwordReset: passwordResetEmail,
  changeEmailConfirmation: changeEmailConfirmationEmail,
  changeEmailVerified: changeEmailVerifiedEmail,
  changeEmailUnverified: changeEmailUnverifiedEmail,
  devVerificationCode: devVerificationCodeEmail,
  adminAlert: adminAlertEmail,
  devAdminAlertSms: devAdminAlertSmsEmail,
} as const satisfies Record<string, (input: never) => EmailContent>;
