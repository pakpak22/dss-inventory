/**
 * proxy(src/proxy.ts)가 「어떤 주소를 잡고, 로그인 통로로 무엇을 실어 보내는가」를
 * 정하는 한 곳.
 *
 * ── 왜 파일을 따로 두는가 ───────────────────────────────────────────────
 * src/proxy.ts 는 next/server 를 끌고 오고 **모든 요청마다** 도는 자리라, 판정 하나를
 * 보려고 그 파일을 통째로 부를 수 없다. 그래서 판정만 여기 순수 함수로 둔다.
 *
 * 🔵 이 집(dss-inventory)에는 이미 「로그인 뒤 돌아갈 곳」을 거르는 함수
 * `safeReturnTo` 가 있다(session-codec.ts) — 밖을 가리키는가·로그인/API 통로를
 * 가리키는가를 그 함수가 가린다. 그래서 그 판정을 **또 만들지 않고** 그대로 가져다
 * 쓴다. 이 파일이 더하는 것은 **머리말(헤더)에 실을 수 있는 형태로 바꾸는 것**
 * 하나뿐이다(아래 toHeaderSafe) — 그 값은 부품 이름 같은 한글이 들어 있을 수 있는데,
 * ByteString 만 받는 Headers 에 날것으로 넣으면 TypeError 가 난다(그 자리에서 proxy 가
 * 통째로 죽는다, dss-po 실측).
 *
 * ── proxy 가 하는 일은 「주워 담기」뿐이다 ──────────────────────────────
 * 🔴 **여기서도 proxy 에서도 인증을 판정하지 않는다.** 보는 것은 세션 쿠키가
 * 있는지 **없는지**뿐이다. 서명 검증도, 세션 해석도 하지 않는다. Next 문서가
 * 이것을 optimistic check(낙관적 확인)라 부른다
 * (node_modules/next/dist/docs/01-app/02-guides/authentication.md,
 *  "Optimistic checks with Proxy (Optional)").
 *
 * 진짜 인증 판정은 지금까지처럼 화면 틀의 requireSession(auth/session.ts)이 그대로
 * 한다. proxy 는 그 방어선을 **옮기는 것이 아니라**, 그 앞에 「가려던 주소를 주워
 * 담는 자리」를 하나 더 두는 것이다. 그래서 둘 다 필요하다:
 *
 *   쿠키가 아예 없다  → proxy 가 곧바로 로그인 통로로 보낸다(주소를 싣고)
 *   쿠키는 있으나 무효 → proxy 는 통과시키고, 대신 지금 주소를 요청 머리말에
 *                       실어 보낸다. requireSession 이 그 머리말을 받아 같은
 *                       주소를 싣고 로그인 통로로 보낸다.
 *
 * 두 번째 길이 없으면 만료·위조된 쿠키를 든 사람은 여전히 주소를 잃는다.
 */
import { safeReturnTo } from "./session-codec";

/**
 * proxy 가 지금 주소를 실어 보내는 **요청** 머리말의 이름.
 *
 * Next 서버 레이아웃은 지금 주소가 무엇인지 알 방법이 없다 — 그래서 이 머리말이
 * 있다. proxy 가 NextResponse.next({ request: { headers } }) 로 더하고
 * (app)/layout.tsx 가 headers() 로 읽는다. 응답 머리말이 아니라 **요청** 머리말이다:
 * 브라우저로 나가지 않는다.
 *
 * 🔴 그래도 이 값은 믿지 않는다. proxy 가 잡지 않는 주소(아래 UNGUARDED_PREFIXES)
 * 에서는 브라우저가 보낸 같은 이름의 머리말이 그대로 서버에 닿을 수 있다. 읽는
 * 쪽은 반드시 safeReturnTo 를 거친다(session.ts 의 requireSession 이 한다).
 */
export const RETURN_TO_HEADER = "x-inventory-return-to";

/**
 * 세션 쿠키의 이름. **있는지 없는지만** 보는 데 쓴다.
 *
 * 🔴 auth/cookies.ts 의 SESSION_COOKIE 와 같은 값을 여기 한 번 더 적는다. 그
 * 파일을 그대로 import 해도(지금은) env 밖에 안 딸려 오지만, **모든 요청이
 * 지나가는 자리**에 세션 쪽 파일을 연결해 두면 나중에 그 파일이 무거워지는 날
 * proxy 가 그걸 그대로 업게 된다. 이름 하나를 베끼는 편이 싸다. 두 값이 갈라지지
 * 않게 proxy-rules.test.ts 가 auth/cookies.ts 의 글자를 읽어 대조한다.
 */
