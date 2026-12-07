import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { NextRequest } from "next/server";

import {
  currentAddress,
  isGuardedPath,
  isScreenRequest,
  loginStartTarget,
  LOGIN_START_PATH,
  RETURN_TO_HEADER,
  SESSION_COOKIE_NAME,
} from "../src/lib/auth/proxy-rules";
import { proxy } from "../src/proxy";

/**
 * ============================================================================
 * 🔴 모든 요청이 지나가는 자리 — 잘못 잡으면 아무도 못 들어온다
 * ============================================================================
 * src/proxy.ts 는 이 사이트의 **모든 요청**을 지난다. 여기서 나는 사고는 둘 다
 * 사이트 전체를 멈춘다:
 *
 *   1. 🔴 /api/auth/… 를 잡으면 — 로그인하러 가는 요청을 다시 로그인으로 보내
 *      **무한 되돌기**가 된다. 아무도 못 들어온다.
 *   2. 정적 파일을 잡으면 — 쓸데없이 느려지고, 되돌기가 CSS·JS·이미지를 막는다
 *      (Next 문서가 matcher 대목에서 그대로 경고하는 것).
 *
 * 판정이 두 곳에 적혀 있다는 것이 이 파일의 핵심이다:
 *   · `config.matcher` — Next 가 읽는 **글자 그대로의** 정규식. 상수를 들여와
 *     쓰면 조용히 무시되므로(문서: "values need to be constants") 중복이 강제다.
 *   · `isGuardedPath` — proxy 함수 안에서 한 겹 더 보는 순수 함수.
 * 둘이 어긋나면 한쪽만 고친 사람이 사고를 낸다. 아래 셋째 묶음이 **같은 표로
 * 둘을 함께** 돌려 그것을 막는다.
 *
 * (본보기: dss-approvals 의 tests/proxy-rules.test.ts — 그대로 옮기되 이 집의
 * 실제 화면 주소·쿠키 이름·safeReturnTo·외부 API 통로로 맞췄다.)
 *
 * 🔴 **이 집(dss-inventory)에는 다른 사내 시스템이 세션 쿠키 없이 토큰으로
 * 부르는 통로(`/api/v1/*` · `/api/integration/*`)가 있다**(`src/lib/api/auth.ts`,
 * `src/lib/auth/portal-service-token.ts`). dss-approvals 에는 그런 통로가
 * 없었다. 처음에는(2026-12-07 1차) 제외 목록에 더하지 않고 멈춰 보고했고,
 * **그 뒤 사용자 승인을 받아**(같은 날) UNGUARDED_PREFIXES 에 더했다 —
 * 두 경로 모두 제 손으로 토큰을 검증하고(세션 쿠키를 안 본다), `/api/integration/*`
 * 다섯은 통합 로그인 포털이 제 코드에 경로를 박아 두고 실제로 두드린다(까닭은
 * auth/proxy-rules.ts 의 UNGUARDED_PREFIXES 머리말). 그래서 아래 GUARDED/UNGUARDED
 * 표는 **그 둘을 UNGUARDED 로** 적는다 — 🔴 다만 **제외 규칙이 너무 넓어서 사람이
 * 보는 화면까지 함께 빠지지 않는지**를 같은 표의 GUARDED 쪽(`/api/v10/x` 같은
 * 이웃 주소 포함)이 함께 지킨다.
 * ============================================================================
 */

const ROOT = process.cwd();

/** 🔴 줄바꿈을 LF 로 눕혀서 읽는다 — 이 저장소의 소스는 CRLF 가 섞여 있다. */
function readSource(relative: string): string {
  return readFileSync(path.join(ROOT, relative), "utf8").replace(/\r\n/g, "\n");
}

/**
 * 주석을 떼어 낸 코드만. 🔴 **글자로 재는 시험은 주석까지 긁는다** — 설명을
 * 지우는 대신 재는 쪽을 좁힌다(이 저장소의 다른 글자 시험들과 같은 처방,
 * 예 tests/request-manager-cards.test.ts).
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

/* ── 잡아야 하는 주소 / 잡으면 안 되는 주소 ──────────────────────────────
   아래 셋째 묶음에서 matcher 글자와 isGuardedPath 를 **같은 표로** 견준다.
   그래서 여기에는 질의문자열 없이 경로만 적는다 — matcher 는 경로만 본다. */

