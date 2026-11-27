"use client";

import { useEffect, useState } from "react";
import { kstDateKey } from "@/lib/kst";
import { STORAGE_KEYS, readRaw, writeRaw } from "@/lib/storage";

/** 어디서 들어왔는지: 검색엔진·앱 이름만 분류하고 주소 자체는 보내지 않아요 */
function sourceOf(): string {
  const ua = navigator.userAgent;
  if (/KAKAOTALK/i.test(ua)) return "kakao";
  if (/Instagram|FBAN|FBAV|Line\//i.test(ua)) return "sns";
  let host = "";
  try {
    host = document.referrer ? new URL(document.referrer).hostname : "";
  } catch {
    host = "";
  }
  if (!host || host === location.hostname || host.endsWith("oneulzip.com")) return "direct";
  if (host.includes("naver")) return "naver";
  if (host.includes("google")) return "google";
  if (host.includes("daum") || host.includes("kakao")) return host.includes("kakao") ? "kakao" : "daum";
  if (/instagram|facebook|threads|t\.co|twitter|x\.com|youtube|tiktok/.test(host)) return "sns";
  return "other";
}

/** 처음 들어온 가게 */
function pageOf(): string {
  const seg = location.pathname.split("/")[1] ?? "";
  if (!seg) return "home";
  return ["food", "activity", "balance", "fortune", "festival", "stamp", "saved"].includes(seg) ? seg : "etc";
}

/** 이 숫자보다 적으면 계수기를 숨깁니다 (초반에 "오늘 손님 3명"처럼 썰렁해 보이지 않게) */
const SHOW_FROM = 50;

/**
 * 상단 로고 옆 "오늘 손님" 계수기
 * 같은 브라우저는 하루에 한 번만 세고(POST), 그 뒤로는 숫자만 받아옵니다(GET).
 */
export function VisitCounter() {
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    // 자동화 브라우저(로봇)는 세지 않아요
    if (navigator.webdriver) return;
    const today = kstDateKey();
    const counted = readRaw(STORAGE_KEYS.visitDay) === today;
    let alive = true;
    fetch(
      "/api/visit",
      counted
        ? { cache: "no-store" }
        : {
            method: "POST",
            cache: "no-store",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ source: sourceOf(), page: pageOf() }),
          },
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { ok?: boolean; today?: number } | null) => {
        if (!alive || !data?.ok) return;
        if (!counted) writeRaw(STORAGE_KEYS.visitDay, today);
        setCount(data.today ?? 0);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  if (count === null || count < SHOW_FROM) return null;
  const digits = String(count).padStart(3, "0").split("");

  return (
    <p className="flex items-center gap-1.5 font-label text-[12px] leading-none sm:text-[13px]" aria-label={`오늘 손님 ${count}명`}>
      <span aria-hidden>오늘 손님</span>
      <span className="flex gap-[2px] rounded-[4px] border-2 border-ink bg-ink p-[2px]" aria-hidden>
        {digits.map((d, i) => (
          <span
            key={i}
            className="grid h-[18px] w-[13px] place-items-center rounded-[2px] bg-[#3a2a1f] font-sign text-[13px] text-[#F2D35B] sm:h-5 sm:w-[14px] sm:text-[14px]"
          >
            {d}
          </span>
        ))}
      </span>
      <span aria-hidden>명</span>
    </p>
  );
}