export const SESSION_COOKIE_NAME = "inventory_session";

/** 로그인 왕복이 시작되는 자리. auth/session.ts 의 requireSession 이 보내는 곳과 같아야 한다. */
export const LOGIN_START_PATH = "/api/auth/sso/start";

/**
 * 🔴 proxy 가 **잡지 말아야 할** 자리.
 *
 * · /api/auth/… — 로그인 통로 그 자체다. 잡으면 로그인하러 가는 요청을 다시
 *   로그인으로 보내 **무한 되돌기**가 된다. 사이트에 아무도 못 들어온다.
 * · /login — 로그인이 거절된 까닭을 보여주는 화면이다(`(public)/login/page.tsx`).
 *   거기서 또 로그인으로 보내면 사람은 이유를 영영 볼 수 없다.
 * · /_next/… — 개발 서버의 HMR 까지 포함한 Next 내부 자산. 잡을 이유가 없다.
 * · /api/v1/… · /api/integration/… — 🔴 **보호를 뚫는 구멍이 아니다.** 이 아래
 *   통로는 세션 쿠키를 아예 안 보고 **제 손으로 토큰을 검증한다**:
 *     - `/api/v1/*`(parts·stock-requests·oh-templates·return-candidates 등) —
 *       `checkApiToken`/`checkApiWriteToken`(`src/lib/api/auth.ts`). A/S 가
 *       부품 반출 신청을 올리고 부품 현황을 읽어 가는 통로다.
 *     - `/api/integration/*`(approvals·approval-history·delegations·
 *       notifications·notification-settings) — `verifyPortalServiceToken`
 *       (`src/lib/auth/portal-service-token.ts`). **통합 로그인 포털
 *       (`dss-auth`)이 이 다섯 경로를 제 코드에 글자로 박아 두고 실제로
 *       두드린다**(2026-12-07 메인이 `dss-auth/src/lib` 에서 실측) — 재고의
 *       알림·결재가 포털의 통합 알림함/승인함에 모이는 통로가 바로 이것이다.
 *   proxy 가 세션 쿠키 없음을 이유로 이 통로들을 로그인으로 돌려보내면(303),
 *   토큰만 들고 오는 외부 호출은 JSON 대신 리다이렉트를 받아 **조용히
 *   깨진다** — 포털의 통합 알림/결재에서 재고 몫이 사라지고, A/S 의 반출
 *   신청도 막힌다. **proxy 는 낙관적 확인일 뿐이고 진짜 자격 판정은 각
 *   라우트의 토큰 검사가 그대로 한다** — 여기서 빼도 보안이 약해지지 않는다.
 *   (2026-12-07, 사용자 승인. dss-board 도 같은 까닭으로 같은 결론.)
 *
 * 마침표가 든 주소(/favicon.ico · /robots.txt · 이미지)도 뺀다 — 아래
 * isGuardedPath 를 보라.
 *
 * 앞뒤로 토막(segment) 단위로 견준다: "/api/authorize" 는 "/api/auth" 로,
 * "/api/v10" 은 "/api/v1" 로 시작하지만 각각 다른 주소다 — isGuardedPath 의
 * 토막 비교(`=== prefix` 또는 `startsWith(prefix + "/")`)가 그것을 가린다.
 */
const UNGUARDED_PREFIXES = ["/api/auth", "/api/v1", "/api/integration", "/login", "/_next"] as const;

/**
 * proxy 가 이 주소를 잡아야 하는가.
 *
 * 🔴 src/proxy.ts 의 `config.matcher` 와 **같은 판정**이다. matcher 가 이미
 * 걸러 주는데 또 보는 이유: matcher 는 글자로 적은 정규식이라 누군가 한 조각을
 * 고치면 조용히 틀어지고, 그때 나는 사고가 하필 **무한 되돌기**(아무도 못
 * 들어옴)다. 두 겹으로 막아 두고 둘이 어긋나지 않는지를 시험이 본다
 * (proxy-rules.test.ts — matcher 글자를 읽어 이 함수와 대조한다).
 *
 * 대소문자를 내려 견주는 것은 Next 가 matcher 를 대소문자 구분 없이 컴파일하기
 * 때문이다.
 */