const GUARDED: [string, string][] = [
  ["/", "첫 화면(재고 현황)"],
  ["/entries", "기록 내역 화면"],
  ["/approvals", "결재 화면"],
  ["/settings/delegations", "결재권 위임 설정 화면"],
  ["/print/parts", "인쇄 화면 — 머리말은 없지만 requireSession 이 직접 지킨다"],
  ["/api/authorize", "🔴 /api/auth 로 시작하지만 다른 주소다 — 토막 단위로 견뎌야 한다"],
  ["/logindepot", "login 으로 시작하지만 다른 주소다"],
  [
    "/api/v10/x",
    "🔴 /api/v1 로 시작하지만 다른 주소다(가상의 v10) — 토막 끝($ 또는 /)까지 봐야 한다. " +
      "제외 규칙이 너무 넓으면 이런 이웃 주소까지 빠지는데, 그것이 바로 사람이 보는 화면이 뚫리는 길이다.",
  ],
  [
    "/api/integrationx",
    "🔴 /api/integration 로 시작하지만 다른 주소다(가상) — 같은 토막 경계 확인.",
  ],
  [
    "/api/v1extra/parts",
    "🔴 /api/v1 뒤에 바로 다른 글자가 붙는 주소(가상) — '/' 나 끝이 아니면 같은 통로가 아니다.",
  ],
];

const UNGUARDED: [string, string][] = [
  ["/api/auth", "🔴 로그인 통로"],
  ["/api/auth/", "🔴 로그인 통로(끝 슬래시)"],
  ["/api/auth/sso/start", "🔴 로그인 통로 — 잡으면 무한 되돌기"],
  ["/api/auth/sso/callback", "🔴 포털이 돌려보내는 자리"],
  ["/api/auth/sso/backchannel-logout", "🔴 포털이 뒤로 부르는 자리"],
  ["/API/AUTH/sso/start", "🔴 대소문자를 바꿔도 로그인 통로다 — Next 는 matcher 를 대소문자 없이 본다"],
  [
    "/api/v1",
    "🔴 A/S 등 외부 시스템이 토큰(checkApiToken)으로 자기를 밝히는 통로의 뿌리 — 2026-12-07 사용자 " +
      "승인으로 제외됨(보고서 참고). proxy 는 낙관적 확인일 뿐이고 진짜 판정은 각 라우트의 토큰 검사가 한다.",
  ],
  ["/api/v1/", "🔴 같은 통로(끝 슬래시)"],
  ["/api/v1/parts", "🔴 A/S 등 외부 시스템이 토큰으로 부르는 읽기 통로"],
  ["/api/v1/stock-requests", "🔴 A/S 가 부품 반출/반환 신청을 올리는 쓰기 통로(checkApiWriteToken)"],
  [
    "/api/integration",
    "🔴 통합 로그인 포털이 포털 서비스 토큰(verifyPortalServiceToken)으로 부르는 통로의 뿌리 — " +
      "포털 코드에 다섯 경로가 글자로 박혀 있다(2026-12-07 실측).",
  ],
  ["/api/integration/", "🔴 같은 통로(끝 슬래시)"],
  ["/api/integration/approvals", "🔴 통합 승인함이 포털 서비스 토큰으로 부르는 통로"],
  ["/api/integration/notifications", "🔴 통합 알림함이 포털 서비스 토큰으로 부르는 통로"],
  ["/login", "로그인이 거절된 까닭을 보여주는 화면"],
  ["/login/", "같은 화면(끝 슬래시)"],
  ["/_next/static/chunks/main.js", "Next 내부 자산"],
  ["/_next/image", "이미지 최적화"],
  ["/_next/webpack-hmr", "개발 서버의 새로고침 통로"],
  ["/favicon.ico", "정적 파일"],
  ["/robots.txt", "정적 파일"],
];

