import { getCloudflareContext } from "@opennextjs/cloudflare";
import { addDays, kstDateKey } from "@/lib/kst";

/**
 * 오늘 손님 수 (하루 방문자 수) + 유입 경로 통계
 * - Cloudflare D1(바인딩 이름 DB)에 날짜별 숫자만 저장합니다. IP·기기 정보 등 개인정보는 저장하지 않아요.
 * - 같은 브라우저는 하루에 한 번만 POST 하도록 화면 쪽에서 막습니다.
 * - 사이트 화면의 계수기는 오늘 총합만 씁니다. 유입 경로·추이는 /api/visit?days=30 으로 확인합니다.
 */

export const dynamic = "force-dynamic";

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
interface D1Like {
  prepare(query: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown>;
}

const NO_STORE = { "cache-control": "no-store" };
const SOURCES = ["naver", "google", "daum", "kakao", "sns", "direct", "other"] as const;
const PAGES = ["home", "food", "activity", "balance", "fortune", "festival", "stamp", "saved", "etc"] as const;

/** 검색엔진·미리보기 로봇과 자동화 브라우저는 손님으로 세지 않아요 */
const BOT_UA =
  /bot|crawl|spider|slurp|yeti|daumoa|bingpreview|facebookexternalhit|kakaotalk-scrap|headless|lighthouse|pagespeed|google-inspectiontool|mediapartners|adsbot|python|curl|wget/i;

let tableReady = false;
let lastReason = "";

async function getDb(): Promise<D1Like | null> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    const db = (env as { DB?: D1Like }).DB;
    if (!db) {
      lastReason = "no-binding";
      return null;
    }
    if (!tableReady) {
      await db.batch([
        db.prepare("CREATE TABLE IF NOT EXISTS daily_visits (day TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0)"),
        db.prepare(
          "CREATE TABLE IF NOT EXISTS daily_sources (day TEXT NOT NULL, source TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, source))",
        ),
        db.prepare(
          "CREATE TABLE IF NOT EXISTS daily_pages (day TEXT NOT NULL, page TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, page))",
        ),
      ]);
      tableReady = true;
    }
    return db;
  } catch (error) {
    console.error("[visit]", error);
    lastReason = error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 200) : "unknown";
    return null;
  }
}

const fail = (reason: string) => Response.json({ ok: false, reason }, { headers: NO_STORE });
const reasonOf = (error: unknown) => (error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 200) : "unknown");

async function countOf(db: D1Like, day: string): Promise<number> {
  const row = await db.prepare("SELECT count FROM daily_visits WHERE day = ?").bind(day).first<{ count: number }>();
  return row?.count ?? 0;
}

/**
 * GET /api/visit            → 오늘·어제 손님 수 (화면 계수기용)
 * GET /api/visit?days=30    → 최근 N일 추이 + 유입 경로 + 첫 방문 페이지 합계
 */
export async function GET(request: Request) {
  const db = await getDb();
  if (!db) return fail(lastReason);
  const today = kstDateKey();
  const days = Math.min(90, Math.max(0, Number(new URL(request.url).searchParams.get("days")) || 0));
  try {
    const [t, y] = await Promise.all([countOf(db, today), countOf(db, addDays(today, -1))]);
    if (!days) return Response.json({ ok: true, today: t, yesterday: y }, { headers: NO_STORE });

    const from = addDays(today, -(days - 1));
    const [visits, sources, pages] = await Promise.all([
      db.prepare("SELECT day, count FROM daily_visits WHERE day >= ? ORDER BY day").bind(from).all<{ day: string; count: number }>(),
      db
        .prepare("SELECT source, SUM(count) AS count FROM daily_sources WHERE day >= ? GROUP BY source ORDER BY count DESC")
        .bind(from)
        .all<{ source: string; count: number }>(),
      db
        .prepare("SELECT page, SUM(count) AS count FROM daily_pages WHERE day >= ? GROUP BY page ORDER BY count DESC")
        .bind(from)
        .all<{ page: string; count: number }>(),
    ]);
    return Response.json(
      {
        ok: true,
        today: t,
        yesterday: y,
        from,
        daily: visits.results,
        sources: sources.results,
        pages: pages.results,
        note: "유입 경로·첫 페이지는 2026-11-27 밤 이후 방문부터 집계",
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    console.error("[visit]", error);
    return fail(reasonOf(error));
  }
}

/** 오늘 첫 방문이면 한 명 더하고(유입 경로·첫 페이지도 기록) 오늘·어제 손님 수를 돌려줍니다 */
export async function POST(request: Request) {
  const ua = request.headers.get("user-agent") ?? "";
  if (!ua || BOT_UA.test(ua)) return Response.json({ ok: false, reason: "bot" }, { headers: NO_STORE });
  const db = await getDb();
  if (!db) return fail(lastReason);
  const today = kstDateKey();

  let source: string = "other";
  let page: string = "etc";
  try {
    const body = (await request.json()) as { source?: string; page?: string };
    if (SOURCES.includes(body.source as (typeof SOURCES)[number])) source = body.source!;
    if (PAGES.includes(body.page as (typeof PAGES)[number])) page = body.page!;
  } catch {
    // 예전 화면(본문 없음)에서 온 요청은 other/etc로 셉니다
  }

  try {
    const row = await db
      .prepare(
        "INSERT INTO daily_visits (day, count) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET count = count + 1 RETURNING count",
      )
      .bind(today)
      .first<{ count: number }>();
    await db.batch([
      db
        .prepare(
          "INSERT INTO daily_sources (day, source, count) VALUES (?, ?, 1) ON CONFLICT(day, source) DO UPDATE SET count = count + 1",
        )
        .bind(today, source),
      db
        .prepare("INSERT INTO daily_pages (day, page, count) VALUES (?, ?, 1) ON CONFLICT(day, page) DO UPDATE SET count = count + 1")
        .bind(today, page),
    ]);
    const yesterday = await countOf(db, addDays(today, -1));
    return Response.json({ ok: true, today: row?.count ?? 1, yesterday }, { headers: NO_STORE });
  } catch (error) {
    console.error("[visit]", error);
    return fail(reasonOf(error));
  }
}