export function isGuardedPath(pathname: string): boolean {
  // 주소로 보이지 않는 값은 건드리지 않는다. 모르는 것에 손대지 않는 쪽이 안전하다.
  if (!pathname.startsWith("/")) return false;

  // 끝의 '/' 를 떼고 견준다. Next 는 "/login/" 을 "/login" 으로 되돌리지만,
  // 그 되돌림보다 proxy 가 먼저 도는 경우가 있다.
  const trimmed = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  const path = trimmed.toLowerCase();

  for (const prefix of UNGUARDED_PREFIXES) {
    if (path === prefix || path.startsWith(`${prefix}/`)) return false;
  }

  // 🔴 정적 파일. 마침표가 **어디에든** 있으면 뺀다 — matcher 쪽 `.*\.` 와 같은
  // 규칙이다. 화면 주소에 마침표를 쓰지 않는 대신(번호에는 나오지 않는다)
  // 규칙 하나로 /favicon.ico · /robots.txt · /images/logo.png 를 모두 덮는다.
  if (path.includes(".")) return false;

  return true;
}

/** 머리말(헤더)에 그대로 실을 수 있는 글자의 범위: '!' 부터 '~' 까지. */
const FIRST_HEADER_SAFE_CODE = 0x21;
const LAST_HEADER_SAFE_CODE = 0x7e;

/**
 * 머리말에 실을 수 있는 형태로 고친다.
 *
 * 🔴 이것이 없으면 한글이 든 주소에서 **그 자리가 TypeError 로 죽는다.** 요청
 * 머리말의 값은 ByteString(0~255)이라, "결"(U+ACB0) 같은 글자를 그대로 넣으면
 * Headers.set 이 던진다(실측 — RF_Service_System 에서 한글을 HTTP 머리말에 넣어
 * 요청이 아예 안 나간 사고가 있었다). 퍼센트로 바꾸면 주소창에는 그대로 한글로
 * 보이고 화면의 searchParams 도 그대로 읽는다 — 잃는 것이 없다.
 *
 * 🔴 **이 집(재고관리)은 부품 이름이 주소에 실릴 수 있어 특히 위험하다**(목록
 * 찾기 상자가 주소 상태로 간다). 이 함수가 없으면 「PCB」 같은 영문 품명은
 * 멀쩡하다가 한글 품명으로 찾은 순간 조용히 죽는다.
 *
 * 문자열의 for…of 는 서로게이트 쌍(이모지)을 한 글자로 돌려준다. encodeURIComponent
 * 가 던지는 경우(짝 없는 서로게이트)는 애초에 정상적인 주소에서 나올 수 없으니
 * 그 글자만 버린다.
 */
function toHeaderSafe(value: string): string {
  let result = "";
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code >= FIRST_HEADER_SAFE_CODE && code <= LAST_HEADER_SAFE_CODE) {
      result += character;
      continue;
    }
    try {
      result += encodeURIComponent(character);
    } catch {
      // 짝 없는 서로게이트 하나 — 건너뛴다.
    }
  }
  return result;
}

/**
 * 지금 요청이 가리키던 주소. 로그인을 마치고 돌아올 곳이다.
 *
 * 🔴 여기서 `safeReturnTo`(밖을 가리키는가·로그인/API 통로를 가리키는가)를 거친
 * 뒤에 `toHeaderSafe`(머리말에 실을 수 있는 형태로)를 한 번 더 거친다 — 돌려주는
 * 값은 **머리말에 그대로 실을 수 있는 형태**여야 한다.
 *
 * `search` 는 '?' 를 포함한 모양이거나 빈 문자열이다(URL.search 그대로). Next 가
 * 제 내부 질의(_rsc)를 미리 떼고 주므로 그것까지 실릴 걱정은 없다.
 */
export function currentAddress(pathname: string, search: string): string {
  return toHeaderSafe(safeReturnTo(`${pathname}${search}`));
}

/**
 * 로그인 통로로 보낼 곳(이 사이트 안의 경로).
 *
 * auth/session.ts 의 requireSession 이 만드는 것과 **같은 모양**이다. 한쪽만
 * 고치면 두 길의 동작이 갈리므로 시험이 둘을 함께 본다.
 *
 * 못 믿을 값이면 returnTo 를 아예 붙이지 않는다 — 첫 화면으로 간다.
 */
export function loginStartTarget(returnTo: string): string {
  const target = safeReturnTo(returnTo);
  if (target === "/") return LOGIN_START_PATH;
  return `${LOGIN_START_PATH}?returnTo=${encodeURIComponent(target)}`;
}