/* ── 1. 잡아야 하는 주소 ──────────────────────────────────────────────── */

test("사람이 보는 화면 주소는 잡는다", () => {
  for (const [pathname, why] of GUARDED) {
    assert.equal(isGuardedPath(pathname), true, `${pathname} — ${why}`);
  }
});

/* ── 2. 🔴 잡으면 안 되는 주소 ───────────────────────────────────────── */

test("🔴 로그인 통로(/api/auth/…)는 잡지 않는다 — 잡으면 무한 되돌기다", () => {
  // 이 묶음이 이 파일에서 가장 중요하다. 여기가 깨지면 로그인하러 가는 요청이
  // 다시 로그인으로 가고, 사이트에 아무도 들어오지 못한다.
  for (const [pathname, why] of UNGUARDED.filter(([p]) => p.toLowerCase().includes("/api/auth"))) {
    assert.equal(isGuardedPath(pathname), false, `${pathname} — ${why}`);
  }
});

test("로그인 화면과 정적 파일도 잡지 않는다", () => {
  for (const [pathname, why] of UNGUARDED) {
    assert.equal(isGuardedPath(pathname), false, `${pathname} — ${why}`);
  }
});

test("주소로 보이지 않는 값에는 손대지 않는다", () => {
  assert.equal(isGuardedPath(""), false);
  assert.equal(isGuardedPath("entries"), false);
  assert.equal(isGuardedPath("https://evil.example/x"), false);
});

/* ── 3. 🔴 matcher 글자와 판정이 어긋나지 않는다 ─────────────────────── */

/**
 * src/proxy.ts 에 **글자로** 적힌 matcher 를 읽어 정규식으로 만든다.
 *
 * 왜 글자를 읽는가: Next 는 matcher 를 빌드 때 정적으로 읽는다. 상수를 들여와
 * 쓰면 무시되므로 이 판정만은 중복이 강제된다 — 그 중복이 갈라지지 않는지를
 * 보는 것이 이 시험이다.
 */
