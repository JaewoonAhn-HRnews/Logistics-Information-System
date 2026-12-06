"""일일 요약을 텔레그램으로 보내기.

GitHub Secrets: TELEGRAM_BOT_TOKEN(봇 토큰), TELEGRAM_CHAT_ID(받을 대화 id, 여러 개면 쉼표로)
- 전날(KST) 하루치 요약을 하루 한 번 보냅니다(아침 06:40 수집 뒤). 이미 보낸 날은 data/telegram_state.json에 기록해 다시 보내지 않습니다.
- 테스트: python scripts/notify_telegram.py --day 2026-12-04 --force (채널 ID 없이 토큰만 있으면 봇이 관리자인 채널을 자동 인식)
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


def discover_chats(token, st):
    """TELEGRAM_CHAT_ID가 없으면 봇이 관리자로 들어간 채널·그룹을 getUpdates에서 찾아 기록."""
    try:
        with urllib.request.urlopen(f"https://api.telegram.org/bot{token}/getUpdates?allowed_updates=%5B%22channel_post%22%2C%22message%22%2C%22my_chat_member%22%5D", timeout=20) as r:
            res = json.loads(r.read())
    except Exception as e:  # noqa: BLE001
        print(f"  ! 텔레그램 채널 찾기 실패: {e}", file=sys.stderr)
        st["find_err"] = str(e)[:200].replace(token, "***")
        return []
    found = dict(st.get("chats", {}))
    try:
        with urllib.request.urlopen(f"https://api.telegram.org/bot{token}/getMe", timeout=20) as r:
            me = json.loads(r.read()).get("result", {})
        with urllib.request.urlopen(f"https://api.telegram.org/bot{token}/getWebhookInfo", timeout=20) as r:
            wh = json.loads(r.read()).get("result", {})
    except Exception:  # noqa: BLE001
        me, wh = {}, {}
    st["diag"] = {"bot": me.get("username"), "updates": len(res.get("result", [])),
                  "kinds": sorted({k for u in res.get("result", []) for k in u if k != "update_id"}),
                  "webhook": bool(wh.get("url"))}
    for u in res.get("result", []):
        for k in ("channel_post", "message", "my_chat_member"):
            c = (u.get(k) or {}).get("chat")
            if c and c.get("type") in ("channel", "group", "supergroup"):
                if k == "my_chat_member":
                    stt = ((u[k].get("new_chat_member") or {}).get("status"))
                    if stt in ("left", "kicked"):
                        st.setdefault("bad_chats", {})[str(c["id"])] = "removed"
                        found.pop(str(c["id"]), None)
                        continue
                    st.get("bad_chats", {}).pop(str(c["id"]), None)
                found[str(c["id"])] = c.get("title", "")
    for b in st.get("bad_chats", {}):
        found.pop(b, None)
    st["chats"] = found
    return list(found)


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
    def note(msg):
        print(msg)
        if not a.dry:
            st["last"] = {"at": now_kst().strftime("%Y-%m-%d %H:%M"), "msg": msg.lstrip("- "), "token": bool(token)}
            save_json(st_path, st)
    if not a.dry and not token:
        note("- 텔레그램: TELEGRAM_BOT_TOKEN 없음 — 건너뜀")
        return
    if not a.dry and not chats:
        chats = ",".join(discover_chats(token, st))
        save_json(st_path, st)
        if not chats:
            note("- 텔레그램: 보낼 채널을 아직 못 찾음(봇을 채널 관리자로 넣고 채널에 글을 하나 올려 주세요)")
            return
        print(f"- 텔레그램: 채널 자동 인식 {len(chats.split(','))}곳")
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
    env_chat = bool(os.environ.get("TELEGRAM_CHAT_ID", "").strip())
    tried, bad = set(), st.setdefault("bad_chats", {})
    targets = [x.strip() for x in chats.split(",") if x.strip()]
    for round_ in range(2):
        for c in targets:
            if c in tried:
                continue
            tried.add(c)
            try:
                ok += 1 if send(token, c, msg) else 0
                st.setdefault("ok_chats", {})[c] = now_kst().strftime("%Y-%m-%d %H:%M")
            except Exception as e:  # noqa: BLE001
                body = (getattr(e, "read", lambda: b"")().decode("utf-8", "ignore") or str(e))[:300]
                print(f"  ! 텔레그램 전송 실패({c[:6]}…): {body}", file=sys.stderr)
                st["send_err"] = {"chat": c, "src": "secret" if env_chat else "auto", "err": body}
                try:
                    mig = json.loads(body).get("parameters", {}).get("migrate_to_chat_id")
                except Exception:  # noqa: BLE001
                    mig = None
                if mig:
                    st.setdefault("chats", {})[str(mig)] = st.get("chats", {}).pop(c, "")
                    targets.append(str(mig))
                elif any(k in body for k in ("chat not found", "kicked", "not a member", "Forbidden")):
                    bad[c] = now_kst().strftime("%Y-%m-%d %H:%M")
                    st.get("chats", {}).pop(c, None)
        if ok or round_ == 1:
            break
        # 실패한 채널은 빼고, 봇이 지금 들어가 있는 채널을 다시 찾아 한 번 더 시도
        fresh = [x for x in discover_chats(token, st) if x not in tried and x not in bad]
        save_json(st_path, st)
        if not fresh:
            break
        print(f"- 텔레그램: 채널 다시 찾음 {len(fresh)}곳 → 재시도")
        targets = fresh
    if ok:
        st["sent"][day] = now_kst().strftime("%Y-%m-%d %H:%M")
        st["sent"] = dict(sorted(st["sent"].items())[-60:])
        save_json(st_path, st)
    note(f"- 텔레그램: {day} 요약 {ok}곳 전송" + ("" if ok else " (send_err 확인)"))


if __name__ == "__main__":
    main()
