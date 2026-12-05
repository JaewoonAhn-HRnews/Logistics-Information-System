"""일일 요약을 텔레그램으로 보내기.

GitHub Secrets: TELEGRAM_BOT_TOKEN(봇 토큰), TELEGRAM_CHAT_ID(받을 대화 id, 여러 개면 쉼표로)
- 전날(KST) 하루치 요약을 하루 한 번 보냅니다(아침 06:40 수집 뒤). 이미 보낸 날은 data/telegram_state.json에 기록해 다시 보내지 않습니다.
- 테스트: python scripts/notify_telegram.py --day 2026-12-04 --force
"""
import argparse
import html
import json
import os
import sys
import urllib.parse
import urllib.request
from datetime import timedelta

from common import DATA, load_json, now_kst, save_json

SITE = "https://jaewoonahn-hrnews.github.io/Logistics-Information-System/"
RN = {"us": "🇺🇸 미국", "eu": "🇪🇺 유럽", "kr": "🇰🇷 한국", "etc": "🌐 그외"}
WD = "월화수목금토일"


def build_message(day):
    P = load_json(DATA / "periods.json", {"day": {}})
    d = P["day"].get(day)
    if not d or not d.get("n"):
        return None
    sums = load_json(DATA / "article_sums.json", {})
    urls = {}
    for f in (DATA / "news").glob(f"{day[:7]}*.json"):
        for a in load_json(f, {"articles": []})["articles"]:
            urls[a["id"]] = a.get("url", "")
    ins = load_json(DATA / "ai_insights.json", {}).get(day, {})
    e = html.escape
    from datetime import date
    dt = date.fromisoformat(day)
    reg = d.get("regions", {})
    regs = " · ".join(f"{RN[k].split(' ')[1]} {reg[k]}" for k in ("us", "kr", "eu", "etc") if reg.get(k))
    prev = d.get("prev_n")
    L = [f"<b>📰 군수정보 인텔리전스 · 일일 요약</b>",
         f"<b>{dt.month}월 {dt.day}일({WD[dt.weekday()]})</b>  기사 {d['n']}건" + (f" (전일 {prev}건)" if prev is not None else ""),
         f"{e(regs)}", ""]
    dig = [x for x in d.get("digest", []) if x.get("k") != "contract"][:6] or d.get("digest", [])[:6]
    if dig:
        L.append("<b>📌 주요 소식</b>")
        by_r = {}
        for x in dig:
            by_r.setdefault(x.get("r", "etc"), []).append(x)
        for r in ("us", "kr", "eu", "etc"):
            for x in by_r.get(r, []):
                c = sums.get(x["id"], {})
                head = c.get("h") or x["t"]
                line = c.get("s") or x.get("s") or ""
                L.append(f"{RN[r].split(' ')[0]} <b>{e(head)}</b>")
                if line:
                    L.append(f"   {e(line[:120])}")
                L.append(f"   <a href=\"{e(urls.get(x['id']) or SITE + '#daily/' + day)}\">원문 · {e((x.get('src', '') or '')[:30])}</a>")
        L.append("")
    pts = ins.get("pts") or []
    if pts:
        L.append("<b>💡 착안점</b>")
        for p in pts:
            L.append(f"• <b>{e(p.get('t', ''))}</b> — {e(p.get('d', ''))}")
        L.append("")
    new_kw = [x[0] for x in (d.get("rising") or []) if isinstance(x, (list, tuple)) and len(x) > 2 and x[2]][:5]
    top_kw = [x[0] for x in (d.get("kw") or [])[:5] if isinstance(x, (list, tuple))]
    if top_kw:
        L.append("🔑 키워드: " + e(", ".join(top_kw)) + (f"  (새로 등장: {e(', '.join(new_kw))})" if new_kw else ""))
    L.append(f"🔗 <a href=\"{SITE}#daily/{day}\">이날 기사 전체 보기</a> · <a href=\"{SITE}#weekly\">주간 보고서</a>")
    msg = "\n".join(L)
    return msg[:3900]


def send(token, chat, text):
    data = urllib.parse.urlencode({"chat_id": chat, "text": text, "parse_mode": "HTML", "disable_web_page_preview": "true"}).encode()
    req = urllib.request.Request(f"https://api.telegram.org/bot{token}/sendMessage", data=data)
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read()).get("ok")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--day")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--dry", action="store_true")
    a = ap.parse_args()
    token, chats = os.environ.get("TELEGRAM_BOT_TOKEN"), os.environ.get("TELEGRAM_CHAT_ID", "")
    day = a.day or (now_kst().date() - timedelta(days=1)).isoformat()
    st_path = DATA / "telegram_state.json"
    st = load_json(st_path, {"sent": {}})
    if not a.dry and (not token or not chats):
        print("- 텔레그램: TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID 없음 — 건너뜀")
        return
    if day in st["sent"] and not a.force:
        print(f"- 텔레그램: {day} 이미 보냄")
        return
    msg = build_message(day)
    if not msg:
        print(f"- 텔레그램: {day} 기사 없음")
        return
    if a.dry:
        print(msg)
        return
    ok = 0
    for c in [x.strip() for x in chats.split(",") if x.strip()]:
        try:
            ok += 1 if send(token, c, msg) else 0
        except Exception as e:  # noqa: BLE001
            print(f"  ! 텔레그램 전송 실패({c[:4]}…): {e}", file=sys.stderr)
    if ok:
        st["sent"][day] = now_kst().strftime("%Y-%m-%d %H:%M")
        st["sent"] = dict(sorted(st["sent"].items())[-60:])
        save_json(st_path, st)
    print(f"- 텔레그램: {day} 요약 {ok}곳 전송")


if __name__ == "__main__":
    main()