function matcherFromSource(): RegExp {
  const source = readSource("src/proxy.ts");
  const found = source.match(/matcher:\s*\[\s*("(?:[^"\\]|\\.)*")/);
  assert.ok(found, "src/proxy.ts 에서 config.matcher 를 찾지 못했습니다");
  // 큰따옴표 문자열이라 JSON 으로 그대로 풀린다. 역슬래시가 한 겹 삼켜졌다면
  // 여기서 바로 터진다 — 그 편이 조용히 다른 정규식이 되는 것보다 낫다.
  const pattern: string = JSON.parse(found[1]);
  return new RegExp(`^${pattern}[/#?]?$`, "i");
}

test("🔴 config.matcher 와 isGuardedPath 가 같은 답을 낸다", () => {
  const matcher = matcherFromSource();
  for (const [pathname, why] of [...GUARDED, ...UNGUARDED]) {
    assert.equal(
      matcher.test(pathname),
      isGuardedPath(pathname),
      `${pathname} — ${why}\n  matcher 와 isGuardedPath 가 갈렸습니다. 한쪽만 고친 것이 아닌지 보세요.`,
    );
  }
});

/* ── 4. 가려던 주소를 어떻게 싣는가 ─────────────────────────────────── */

test("경로와 질의문자열이 그대로 살아서 실린다", () => {
  assert.equal(currentAddress("/", ""), "/");
  assert.equal(currentAddress("/", "?x=1"), "/?x=1");
  assert.equal(currentAddress("/entries", ""), "/entries");
  assert.equal(currentAddress("/approvals", "?status=pending"), "/approvals?status=pending");
});

test("🔴 로그인/API 통로를 가리키는 주소는 되돌아갈 곳이 되지 못한다", () => {
  // matcher 와 isGuardedPath 가 둘 다 뚫린 최악의 경우에도 되돌기가 생기지
  // 않는다 — safeReturnTo 가 세 번째 겹이다. (session-codec.ts 의 safeReturnTo 는
  // "/api/" 로 시작하는 값을 통째로 "/" 로 떨구므로 /api/auth 류도 함께 막힌다.)
  assert.equal(currentAddress("/api/auth/sso/start", "?returnTo=%2F"), "/");
  assert.equal(currentAddress("/api/auth/sso/callback", "?code=x"), "/");
});

test("🔴 머리말에 그대로 실을 수 있는 형태로만 돌려준다", () => {
  // 한글이 든 주소를 날것으로 Headers 에 넣으면 그 자리에서 TypeError 가 난다
  // (ByteString). proxy 가 그 값을 머리말에 싣기 때문에 실제로 일어나는 일이다.
  // 🔴 이 집(재고관리)은 부품 이름이 주소에 실릴 수 있어 특히 위험하다.
  const raw = "/entries?q=예시부품";
  assert.throws(() => new Headers().set(RETURN_TO_HEADER, raw), TypeError);

  const value = currentAddress("/entries", "?q=예시부품");
  assert.doesNotThrow(() => new Headers().set(RETURN_TO_HEADER, value));
  assert.equal(value, "/entries?q=%EC%98%88%EC%8B%9C%EB%B6%80%ED%92%88");
});

test("🔴 밖을 가리키는 값은 첫 화면으로 떨군다", () => {
  // 판정 자체는 session-codec.ts 의 safeReturnTo 가 맡는다. 여기서는
  // proxy-rules 가 그 판정을 **거치기는 하는지**만 한 줄로 확인한다.
  assert.equal(currentAddress("//evil.example", ""), "/");
  assert.equal(loginStartTarget("//evil.example"), LOGIN_START_PATH);
});

test("로그인 통로로 보내는 주소의 모양", () => {
  assert.equal(loginStartTarget("/"), LOGIN_START_PATH);
  assert.equal(loginStartTarget("/entries"), `${LOGIN_START_PATH}?returnTo=%2Fentries`);
  assert.equal(
    loginStartTarget(currentAddress("/approvals", "?status=pending")),
    `${LOGIN_START_PATH}?returnTo=%2Fapprovals%3Fstatus%3Dpending`,
  );
  // 🔴 로그인 통로를 그대로 열면 returnTo 가 붙지 않는다 — 되돌기가 생기지 않는다.
  assert.equal(loginStartTarget(LOGIN_START_PATH), LOGIN_START_PATH);
});

/* ── 5. 구조 — 무엇이 어디에 있고 무엇에 닿지 않는가 ────────────────── */

const proxyCode = stripComments(readSource("src/proxy.ts"));
const layoutCode = stripComments(readSource("src/app/(app)/layout.tsx"));
const sessionCode = stripComments(readSource("src/lib/auth/session.ts"));
const cookiesCode = stripComments(readSource("src/lib/auth/cookies.ts"));

test("🔴 Next 16 의 이름으로 놓여 있다 — src/proxy.ts 의 proxy 함수", () => {
  // Next 16 에서 middleware 가 proxy 로 바뀌었다. 옛 이름으로 둔 파일은
  // **조용히 안 돈다** — 그러면 로그인 없이 연 주소가 전부 첫 화면으로 떨어지고
  // 아무도 그 까닭을 모른다.
  assert.ok(fs.existsSync(path.resolve(ROOT, "src/proxy.ts")), "src/proxy.ts 가 없습니다");
  assert.equal(
    fs.existsSync(path.resolve(ROOT, "src/middleware.ts")),
    false,
    "src/middleware.ts 는 Next 16 에서 더 이상 그 이름으로 불리지 않습니다",
  );
  assert.match(proxyCode, /export function proxy\(request: NextRequest\)/);
});

test("🔴 proxy 는 쿠키가 있는지만 본다 — 세션 해석에 닿지 않는다", () => {
  // 이 자리는 미리 가져오는 요청까지 포함해 모든 요청마다 돈다. 여기에 세션
  // 해석·서명 검증이 들어오면 사이트 전체가 느려지고, 실행 환경 문제를 새로
  // 떠안는다. 진짜 판정은 화면 틀의 requireSession 이 그대로 한다.
  assert.match(proxyCode, /request\.cookies\.has\(SESSION_COOKIE_NAME\)/);
  for (const forbidden of ["@/lib/auth/session", "@/lib/env", "getSession", "decodeSession", "drizzle"]) {
    assert.equal(
      proxyCode.includes(forbidden),
      false,
      `src/proxy.ts 가 ${forbidden} 에 닿습니다 — proxy 에서 인증을 판정하지 않습니다`,
    );
  }
});

test("🔴 쿠키 이름이 cookies.ts 와 같다", () => {
  // proxy-rules.ts 는 cookies.ts 를 직접 import 하는 대신(그 파일이 env 를 끌고
  // 오므로, 모든 요청이 지나는 자리를 가볍게 두려고) 이름을 한 번 더 적는다. 두
  // 값이 갈라지면 proxy 가 늘 「쿠키 없음」으로 보고 로그인한 사람까지 로그인
  // 통로로 되돌린다.
  assert.equal(SESSION_COOKIE_NAME, "inventory_session");
  assert.match(cookiesCode, new RegExp(`export const SESSION_COOKIE = "${SESSION_COOKIE_NAME}";`));
});

test("가려던 주소가 화면 틀까지 가는 길", () => {
  // proxy 가 **요청** 머리말에 싣고(응답 머리말이 아니다 — 그것은 브라우저로
  // 나간다), 화면 틀이 그것을 읽어 requireSession 으로 넘긴다.
  assert.match(proxyCode, /NextResponse\.next\(\{\s*request:\s*\{\s*headers\s*\}\s*\}\)/);
  assert.match(proxyCode, /headers\.set\(RETURN_TO_HEADER, returnTo\)/);

  assert.match(layoutCode, /headers\(\)\)\.get\(RETURN_TO_HEADER\)/);
  assert.match(layoutCode, /requireSession\(requestedAddress\)/);

  // 🔴 머리말에서 읽은 값도 반드시 safeReturnTo 를 거친다. 그 한 곳이
  // session.ts 의 requireSession 이다.
  assert.match(sessionCode, /const target = safeReturnTo\(returnTo\);/);
});

test("proxy 와 requireSession 이 같은 곳으로 보낸다", () => {
  // 두 길(쿠키가 없다 / 쿠키는 있는데 무효다)이 서로 다른 주소로 보내면
  // 한쪽만 고쳐졌을 때 알아채기 어렵다.
  assert.equal(LOGIN_START_PATH, "/api/auth/sso/start");
  assert.ok(sessionCode.includes(`"${LOGIN_START_PATH}"`), "auth/session.ts 가 다른 곳으로 보냅니다");
  // 여기만 보통 문자열이다 — session.ts 가 쓰는 템플릿 리터럴의 글자를 그대로
  // 견주려면 "${…}" 가 값으로 바뀌지 않아야 한다.
  assert.ok(
    sessionCode.includes(LOGIN_START_PATH + "?returnTo=" + "${encodeURIComponent(target)}"),
    "auth/session.ts 가 returnTo 를 다른 모양으로 붙입니다",
  );
});

/* ── 6. 🔴 쿠키가 없을 때 — 화면을 여는 요청이냐, 화면 안에서 보낸 요청이냐 ──
   ============================================================================
   🔴 이 묶음만은 순수 함수가 아니라 **proxy 함수 자체를 돌린다.** 위 묶음들이
   보는 것은 「무엇을 잡는가」이고, 여기서 보는 것은 「잡아서 무엇을 돌려주는가」
   다 — 상태 코드와 본문은 소스 글자로 재면 「있는가」만 통과하고 **뒤집혀 있어도
   모른다.**

   여기서 틀리면 나는 사고가 특히 크다: 화면을 여는 요청까지 401 로 보내면
   사이트가 통째로 흰 화면이 된다. 그래서 **양쪽을 같은 표로 함께** 센다.
   ============================================================================ */

const ORIGIN = "http://localhost:3800";

/** 쿠키 없이 이 주소를 두드린다. 머리말은 브라우저가 붙이는 값을 흉내 낸다. */
function withoutCookie(pathAndSearch: string, headers: Record<string, string>) {
  return proxy(new NextRequest(`${ORIGIN}${pathAndSearch}`, { headers }));
}

/** 세션 쿠키를 들고 두드린다. 값은 보지 않으므로(있는지만 본다) 아무 글자나 된다. */
function withCookie(pathAndSearch: string, headers: Record<string, string>) {
  return proxy(
    new NextRequest(`${ORIGIN}${pathAndSearch}`, {
      headers: { ...headers, cookie: `${SESSION_COOKIE_NAME}=whatever` },
    }),
  );
}

/** 화면을 여는 요청 — 303 이어야 한다(오늘까지의 동작 그대로). */
const SCREEN_HEADERS: [Record<string, string>, string][] = [
  [{ "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }, "주소창에 치거나 링크를 누른 것"],
  [
    { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-purpose": "prefetch" },
    "🔴 엑셀 내려받기 링크(<a href=\"/api/export/parts…\">)도 이 모양으로 온다",
  ],
  [{ "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" }, "<iframe> 안에서 문서를 여는 것 — 거기도 문서다"],
  [{ "sec-fetch-mode": "navigate" }, "Mode 만 오는 쪽"],
  [{ "sec-fetch-dest": "document" }, "Dest 만 오는 쪽"],
  [{}, "🔴 머리말이 아예 없다 — 구형 브라우저·curl. 모르면 지금 동작(303)을 지킨다"],
  [{ "SEC-FETCH-MODE": "NAVIGATE" }, "대소문자가 달라도 화면이다"],
];

/** 이미 열린 화면 **안에서** 보낸 요청 — 401 이어야 한다. */
const IN_SCREEN_HEADERS: [Record<string, string>, string][] = [
  [{ "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" }, "fetch() — 화면 안에서 보내는 요청"],
  [{ "sec-fetch-mode": "same-origin", "sec-fetch-dest": "empty" }, "XMLHttpRequest · 같은 출처 fetch"],
  [{ "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" }, "<img src> — 깨진 그림으로 보인다"],
  [{ "sec-fetch-mode": "no-cors", "sec-fetch-dest": "script" }, "<script src>"],
];

/**
 * 🔴 401 의 본문. **proxy.ts 를 보고 베끼지 않고 여기 따로 적는다** — 같은 곳을
 * 두 번 읽으면 뒤집혀도 통과한다. 모양을 고치려면 두 파일을 함께 고쳐야 한다.
 */
const UNAUTHENTICATED_BODY = { error: "unauthorized", message: "로그인이 필요합니다." };

test("🔴 화면을 여는 요청과 화면 안의 요청을 가른다 — isScreenRequest", () => {
  // 표가 비어 있으면 아래 단언이 한 번도 안 돌고도 통과한다. 먼저 센다.
  assert.ok(SCREEN_HEADERS.length >= 6 && IN_SCREEN_HEADERS.length >= 4);
  for (const [headers, why] of SCREEN_HEADERS) {
    assert.equal(isScreenRequest(new Headers(headers)), true, `${JSON.stringify(headers)} — ${why}`);
  }
  for (const [headers, why] of IN_SCREEN_HEADERS) {
    assert.equal(isScreenRequest(new Headers(headers)), false, `${JSON.stringify(headers)} — ${why}`);
  }
});

test("🔴 쿠키가 없고 화면을 여는 요청이면 303 — 가려던 주소를 싣고 로그인으로", () => {
  // 🔴 이 단언이 깨지면 사이트에 아무도 못 들어온다. 새 갈래를 더하면서 가장
  // 먼저 지켜야 하는 것이다.
  const expected = new URL(loginStartTarget(currentAddress("/entries", "?page=2")), ORIGIN).toString();

  for (const [headers, why] of SCREEN_HEADERS) {
    const response = withoutCookie("/entries?page=2", headers);
    assert.equal(response.status, 303, `${JSON.stringify(headers)} — ${why}`);
    assert.equal(response.headers.get("location"), expected, `${why} — 가려던 주소가 실리지 않았습니다`);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
});

test("🔴 쿠키가 없고 화면 안에서 보낸 요청이면 401 — 되돌리지 않는다", async () => {
  for (const [headers, why] of IN_SCREEN_HEADERS) {
    const response = withoutCookie("/entries?page=2", headers);
    assert.equal(response.status, 401, `${JSON.stringify(headers)} — ${why}`);
    // 🔴 되돌리지 않는다. Location 이 남아 있으면 fetch 가 그대로 따라간다.
    assert.equal(response.headers.get("location"), null, `${why} — 되돌림이 남아 있습니다`);
    assert.match(response.headers.get("content-type") ?? "", /^application\/json/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    // 🔴 본문이 JSON 이어야 한다 — 받는 쪽이 response.json() 으로 읽을 수 있게.
    assert.deepEqual(await response.json(), UNAUTHENTICATED_BODY, `${why} — 본문 모양이 다릅니다`);
  }
});

test("🔴 401 의 모양이 /api/export/parts 의 그것과 같다 — 두 벌로 갈라지지 않는다", () => {
  // 같은 상황(세션 쿠키 없음)에 두 자리가 서로 다른 말을 하면, 쓰는 사람은 같은
  // 실패를 두 가지 문장으로 보게 된다. 라우트 쪽 글자를 읽어 맞댄다.
  const exportRoute = stripComments(readSource("src/app/api/export/parts/route.ts"));
  assert.ok(
    exportRoute.includes(
      `{ error: "${UNAUTHENTICATED_BODY.error}", message: "${UNAUTHENTICATED_BODY.message}" }`,
    ),
    "/api/export/parts 가 다른 모양을 씁니다 — proxy 의 401 과 갈라졌습니다",
  );
});

test("🔴 쿠키가 있으면 둘 다 그냥 통과하고 가려던 주소가 머리말에 실린다", () => {
  // 쿠키가 있을 때는 갈래가 없다 — 화면이든 fetch 든 통과시키고 머리말만 싣는다.
  // 🔵 재는 법: NextResponse.next({ request: { headers } }) 가 더한 **요청**
  // 머리말은 Next 가 `x-middleware-request-…` 라는 이름으로 되돌려 준다(실측).
  // 겉에서 그 값을 볼 수 있는 길이 이것뿐이다 — Next 가 이 방식을 바꾸면 여기서
  // 먼저 깨지고, 그때는 깨지는 편이 맞다(머리말이 조용히 안 실리면 세션이 끊긴
  // 사람이 또 주소를 잃는다).
  for (const [headers, why] of [...SCREEN_HEADERS, ...IN_SCREEN_HEADERS]) {
    const response = withCookie("/entries?page=2", headers);
    assert.equal(response.status, 200, `${JSON.stringify(headers)} — ${why}`);
    assert.equal(response.headers.get("x-middleware-next"), "1", `${why} — 통과시키지 않았습니다`);
    assert.equal(response.headers.get("location"), null, `${why} — 되돌리고 있습니다`);
    assert.equal(
      response.headers.get(`x-middleware-request-${RETURN_TO_HEADER}`),
      currentAddress("/entries", "?page=2"),
      `${why} — 가려던 주소가 요청 머리말에 실리지 않았습니다`,
    );
  }
});

test("🔴 제외한 주소는 401 로도 가지 않는다 — 로그인·외부 API·통합 알림이 먼저다", () => {
  // 새 갈래를 쿠키 검사보다 앞에 두면 /api/auth/… 가 401 이 되어 로그인이 통째로
  // 막히고, /api/v1/… 이 401 이 되어 A/S 의 반출 신청이, /api/integration/… 이
  // 401 이 되어 포털의 통합 알림·결재가 깨진다. 제외 판정(isGuardedPath)이
  // 여전히 맨 앞인지 결과로 확인한다.
  for (const [pathname, why] of UNGUARDED) {
    for (const [headers] of [...SCREEN_HEADERS, ...IN_SCREEN_HEADERS]) {
      const response = withoutCookie(pathname, headers);
      assert.equal(response.status, 200, `${pathname} — ${why}`);
      assert.equal(response.headers.get("x-middleware-next"), "1", `${pathname} — ${why}`);
    }
  }
});
