"""누적 데이터 → 일·주·월·연 집계, 자동 브리핑, 추이·연계망 생성.

출력
  data/index.json    전체 목록(월 파일 목록, 일자별 건수, 갱신 시각)
  data/periods.json  일·주·월·연 단위 정리(건수, 주제, 키워드, 대표 기사, 부상 키워드, 브리핑)
  data/trends.json   월·주 추이, 키워드 연계망(온톨로지), 매체·개체 통계

선택: 환경변수 ANTHROPIC_API_KEY가 있으면 최신 일·주·월·연 브리핑을 Claude로 작성(data/ai_briefs.json에 캐시).
"""
import hashlib
import itertools
import json
import os
import re
import sys
import urllib.error
import urllib.request
from collections import Counter, defaultdict
from datetime import date, timedelta

sys.path.insert(0, os.path.dirname(__file__))
import taxonomy as T  # noqa: E402
import archive  # noqa: E402
import reports  # noqa: E402
import kb as KB  # noqa: E402
from common import DATA, DB, NEWS, classify, full_classify, is_noise, load_json, relevance, same_story, source_tier, class_confidence, now_kst, save_json, to_date, week_key, week_range  # noqa: E402

CAT_NAME = {c["id"]: c["name"] for c in T.CATEGORIES}
AXIS_NAME = {a["id"]: a["name"] for a in T.PROJECT_AXES}
SRC_REGION = {s["id"]: s["region"] for s in load_json(DATA / "sources.json", {"sources": []})["sources"]}
ENT_TYPE = {e: t for e, t, _ in T.ENTITIES}


SRC_TYPES = {x["id"]: x.get("type", "") for x in load_json(DATA / "sources.json", {"sources": []})["sources"]}
SRC_TYPES.update({"samgov": "조달·계약", "d2b-api": "조달·계약", "nlarchive": "뉴스레터"})


def load_all():
    arts, files = [], []
    stores = {}
    for p in sorted(NEWS.glob("*.json")):
        stores[p] = load_json(p, {})
        files.append(p.name)
    # 1) 분류 소급 적용 + 제외어 기사 삭제
    changed = set()
    pool = []
    for p, d in stores.items():
        keep = []
        for a in d.get("articles", []):
            text = f"{a.get('title', '')} {a.get('summary', '')}"
            if is_noise(text):
                changed.add(p)
                continue
            c = full_classify(text, a.get("lang", "ko"), a.get("hint") or SRC_REGION.get(a.get("src")))
            if a.get("src") in ("samgov", "d2b-api"):
                c["kind"] = "contract"
            c["score"] = relevance(text)[0]
            tmp = dict(a, **c)
            c["conf"] = {"src": source_tier(a, SRC_TYPES), **class_confidence(tmp, text)}
            if any(a.get(k) != v for k, v in c.items()):
                a.update(c)
                changed.add(p)
            keep.append(a)
            pool.append((p, a))
        d["articles"] = keep
    # 2) 같은 사건 기사 묶기(먼저 나온 기사에 '함께 보도한 매체'로 합침)
    pool.sort(key=lambda x: x[1].get("ts", x[1]["date"]))
    heads, drop = [], set()
    for p, a in pool:
        h = next((h for h in reversed(heads[-80:]) if abs((to_date(h[1]["date"]) - to_date(a["date"])).days) <= 3
                  and h[1].get("region") == a.get("region") and same_story(h[1], a)), None)
        if h:
            hb = h[1]
            if a["source"] != hb["source"] and all(x["source"] != a["source"] for x in hb.get("also", [])):
                hb.setdefault("also", []).append({"source": a["source"], "url": a["url"], "title": a["title"]})
            for x in a.get("also", []):
                if all(y["source"] != x["source"] for y in hb.get("also", [])) and x["source"] != hb["source"]:
                    hb["also"].append(x)
            hb["score"] = max(hb.get("score", 0), a.get("score", 0))
            drop.add(id(a))
            changed.add(p)
            changed.add(h[0])
        else:
            heads.append((p, a))
    for p, d in stores.items():
        d["articles"] = [a for a in d["articles"] if id(a) not in drop]
        if p in changed:
            save_json(p, d)
        arts += [dict(a) for a in d["articles"]]
    added = load_json(DB / "added.json", {"articles": []}).get("articles", [])
    for a in added:
        a.setdefault("origin", "manual")
        c = full_classify(f"{a.get('title', '')} {a.get('summary', '')}", a.get("lang", "ko"), a.get("hint"))
        for k, v in c.items():
            if k == "region" and a.get("region"):
                continue  # 직접 입력한 지역 유지
            a[k] = v
        a.setdefault("also", [])
        a.setdefault("score", 5.0)
        a.setdefault("ts", a["date"] + "T09:00")
    arts += added
    ov = load_json(DB / "overrides.json", {"hidden": [], "pinned": [], "notes": {}, "edits": {}})
    hidden = set(ov.get("hidden", []))
    pinned = set(ov.get("pinned", []))
    edits = ov.get("edits", {})
    out = []
    for a in arts:
        if a["id"] in hidden:
            continue
        if a["id"] in edits:
            a = dict(a, **edits[a["id"]])
        a["pin"] = a["id"] in pinned
        out.append(a)
    out.sort(key=lambda a: a.get("ts", a["date"]), reverse=True)
    return out, files


def weight(a):
    return a.get("score", 0) + 1.5 * len(a.get("also", [])) + (5 if a.get("pin") else 0)


def first_line(a, n=150):
    sm = (a.get("ai_sum") or a.get("summary") or "").strip()
    if sm:
        m = re.split(r"(?<=[.!?。])\s+|(?<=다\.)\s*", sm)
        line = (m[0] if m and m[0] else sm).strip()
        return line[:n] + ("…" if len(line) > n else "")
    return ""


def digest(items, k):
    """대표 기사를 분야가 겹치지 않게 고른 요약 목록."""
    news = [x for x in items if x.get("origin") != "api"] or items
    ranked = sorted(news, key=weight, reverse=True)
    out, used = [], set()
    for d in ("lis", "wpn", "fcst"):
        a = next((x for x in ranked if d in x.get("domains", []) and x["id"] not in used), None)
        if a and len(out) < k:
            out.append(a)
            used.add(a["id"])
    for a in ranked:
        if len(out) >= k:
            break
        if a["id"] not in used:
            out.append(a)
            used.add(a["id"])
    out.sort(key=weight, reverse=True)
    return [{"id": a["id"], "t": a["title"], "s": first_line(a), "r": a.get("region", "etc"),
             "d": (a.get("domains") or [""])[0], "k": a.get("kind", "news"), "src": a.get("source", ""),
             "also": len(a.get("also", []))} for a in out]


def summarize(items):
    cats = Counter(c for a in items for c in a.get("cats", []))
    kw = Counter(k for a in items for k in a.get("kw", []))
    ents = Counter(e for a in items for e in a.get("ents", []))
    axes = Counter(x for a in items for x in a.get("axes", []))
    srcs = Counter(a.get("source", "") for a in items)
    regions = Counter(a.get("region", "etc") for a in items)
    doms = Counter(d for a in items for d in a.get("domains", []))
    kinds = Counter(a.get("kind", "news") for a in items)
    rd = Counter(f"{a.get('region', 'etc')}:{d}" for a in items for d in a.get("domains", []))
    top = sorted(items, key=weight, reverse=True)[:8]
    return {
        "n": len(items),
        "ko": sum(1 for a in items if a.get("lang") == "ko"),
        "en": sum(1 for a in items if a.get("lang") != "ko"),
        "cats": dict(cats.most_common()),
        "kw": kw.most_common(15),
        "ents": ents.most_common(12),
        "axes": dict(axes),
        "sources": srcs.most_common(8),
        "top": [a["id"] for a in top],
        "digest": digest(items, 6),
        "regions": dict(regions), "domains": dict(doms), "kinds": dict(kinds), "rd": dict(rd),
    }


def rising(cur, prev):
    pk = dict(prev.get("kw", [])) if prev else {}
    out = []
    for k, n in cur.get("kw", []):
        d = n - pk.get(k, 0)
        if d > 0:
            out.append([k, d, pk.get(k, 0) == 0])
    out.sort(key=lambda x: (-x[1], x[0]))
    return out[:6]


def brief_text(unit_label, s, prev, by_id):
    """규칙 기반 자동 브리핑(한국어)."""
    if s["n"] == 0:
        return f"{unit_label} 수집된 관련 기사가 없습니다."
    parts = []
    head = f"{unit_label} 관련 기사 {s['n']}건(국내 {s['ko']}·해외 {s['en']})"
    if prev and prev.get("n"):
        diff = s["n"] - prev["n"]
        pct = round(diff / prev["n"] * 100)
        head += f", 직전 대비 {'+' if diff >= 0 else ''}{diff}건({'+' if pct >= 0 else ''}{pct}%)"
    parts.append(head + ".")
    rg = s.get("regions", {})
    if rg:
        parts.append("지역별 " + " · ".join(f"{T.REGION_NAME[r]} {rg[r]}" for r in ("us", "eu", "kr", "etc") if rg.get(r)) + "건.")
    if s.get("kinds", {}).get("contract"):
        parts.append(f"신규 사업·계약 관련 {s['kinds']['contract']}건.")
    cats = list(s["cats"].items())[:3]
    if cats:
        parts.append("주요 주제는 " + ", ".join(f"{CAT_NAME.get(c, c)}({n})" for c, n in cats) + ".")
    kws = [k for k, _ in s["kw"][:5]]
    if kws:
        parts.append("핵심어: " + "·".join(kws) + ".")
    r = s.get("rising") or []
    new = [k for k, _, isnew in r if isnew][:3]
    if new:
        parts.append("새로 등장한 키워드: " + "·".join(new) + ".")
    ax = s.get("axes", {})
    if ax:
        parts.append("과제 연계: " + ", ".join(f"{AXIS_NAME[x]} {n}건" for x, n in sorted(ax.items(), key=lambda t: -t[1])) + ".")
    if s["top"]:
        a = by_id[s["top"][0]]
        parts.append(f"대표 기사: 「{a['title']}」({a.get('source', '')}).")
    return " ".join(parts)


# ---------- 선택: Claude 브리핑 ----------
def ai_brief(kind, label, items):
    key = os.environ.get("ANTHROPIC_API_KEY")
    if not key or not items:
        return None
    model = os.environ.get("ANTHROPIC_MODEL") or "claude-sonnet-5-5"
    lines = [f"- [{a['date']}] {a['title']} ({a.get('source', '')}) {a.get('summary', '')[:200]}" for a in items[:40]]
    prompt = (
        f"다음은 '{label}' 동안 수집한 국방 군수정보체계·군수 AI·정비·물류 관련 기사 목록입니다.\n"
        "국방군수통합정보체계 관점에서 핵심 동향을 한국어 개조식 4~6줄로 정리하고, "
        "마지막 줄에 '시사점:'으로 무기체계 신뢰도(RAM)·수리부속 수요예측·정비인력 예측 과제에 주는 의미를 1~2문장 쓰세요. "
        "기사에 없는 사실은 쓰지 마세요.\n\n" + "\n".join(lines))
    body = json.dumps({"model": model, "max_tokens": 700,
                       "messages": [{"role": "user", "content": prompt}]}).encode()
    req = urllib.request.Request("https://api.anthropic.com/v1/messages", data=body, headers={
        "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            res = json.loads(r.read())
        return "".join(b.get("text", "") for b in res.get("content", [])).strip()
    except Exception as e:  # noqa: BLE001
        print(f"  ! AI 브리핑 실패({kind} {label}): {e}", file=sys.stderr)
        return None


ICONS = ["org", "network", "target", "learn", "policy", "shield", "gear", "chart", "truck", "plane", "ship", "data", "money", "robot", "tank", "parts"]


AI_STAT = {"ok": 0, "fail": 0, "last_err": ""}


def ai_check():
    """API 키 상태를 짧은 호출로 확인해 data/ai_status.json에 남김(키 값은 저장하지 않음)."""
    key = os.environ.get("ANTHROPIC_API_KEY") or ""
    st = {"checked": now_kst().strftime("%Y-%m-%d %H:%M"), "has_key": bool(key),
          "key_kind": (key[:10] + "…") if key.startswith("sk-ant-") else ("없음" if not key else "형식 다름"),
          "model": os.environ.get("ANTHROPIC_MODEL") or "claude-sonnet-5-5"}
    if key:
        try:
            _claude('{"ok": true} 를 그대로 출력하세요.', 20, timeout=40)
            st["ok"] = True
        except urllib.error.HTTPError as e:
            st.update(ok=False, err=f"HTTP {e.code}: {e.read().decode('utf-8', 'ignore')[:200]}")
        except Exception as e:  # noqa: BLE001
            st.update(ok=False, err=f"{type(e).__name__}: {e}"[:200])
    print(f"- Claude API 상태: {st}")
    return st


def _claude(prompt, max_tokens=3000, timeout=150):
    try:
        r = _claude_raw(prompt, max_tokens, timeout)
        AI_STAT["ok"] += 1
        return r
    except Exception as e:
        AI_STAT["fail"] += 1
        AI_STAT["last_err"] = (f"HTTP {e.code}" if isinstance(e, urllib.error.HTTPError) else type(e).__name__) + f": {e}"[:150]
        raise


def _claude_raw(prompt, max_tokens=3000, timeout=150):
    key = os.environ.get("ANTHROPIC_API_KEY")
    model = os.environ.get("ANTHROPIC_MODEL") or "claude-sonnet-5-5"
    body = json.dumps({"model": model, "max_tokens": max_tokens, "messages": [{"role": "user", "content": prompt}]}).encode()
    req = urllib.request.Request("https://api.anthropic.com/v1/messages", data=body, headers={
        "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        res = json.loads(r.read())
    txt = "".join(b.get("text", "") for b in res.get("content", []))
    m = re.search(r"\{.*\}", txt, re.S)
    if not m:
        return {}
    try:
        return json.loads(m.group(0))
    except json.JSONDecodeError:
        # 따옴표 이스케이프 누락 등: 한 번 더 '유효한 JSON으로만 고쳐 달라'고 요청
        fix = json.dumps({"model": model, "max_tokens": max_tokens, "messages": [{"role": "user", "content":
              "다음 텍스트를 내용은 바꾸지 말고 유효한 JSON 하나로만 고쳐 출력하세요(문자열 안의 큰따옴표는 이스케이프).\n\n" + m.group(0)}]}).encode()
        req2 = urllib.request.Request("https://api.anthropic.com/v1/messages", data=fix, headers={
            "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"})
        with urllib.request.urlopen(req2, timeout=timeout) as r:
            res2 = json.loads(r.read())
        t2 = "".join(b.get("text", "") for b in res2.get("content", []))
        m2 = re.search(r"\{.*\}", t2, re.S)
        return json.loads(m2.group(0)) if m2 else {}


_META = re.compile(r"(발췌|본문은 없|본문이 없|제목만으로|제목 범위|제목에서 (알 수|확인되는)|제목에 나타난|제목 외|세부 내용은 (확인|알 수))")


def clean_meta(s):
    """요약 속 '발췌가 없어 제목 범위로만 정리했다' 같은 작업 설명 문장을 뺀다(근거 표시는 b 필드가 맡음)."""
    parts = re.split(r"(?<=[.다요])\s+", (s or "").strip())
    keep = [t for t in parts if not _META.search(t)]
    return " ".join(keep).strip() or (parts[0] if parts else "")


def ai_article_summaries(arts, limit=160):
    """기사별 요약 + 미니 인포그래픽 카드(분야 라벨·한 줄 제목·핵심 3줄·아이콘). data/article_sums.json에 캐시."""
    path = DATA / "article_sums.json"
    cache = load_json(path, {})
    if os.environ.get("ANTHROPIC_API_KEY"):
        todo = [a for a in arts if a.get("src") not in ("samgov", "d2b-api") and not cache.get(a["id"], {}).get("p")][:limit]
        for i in range(0, len(todo), 15):
            chunk = todo[i:i + 15]
            items = [{"id": a["id"], "title": a["title"], "source": a.get("source", ""), "date": a["date"], "text": (a.get("summary") or "")[:450]}
                     for a in chunk]
            prompt = ("다음은 국방 군수·정비·군수정보체계 관련 기사 목록(JSON)입니다. 기사마다 뉴스 카드용 정보를 한국어로 만드세요.\n"
                      "필드: s=1~2문장 요약(최대 120자), c=분야 라벨 2~6자(예: 조직·투자, 획득·계약, 예측정비, 수리부속, 정비인력, 정보체계, 공급망, 정책·예산), "
                      "h=핵심 한 줄 제목(최대 20자, 명사형으로 끝맺기), p=핵심 포인트 3개 배열(각 최대 26자, 명사형), "
                      f"i=아이콘 하나({', '.join(ICONS)} 중), b=근거('본문' 또는 '제목').\n"
                      "규칙: 주어진 제목·본문 발췌에 있는 사실만 쓰고 추측하지 마세요. 발췌가 없으면 제목에서 알 수 있는 범위로만 쓰고 포인트를 2개로 줄여도 됩니다. 이때 '발췌가 없어 제목 범위로 정리했다' 같은 작업 설명 문장은 쓰지 말고 b에만 '제목'으로 표시하세요. 고유명사·숫자는 유지하세요.\n"
                      '출력: JSON 객체 하나만. {"<id>": {"s": "", "c": "", "h": "", "p": ["", "", ""], "i": "", "b": ""}}\n\n'
                      + json.dumps(items, ensure_ascii=False))
            try:
                got = _claude(prompt, 4000)
                now = now_kst().strftime("%Y-%m-%d %H:%M")
                for a in chunk:
                    v = got.get(a["id"])
                    if isinstance(v, dict) and v.get("s"):
                        cache[a["id"]] = {"s": v["s"].strip(), "b": v.get("b", ""), "c": (v.get("c") or "")[:10], "h": (v.get("h") or "")[:30],
                                          "p": [str(x)[:40] for x in (v.get("p") or [])][:3], "i": v.get("i") if v.get("i") in ICONS else "gear", "at": now}
            except Exception as e:  # noqa: BLE001
                print(f"  ! 기사 카드 생성 실패: {e}", file=sys.stderr)
                break
        save_json(path, cache)
    fixed = 0
    for v in cache.values():
        if isinstance(v, dict) and v.get("s") and _META.search(v["s"]):
            c = clean_meta(v["s"])
            if c != v["s"]:
                v["s"], fixed = c, fixed + 1
                v["b"] = v.get("b") or "제목"
    if fixed:
        save_json(path, cache)
        print(f"  요약 속 작업 설명 문장 {fixed}건 정리")
    n = 0
    for a in arts:
        v = cache.get(a["id"])
        if v:
            a["ai_sum"] = v["s"]
            a["ai_basis"] = v.get("b", "")
            n += 1
    print(f"기사 요약 {n}건 적용")
    return cache


def ai_weekly_briefings(groups, periods, recent=3):
    """주간 브리핑(첨부 양식): 이번 주 핵심 한 줄 + 주제 카드 6개 + 정책 제언 3개. data/weekly_briefs.json 캐시."""
    import hashlib as _h
    path = DATA / "weekly_briefs.json"
    cache = load_json(path, {})
    if os.environ.get("ANTHROPIC_API_KEY"):
        sums = load_json(DATA / "article_sums.json", {})
        for k in sorted(periods["week"])[-recent:]:
            items = [a for a in groups["week"][k] if a.get("origin") != "api"]
            items = sorted(items, key=weight, reverse=True)[:40]
            if len(items) < 3:
                continue
            h = _h.sha1("|".join(sorted(a["id"] for a in items)).encode()).hexdigest()[:10]
            if cache.get(k, {}).get("h") == h or cache.get(k, {}).get("manual"):
                continue
            lines = [{"n": i + 1, "id": a["id"], "date": a["date"], "region": T.REGION_NAME.get(a.get("region"), ""), "title": a["title"],
                      "summary": (sums.get(a["id"], {}).get("s") or a.get("summary") or "")[:200]} for i, a in enumerate(items)]
            prompt = (f"다음은 '{periods['week'][k]['label']}' 국방 군수·정비·군수정보체계·AI 관련 기사 {len(lines)}건(JSON)입니다.\n"
                      "이를 한 장짜리 '주간 브리핑 인포그래픽'으로 정리하세요. 출력은 JSON 객체 하나만.\n"
                      '{"core": "이번 주 핵심 한 문장(최대 34자)", "themes": [{"no": 1, "cat": "분야 라벨(예: 조직·투자)", "head": "주제 제목(최대 18자)", '
                      '"points": ["포인트(최대 28자)", "", ""], "icon": "아이콘", "refs": [기사 번호들]}], "recs": [{"t": "제언 제목(최대 12자)", "d": "설명(최대 30자)"}]}\n'
                      f"규칙: themes는 정확히 6개(기사가 적으면 4개 이상), 비슷한 기사는 하나의 주제로 묶고 refs에 기사 번호(n)를 넣으세요. icon은 {', '.join(ICONS)} 중 하나. "
                      "recs는 3개로, 우리 군(국방군수통합정보체계, 무기체계 신뢰도·수리부속·정비인력 예측) 관점의 의사결정 과제를 쓰세요. "
                      "기사에 없는 사실은 쓰지 말고, 포인트는 명사형으로 짧게.\n\n" + json.dumps(lines, ensure_ascii=False))
            got = {}
            for _try in range(2):
                try:
                    got = _claude(prompt, 6000)
                    if got.get("themes"):
                        break
                except Exception as e:  # noqa: BLE001
                    print(f"  ! 주간 브리핑 재시도({k}): {e}", file=sys.stderr)
            try:
                if got.get("themes"):
                    idmap = {l["n"]: l["id"] for l in lines}
                    for t in got["themes"]:
                        t["ids"] = [idmap[r] for r in t.get("refs", []) if isinstance(r, int) and r in idmap]
                        if t.get("icon") not in ICONS:
                            t["icon"] = "gear"
                    got.update(h=h, at=now_kst().strftime("%Y-%m-%d %H:%M"), n=len(lines))
                    cache[k] = got
            except Exception as e:  # noqa: BLE001
                print(f"  ! 주간 브리핑 실패({k}): {e}", file=sys.stderr)
        save_json(path, cache)
    return cache


def _kb_cands(ids, links, kbd, k=10):
    """기사 묶음의 지식베이스 후보(어휘 유사도 합 상위 k)를 설명 문자열과 함께."""
    sc = Counter()
    for i in ids:
        v = links.get(i)
        for x in (v.get("l") if isinstance(v, dict) else v) or []:
            sc[x["id"]] += x.get("s", 0.2)
    out = []
    for eid, _ in sc.most_common(k):
        d = KB.describe(kbd, eid)
        if d:
            out.append({"id": eid, "desc": d})
    return out


def ai_kb_links(arts, links, kbd, limit=90):
    """어휘 유사도 후보 중 실제로 연계되는 항목만 Claude가 고르고 연계 포인트(why)를 씀. data/kb_links.json에 함께 저장."""
    import hashlib as _h
    path = DATA / "kb_links.json"
    old = load_json(DATA / "kb_ai.json", {})
    if os.environ.get("ANTHROPIC_API_KEY"):
        todo = []
        for a in arts:
            c = links.get(a["id"])
            if not c:
                continue
            h = _h.sha1(",".join(x["id"] for x in c).encode()).hexdigest()[:8]
            if old.get(a["id"], {}).get("h") != h:
                todo.append((a, c, h))
        sums = load_json(DATA / "article_sums.json", {})
        for i in range(0, min(len(todo), limit), 12):
            chunk = todo[i:i + 12]
            items = [{"id": a["id"], "title": a["title"][:100], "summary": (sums.get(a["id"], {}).get("s") or a.get("summary", ""))[:220],
                      "cands": [{"id": x["id"], "desc": KB.describe(kbd, x["id"])} for x in c]} for a, c, _ in chunk]
            prompt = ("다음 국방 기사마다, 우리 군 공개 기획문서(국방기술기획서 세부기술·국방기술 과제, 전력지원체계 소요기획서 주요기술·과제) 중 "
                      "어휘가 비슷한 후보(cands)가 있습니다. 기사 내용과 실제로 기술적·과제적으로 연계되는 후보만 고르고(없으면 빈 배열), "
                      "각각 '연계 포인트'를 최대 45자로 쓰세요(무엇이 어떻게 연결되는지, 기사에 없는 사실은 쓰지 않음).\n"
                      '출력: JSON 하나만. {"<기사id>": [{"id": "후보id", "why": "연계 포인트"}]}\n\n' + json.dumps(items, ensure_ascii=False))
            try:
                got = _claude(prompt, 3500, timeout=200)
                for a, c, h in chunk:
                    sel = [x for x in got.get(a["id"], []) if isinstance(x, dict) and any(x.get("id") == y["id"] for y in c)]
                    old[a["id"]] = {"h": h, "l": [{"id": x["id"], "why": str(x.get("why", ""))[:80]} for x in sel[:3]]}
            except Exception as e:  # noqa: BLE001
                print(f"  ! 지식베이스 연계 선별 실패: {e}", file=sys.stderr)
        save_json(DATA / "kb_ai.json", old, compact=True)
    # 화면용: AI 선별이 있으면 그것, 없으면 어휘 유사도 상위(점수 0.2 이상) 2건
    out = {}
    for aid, c in links.items():
        if aid in old:
            if old[aid]["l"]:
                out[aid] = {"ai": 1, "l": old[aid]["l"]}
        else:
            top = [{"id": x["id"], "s": x["s"]} for x in c if x["s"] >= 0.2][:2]
            if top:
                out[aid] = {"ai": 0, "l": top}
    save_json(path, out, compact=True)
    return out


def ai_daily_insights(groups, periods, links, kbd, recent=7):
    """일자별 '착안점': 그날 기사 + 관련 기획문서(기술·과제)를 보고 우리 군이 주목할 점 2~3개."""
    import hashlib as _h
    path = DATA / "ai_insights.json"
    cache = load_json(path, {})
    if not os.environ.get("ANTHROPIC_API_KEY"):
        return cache
    for k in sorted(periods["day"])[-recent:]:
        items = [a for a in sorted(groups["day"][k], key=weight, reverse=True) if a.get("origin") != "api"][:25]
        if not items:
            continue
        h = _h.sha1("|".join(sorted(a["id"] for a in items)).encode()).hexdigest()[:10]
        if cache.get(k, {}).get("h") == h:
            continue
        cands = _kb_cands([a["id"] for a in items], links, kbd, 10)
        arts_l = [f"- {a['title'][:90]} ({a.get('source', '')[:20]}) {a.get('summary', '')[:140]}" for a in items]
        prompt = (f"다음은 {k} 하루 동안 수집한 국방 군수·정비·군수 AI 기사와, 관련될 수 있는 우리 군 공개 기획문서 항목입니다.\n"
                  "국방군수통합정보체계 담당자 입장에서 오늘 기사에서 얻을 '착안점'을 2~3개 쓰세요. 각 착안점: t=제목(최대 18자), "
                  "d=무엇을 왜 눈여겨볼지(최대 70자, 기술 연계성·과제 연계성이 있으면 그 항목을 근거로), kb=근거가 된 기획문서 항목 id 배열(없으면 빈 배열).\n"
                  "규칙: 기사·문서에 없는 사실은 쓰지 않음. 출력: JSON 하나만. "
                  '{"pts": [{"t": "", "d": "", "kb": []}]}\n\n[기사]\n' + "\n".join(arts_l)
                  + "\n\n[기획문서 후보]\n" + "\n".join(f"{c['id']}: {c['desc']}" for c in cands))
        try:
            got = _claude(prompt, 1500, timeout=150)
            ok = {c["id"] for c in cands}
            pts = [{"t": str(x.get("t", ""))[:30], "d": str(x.get("d", ""))[:140], "kb": [i for i in x.get("kb", []) if i in ok][:3]}
                   for x in got.get("pts", []) if isinstance(x, dict) and x.get("t")]
            if pts:
                cache[k] = {"h": h, "pts": pts[:3], "at": now_kst().strftime("%Y-%m-%d %H:%M")}
        except Exception as e:  # noqa: BLE001
            print(f"  ! 착안점 실패({k}): {e}", file=sys.stderr)
    save_json(path, cache)
    return cache


def weekly_flow(wb, groups, links, kbd, recent=3):
    """주간 일반 흐름 분석: 개관 + 흐름 3개 + 기술·과제 연계(기획문서 근거). wk['flow']에 캐시."""
    import hashlib as _h
    if not os.environ.get("ANTHROPIC_API_KEY"):
        return
    for k in sorted(wb)[-recent:]:
        wk = wb[k]
        items = [a for a in sorted(groups["week"].get(k, []), key=weight, reverse=True) if a.get("origin") != "api"][:45]
        if not items:
            continue
        h = _h.sha1(("flow2|" + "|".join(sorted(a["id"] for a in items))).encode()).hexdigest()[:10]
        if wk.get("flow", {}).get("h") == h:
            continue
        cands = _kb_cands([a["id"] for a in items], links, kbd, 14)
        prev = wb.get(sorted(wb)[sorted(wb).index(k) - 1], {}) if sorted(wb).index(k) > 0 else {}
        RN = {"us": "미국", "eu": "유럽", "kr": "한국", "etc": "그외"}
        lines = [f"- [{a['date'][5:]}][{RN.get(a.get('region'), '그외')}] {a['title'][:90]} ({a.get('source', '')[:20]})" for a in items]
        prompt = (f"다음은 {k} 한 주 동안 수집한 국방 군수·정비·군수 AI 기사, 지난주 핵심 요약, 관련될 수 있는 우리 군 공개 기획문서 항목입니다.\n"
                  "이번 주의 '일반적인 흐름'을 분석하세요. 출력은 JSON 하나만:\n"
                  '{"ov": "주간 흐름 개관 2~3문장(최대 220자, 지난주와 달라진 점 포함)", '
                  '"flows": [{"t": "흐름 제목(최대 16자)", "d": "설명(최대 90자)", "dir": "확대|지속|전환|신규 중 하나"}], '
                  '"tech": [{"id": "기획문서 항목 id", "why": "이번 주 기사와의 기술 연계성(최대 60자)"}], '
                  '"tasks": [{"id": "기획문서 항목 id", "why": "과제 연계성·우리 군 시사점(최대 60자)"}], '
                  '"regions": {"us": "미국의 이번 주 주요내용 2문장(최대 130자)", "eu": "유럽", "kr": "한국", "etc": "그외 국가"}}\n'
                  "규칙: flows 3개. regions는 기사 앞의 [지역] 표시 기준으로, 해당 지역 기사가 없으면 빈 문자열. tech는 T-·F- 항목에서, tasks는 K-·S- 항목에서 각 최대 3개, 실제 연계가 있을 때만. 기사·문서에 없는 사실은 쓰지 않음.\n\n"
                  f"[지난주 요약] {prev.get('core', '')}\n\n[이번 주 기사]\n" + "\n".join(lines)
                  + "\n\n[기획문서 후보]\n" + "\n".join(f"{c['id']}: {c['desc']}" for c in cands))
        try:
            got = _claude(prompt, 2500, timeout=200)
            ok = {c["id"] for c in cands}
            if got.get("ov"):
                wk["flow"] = {"h": h, "ov": got["ov"], "flows": got.get("flows", [])[:3],
                              "tech": [x for x in got.get("tech", []) if isinstance(x, dict) and x.get("id") in ok][:3],
                              "tasks": [x for x in got.get("tasks", []) if isinstance(x, dict) and x.get("id") in ok][:3],
                              "regions": {k: str(v)[:200] for k, v in (got.get("regions") or {}).items() if k in ("us", "eu", "kr", "etc") and v},
                              "at": now_kst().strftime("%Y-%m-%d %H:%M")}
        except Exception as e:  # noqa: BLE001
            print(f"  ! 주간 흐름 실패({k}): {e}", file=sys.stderr)
    save_json(DATA / "weekly_briefs.json", wb)


def _bg(t):
    t = re.sub(r"[^가-힣A-Za-z0-9]", "", t or "")
    return {t[i:i + 2] for i in range(len(t) - 1)}


GENERIC = {"공군", "육군", "해군", "해병대", "국방부", "미 국방부", "미 육군", "미 공군", "미 해군", "AI", "가동률·준비태세", "MRO", "정비"}


def week_compare(wb, periods, arts):
    """주간 보고서 '전주 대비 비교': 기사 수·지역·분야·유형 증감, 새로 뜬/사라진 키워드, 주제 연속성(N주 연속/신규)."""
    W = periods["week"]
    keys = sorted(k for k in wb if k in W)
    by = {a["id"]: a for a in arts}

    def tsig(t):
        c = Counter()
        for i in t.get("ids", []):
            a = by.get(i)
            if a:
                c.update((set(a.get("kw", [])) | set(a.get("ents", []))) - GENERIC)
        return {x for x, n in c.items() if n >= 2 or len(t.get("ids", [])) <= 3}
    for idx, k in enumerate(keys):
        cur = W[k]
        pk = next((x for x in sorted(W) if x < k and x == sorted(W)[sorted(W).index(k) - 1]), None) if sorted(W).index(k) > 0 else None
        prev = W.get(pk) if pk else None
        if not prev:
            wb[k].pop("cmp", None)
            continue
        def dd(a, b):
            ks = sorted(set(a) | set(b), key=lambda x: -(a.get(x, 0)))
            return [{"k": x, "now": a.get(x, 0), "prev": b.get(x, 0), "d": a.get(x, 0) - b.get(x, 0)} for x in ks]
        kw_now = dict(cur.get("kw", [])[:20]); kw_prev = dict(prev.get("kw", [])[:40])
        new_kw = [x for x in list(kw_now)[:15] if x not in kw_prev][:6]
        up_kw = sorted([(x, kw_now[x] - kw_prev[x]) for x in kw_now if x in kw_prev and kw_now[x] - kw_prev[x] >= 2], key=lambda y: -y[1])[:5]
        down_kw = sorted([(x, kw_prev[x] - kw_now.get(x, 0)) for x in list(kw_prev)[:12] if kw_prev[x] - kw_now.get(x, 0) >= 3], key=lambda y: -y[1])[:5]
        # 주제 연속성: 이전 주 보고서 주제와 글자 조각 겹침
        themes = []
        for t in wb[k].get("themes", []):
            sig = tsig(t)
            streak, back, match = 1, keys[:idx][::-1], None
            for j, pk2 in enumerate(back[:6]):
                best = 0
                for t2 in wb[pk2].get("themes", []):
                    g2 = next((x for x in (wb[pk2].get("v2") or {}).get("groups", []) if x.get("g") == wb[pk2]["themes"].index(t2) + 1), {})
                    s2 = tsig(t2)
                    jac = len(sig & s2) / max(1, len(sig | s2))
                    if jac > best:
                        best, m = jac, (g2.get("title") or t2.get("cat") or t2.get("head"))
                if best >= 0.3 and len(sig) >= 2:
                    streak += 1
                    if j == 0:
                        match = m
                else:
                    break
            themes.append({"streak": streak, "prev": match})
        n, pn = cur.get("n", 0), prev.get("n", 0)
        reg = {}
        for r in ("us", "eu", "kr", "etc"):
            ra = sorted([a for a in arts if a.get("region") == r and week_key(to_date(a["date"])) == k and a.get("origin") != "api"], key=weight, reverse=True)
            reg[r] = {"n": cur.get("regions", {}).get(r, 0), "d": cur.get("regions", {}).get(r, 0) - prev.get("regions", {}).get(r, 0), "top": [a["id"] for a in ra[:4]]}
        wb[k]["reg"] = reg
        wb[k]["cmp"] = {"prev": pk, "prev_label": prev.get("label", pk), "n": n, "pn": pn, "d": n - pn, "pct": round((n - pn) / pn * 100) if pn else None,
                        "regions": dd(cur.get("regions", {}), prev.get("regions", {})), "domains": dd(cur.get("domains", {}), prev.get("domains", {})),
                        "kinds": dd(cur.get("kinds", {}), prev.get("kinds", {})), "new_kw": new_kw, "up_kw": up_kw, "down_kw": down_kw, "themes": themes}
    save_json(DATA / "weekly_briefs.json", wb)


def weekly_layout_v2(cache, arts, recent=4):
    """주간 보고서(뉴스레터 3분 브리핑 양식)용 문구: 상단 태그라인, 그룹 제목·부제, 기사별 헤드라인·한 줄 설명, 핵심 시사점 4개.
    기존 주제 묶음(themes)은 그대로 두고 표현만 다듬어 wk['v2']에 캐시. API 키가 없으면 화면에서 기존 필드로 대신 구성."""
    import hashlib as _h
    if not os.environ.get("ANTHROPIC_API_KEY"):
        return
    sums = load_json(DATA / "article_sums.json", {})
    by = {a["id"]: a for a in arts}
    for k in sorted(cache)[-recent:]:
        wk = cache[k]
        th = wk.get("themes", [])
        if not th:
            continue
        h = _h.sha1(("v2|" + "|".join(",".join(t.get("ids", [])) + t.get("head", "") for t in th)).encode()).hexdigest()[:10]
        if wk.get("v2", {}).get("h") == h:
            continue
        lines, ref = [], {}
        for i, t in enumerate(th):
            arts_g = []
            for x in t.get("ids", []):
                if x in by:
                    ref[len(ref) + 1] = x
                    arts_g.append({"n": len(ref), "title": by[x]["title"][:90], "summary": (sums.get(x, {}).get("s") or by[x].get("summary", ""))[:120]})
            lines.append({"g": i + 1, "cat": t.get("cat", ""), "head": t.get("head", ""), "articles": arts_g})
        prompt = ("다음은 이번 주 국방 군수·AI 주간 브리핑의 주제 그룹과 소속 기사입니다. 고위관리자용 1페이지 '3분 브리핑'으로 다듬으세요. 출력은 JSON 하나만, 설명 없이.\n"
                  '{"tag": "이번 주를 관통하는 두 흐름(최대 22자, 예: 자율전력 가속 × 신뢰·보안 동시 확보)", '
                  '"groups": [{"g": 1, "title": "그룹 제목(최대 12자, 예: 국방 정책·의회 감독)", "sub": "그룹 부제(최대 22자)", '
                  '"items": [{"n": 기사번호, "h": "헤드라인(최대 18자)", "d": "한 줄 설명(최대 28자, 명사형)"}]}], '
                  '"imps": [{"t": "시사점 제목(최대 12자)", "d": "설명(최대 30자)"}]}\n'
                  "규칙: groups는 입력 그룹 순서·개수 그대로, items는 그룹의 모든 기사를 중요도 순으로(n은 입력 번호). imps는 정확히 4개, 우리 군(국방군수통합정보체계, "
                  "무기체계 신뢰도·수리부속·정비인력 예측) 관점. 기사에 없는 사실은 쓰지 마세요.\n\n" + json.dumps(lines, ensure_ascii=False))
        err = ""
        for _try in range(2):
            try:
                got = _claude(prompt, 8000, timeout=300)
                if got.get("groups"):
                    for g in got["groups"]:
                        g["items"] = [dict(x, id=ref[x["n"]]) for x in g.get("items", []) if isinstance(x, dict) and x.get("n") in ref]
                    got.update(h=h, at=now_kst().strftime("%Y-%m-%d %H:%M"))
                    wk["v2"] = got
                    wk.pop("v2_err", None)
                    err = ""
                    break
                err = "빈 응답"
            except Exception as e:  # noqa: BLE001
                err = f"{type(e).__name__}: {e}"[:200]
                print(f"  ! 주간 보고서 문구 실패({k}): {err}", file=sys.stderr)
        if err:
            wk["v2_err"] = err
    save_json(DATA / "weekly_briefs.json", cache)


def weekly_archive_trends(cache, links, recent=6):
    """주간 브리핑 주제별 '아카이브 연계 추이': 과거 관련 기사 흐름 + (API 키가 있으면) 추이 한 줄·우리 군 시사점."""
    import hashlib as _h
    path = DATA / "weekly_briefs.json"
    has_key = bool(os.environ.get("ANTHROPIC_API_KEY"))
    for k in sorted(cache)[-recent:]:
        wk = cache[k]
        need = []
        for i, t in enumerate(wk.get("themes", [])):
            ch = archive.theme_chain(t.get("ids", []), links)
            t["arch"] = ch
            h = _h.sha1(("|".join(x["d"] + x["t"] for x in ch["l"]) + t.get("head", "")).encode()).hexdigest()[:10]
            if ch["l"] and t.get("ah") != h:
                need.append((i, t, h))
        if has_key and need:
            lines = [{"no": i + 1, "theme": t.get("head", ""), "points": t.get("points", []),
                      "past": [f"{x['d']} {x['t']}" + (f" (뉴스레터 제{x['nl']}호)" if x.get("nl") else "") for x in t["arch"]["l"]]}
                     for i, t, _ in need]
            prompt = ("다음은 이번 주 국방 군수·AI 주간 브리핑의 주제별 내용과, 아카이브에서 찾은 같은 주제의 과거 기사(날짜순)입니다.\n"
                      "각 주제에 대해 과거→금주로 이어지는 흐름을 한 문장 '추이'(최대 45자, 예: '선언에서 실행 검증 단계로 이동')와 "
                      "'우리 군 시사점'(최대 55자, 국방군수통합정보체계·무기체계 신뢰도·수리부속·정비인력 예측 관점)으로 쓰세요. "
                      "과거 기사에 없는 사실을 지어내지 말고, 출력은 JSON 하나만: "
                      '{"items": [{"no": 1, "tr": "추이", "im": "시사점"}]}\n\n' + json.dumps(lines, ensure_ascii=False))
            try:
                got = _claude(prompt, 2500)
                by = {x.get("no"): x for x in got.get("items", [])}
                for i, t, h in need:
                    x = by.get(i + 1)
                    if x and x.get("tr"):
                        t["tr"], t["im"], t["ah"] = x["tr"], x.get("im", ""), h
            except Exception as e:  # noqa: BLE001
                print(f"  ! 아카이브 추이 실패({k}): {e}", file=sys.stderr)
    save_json(path, cache)


def _dtxt(d):
    """구글 시트가 날짜를 숫자로 바꾸지 않도록 요일을 붙인 텍스트로 내보냄."""
    from datetime import date as _d
    y, m, dd = map(int, d.split("-"))
    return f"{d}({'월화수목금토일'[_d(y, m, dd).weekday()]})"


def _ktxt(kind, k):
    if kind == "day":
        return _dtxt(k)
    if kind == "month":
        return f"{k[:4]}년 {int(k[5:])}월"
    if kind == "year":
        return f"{k}년"
    return k


def export_csv(arts, periods):
    """구글 시트 등 외부 DB 연동용 CSV(UTF-8). data/export/ 에 매 정리 때 덮어씀."""
    import csv
    out = DATA / "export"
    out.mkdir(parents=True, exist_ok=True)
    DOM = {d["id"]: d["name"] for d in T.DOMAINS}
    with open(out / "articles.csv", "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["id", "날짜", "지역", "분야", "유형", "언어", "매체", "함께보도", "제목", "요약", "키워드", "기관·기업·체계",
                    "과제축", "관련도", "수집방식", "URL", "AI 요약"])
        for a in arts:
            w.writerow([a["id"], _dtxt(a["date"]), T.REGION_NAME.get(a.get("region"), ""), "|".join(DOM.get(d, d) for d in a.get("domains", [])),
                        T.KIND_NAME.get(a.get("kind", "news"), "뉴스"), "국문" if a.get("lang") == "ko" else "영문", a.get("source", ""),
                        "|".join(x["source"] for x in a.get("also", [])), a.get("title", ""), a.get("summary", ""),
                        "|".join(a.get("kw", [])), "|".join(a.get("ents", [])), "|".join(AXIS_NAME.get(x, x) for x in a.get("axes", [])),
                        a.get("score", ""), a.get("origin", ""), a.get("url", ""), a.get("ai_sum", "")])
    UNIT = {"day": "일간", "week": "주간", "month": "월간", "year": "연간"}
    with open(out / "summaries.csv", "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["단위", "기간", "기간명", "기사수", "국문", "영문", "미국", "유럽", "한국", "그외", "사업·계약", "AI 요약", "요약 작성",
                    "자동 정리", "대표 기사", "핵심 키워드"])
        for kind in ("year", "month", "week", "day"):
            for k in sorted(periods[kind], reverse=True):
                s = periods[kind][k]
                rg = s.get("regions", {})
                w.writerow([UNIT[kind], _ktxt(kind, k), s.get("label", ""), s["n"], s["ko"], s["en"], rg.get("us", 0), rg.get("eu", 0), rg.get("kr", 0),
                            rg.get("etc", 0), s.get("kinds", {}).get("contract", 0), s.get("ai", ""), s.get("ai_by", "") if s.get("ai") else "",
                            s.get("brief", ""), " / ".join(x["t"] for x in s.get("digest", [])[:5]), "|".join(k2 for k2, _ in s.get("kw", [])[:10])])


def main():
    arts, files = load_all()
    ai_st = ai_check()
    ai_article_summaries(arts)
    by_id = {a["id"]: a for a in arts}
    now = now_kst()
    today = now.date()

    groups = {"day": defaultdict(list), "week": defaultdict(list), "month": defaultdict(list), "year": defaultdict(list)}
    for a in arts:
        d = to_date(a["date"])
        groups["day"][a["date"]].append(a)
        groups["week"][week_key(d)].append(a)
        groups["month"][a["date"][:7]].append(a)
        groups["year"][a["date"][:4]].append(a)

    def label(kind, k):
        if kind == "day":
            d = to_date(k)
            return f"{d.year}년 {d.month}월 {d.day}일"
        if kind == "week":
            s, e = week_range(k)
            return f"{s.year}년 {k.split('-W')[1]}주차({s.month}.{s.day}~{e.month}.{e.day})"
        if kind == "month":
            return f"{k[:4]}년 {int(k[5:])}월"
        return f"{k}년"

    def prev_key(kind, k):
        if kind == "day":
            return (to_date(k) - timedelta(days=1)).isoformat()
        if kind == "week":
            s, _ = week_range(k)
            return week_key(s - timedelta(days=7))
        if kind == "month":
            y, m = int(k[:4]), int(k[5:])
            y, m = (y - 1, 12) if m == 1 else (y, m - 1)
            return f"{y}-{m:02d}"
        return str(int(k) - 1)

    periods = {}
    unit_word = {"day": "이날", "week": "이번 주", "month": "이번 달", "year": "올해"}
    for kind, g in groups.items():
        out = {}
        sums = {k: summarize(v) for k, v in g.items()}
        for k in sorted(g):
            s = sums[k]
            pk = prev_key(kind, k)
            prev = sums.get(pk)
            s["rising"] = rising(s, prev)
            s["prev_n"] = prev["n"] if prev else 0
            s["label"] = label(kind, k)
            if kind == "week":
                a0, a1 = week_range(k)
                s["start"], s["end"] = a0.isoformat(), a1.isoformat()
            word = unit_word[kind] if k in (today.isoformat(), week_key(today), today.strftime("%Y-%m"), str(today.year)) else s["label"]
            s["brief"] = brief_text(word if word != s["label"] else s["label"] + "에", s, prev, by_id)
            out[k] = s
        periods[kind] = out

    # 선택: AI 브리핑(최신 기간만, 기사 구성이 바뀐 경우에만 다시 생성)
    cache = load_json(DATA / "ai_briefs.json", {})
    if os.environ.get("ANTHROPIC_API_KEY"):
        for kind, recent in (("day", 7), ("week", 4), ("month", 1), ("year", 1)):
            for k in sorted(periods[kind])[-recent:]:
                items = sorted(groups[kind][k], key=weight, reverse=True)
                h = hashlib.sha1("|".join(sorted(a["id"] for a in items)).encode()).hexdigest()[:10]
                ck = f"{kind}:{k}"
                if cache.get(ck, {}).get("h") != h and not cache.get(ck, {}).get("manual"):
                    txt = ai_brief(kind, periods[kind][k]["label"], items)
                    if txt:
                        cache[ck] = {"h": h, "text": txt, "at": now.strftime("%Y-%m-%d %H:%M")}
        save_json(DATA / "ai_briefs.json", cache)
    for ck, v in cache.items():
        kind, k = ck.split(":", 1)
        if k in periods.get(kind, {}):
            periods[kind][k]["ai"] = v["text"]
            periods[kind][k]["ai_by"] = v.get("by", "Claude")

    # ---------- 추이 ----------
    months = sorted(groups["month"])
    # 최근 24개월 연속 축
    last = today.replace(day=1)
    axis_m = []
    y, m = last.year, last.month
    for _ in range(24):
        axis_m.append(f"{y}-{m:02d}")
        y, m = (y - 1, 12) if m == 1 else (y, m - 1)
    axis_m.reverse()
    axis_w = []
    d0 = today - timedelta(days=today.weekday())
    for i in range(25, -1, -1):
        axis_w.append(week_key(d0 - timedelta(days=7 * i)))

    def series(axis, kind, fn):
        return [fn(periods[kind].get(k)) for k in axis]

    top_kw = [k for k, _ in Counter(k for a in arts for k in a.get("kw", [])).most_common(24)]
    kw_by_month = {k: [0] * len(axis_m) for k in top_kw}
    kw_by_week = {k: [0] * len(axis_w) for k in top_kw}
    im = {k: i for i, k in enumerate(axis_m)}
    iw = {k: i for i, k in enumerate(axis_w)}
    for a in arts:
        mi, wi = im.get(a["date"][:7]), iw.get(week_key(to_date(a["date"])))
        for k in a.get("kw", []):
            if k in kw_by_month and mi is not None:
                kw_by_month[k][mi] += 1
            if k in kw_by_week and wi is not None:
                kw_by_week[k][wi] += 1

    # 연계망: 키워드·개체 동시출현
    node_c = Counter()
    edge_c = Counter()
    for a in arts:
        nodes = [("k:" + k) for k in a.get("kw", [])] + [("e:" + e) for e in a.get("ents", [])] + [("c:" + c) for c in a.get("cats", [])]
        nodes = sorted(set(nodes))
        node_c.update(nodes)
        for x, y2 in itertools.combinations(nodes, 2):
            edge_c[(x, y2)] += 1
    keep = {n for n, _ in node_c.most_common(70)}
    net_nodes = [{"id": n, "name": n[2:] if not n.startswith("c:") else CAT_NAME.get(n[2:], n[2:]),
                  "type": {"k": "키워드", "e": ENT_TYPE.get(n[2:], "개체"), "c": "주제"}[n[0]], "n": c}
                 for n, c in node_c.items() if n in keep]
    net_links = [{"s": a_, "t": b_, "w": w} for (a_, b_), w in edge_c.items() if a_ in keep and b_ in keep and w >= 1]

    srcs = Counter(a.get("source", "") for a in arts)
    trends = {
        "months": axis_m,
        "weeks": axis_w,
        "weeks_label": [f"{week_range(k)[0].month}/{week_range(k)[0].day}" for k in axis_w],
        "m_total": series(axis_m, "month", lambda s: s["n"] if s else 0),
        "m_ko": series(axis_m, "month", lambda s: s["ko"] if s else 0),
        "m_en": series(axis_m, "month", lambda s: s["en"] if s else 0),
        "w_total": series(axis_w, "week", lambda s: s["n"] if s else 0),
        "m_cats": {c["id"]: series(axis_m, "month", lambda s, cid=c["id"]: (s or {}).get("cats", {}).get(cid, 0)) for c in T.CATEGORIES},
        "w_cats": {c["id"]: series(axis_w, "week", lambda s, cid=c["id"]: (s or {}).get("cats", {}).get(cid, 0)) for c in T.CATEGORIES},
        "m_regions": {r[0]: series(axis_m, "month", lambda s, rid=r[0]: (s or {}).get("regions", {}).get(rid, 0)) for r in T.REGIONS},
        "m_rd": {f"{r[0]}:{d['id']}": series(axis_m, "month", lambda s, k=f"{r[0]}:{d['id']}": (s or {}).get("rd", {}).get(k, 0))
                 for r in T.REGIONS for d in T.DOMAINS},
        "m_axes": {x["id"]: series(axis_m, "month", lambda s, xid=x["id"]: (s or {}).get("axes", {}).get(xid, 0)) for x in T.PROJECT_AXES},
        "kw_month": kw_by_month,
        "kw_week": kw_by_week,
        "net": {"nodes": net_nodes, "links": net_links},
        "sources": srcs.most_common(30),
        "ents": [[e, n, ENT_TYPE.get(e, "")] for e, n in Counter(e for a in arts for e in a.get("ents", [])).most_common(40)],
        "years": sorted(groups["year"]),
    }

    index = {
        "updated": now.strftime("%Y-%m-%d %H:%M"),
        "total": len(arts),
        "first": arts[-1]["date"] if arts else None,
        "last": arts[0]["date"] if arts else None,
        "files": files,
        "months": [[m_, len(groups["month"][m_])] for m_ in months],
        "days": {d: len(v) for d, v in sorted(groups["day"].items())},
        "sources_n": len(srcs),
        "ai": bool(cache),
        "taxonomy": {
            "cats": [{"id": c["id"], "name": c["name"], "color": T.PALETTE[c["color"]], "kw": c["kw"]} for c in T.CATEGORIES],
            "axes": [{"id": a["id"], "name": a["name"], "kw": a["kw"]} for a in T.PROJECT_AXES],
            "keywords": [[k, syn] for k, syn in T.KEYWORDS],
            "regions": [{"id": r[0], "name": r[1], "terms": [t for t, _ in r[2]]} for r in T.REGIONS],
            "domains": [{"id": d["id"], "name": d["name"], "desc": d["desc"], "kw": d["kw"]} for d in T.DOMAINS],
            "kinds": [{"id": k, "name": n, "kw": kw} for k, n, kw in T.KINDS],
            "platforms": [{"id": p["id"], "name": p["name"], "icon": p["icon"], "kw": p["kw"]} for p in T.PLATFORMS],
            "entities": [[e, t, syn] for e, t, syn in T.ENTITIES],
            "queries": {"ko": T.QUERIES_KO, "en": T.QUERIES_EN},
        },
    }
    save_json(DATA / "index.json", index)
    save_json(DATA / "periods.json", periods, compact=True)
    save_json(DATA / "trends.json", trends, compact=True)
    try:
        links, _ = archive.build(arts, today, load_json(DATA / "article_sums.json", {}))
    except Exception as e:  # noqa: BLE001
        print(f"  ! 아카이브 연계 실패: {e}", file=sys.stderr)
        links = load_json(DATA / "archive_links.json", {})
    wb = ai_weekly_briefings(groups, periods)
    weekly_layout_v2(wb, arts)
    week_compare(wb, periods, arts)
    weekly_archive_trends(wb, links)
    kbd = load_json(DATA / "kb" / "kb.json", None)
    if kbd:
        try:
            klex, _ = KB.build(arts, today, load_json(DATA / "article_sums.json", {}))
            klinks = ai_kb_links(arts, klex, kbd)
            ai_daily_insights(groups, periods, klex, kbd)
            weekly_flow(wb, groups, klex, kbd)
        except Exception as e:  # noqa: BLE001
            print(f"  ! 지식베이스 연계 실패: {e}", file=sys.stderr)
    try:
        reports.save(wb, periods, arts, load_json(DATA / "article_sums.json", {}), today)
    except Exception as e:  # noqa: BLE001
        print(f"  ! 주간 보고서 게시판 실패: {e}", file=sys.stderr)
    ai_st.update(calls_ok=AI_STAT["ok"], calls_fail=AI_STAT["fail"], last_err=AI_STAT["last_err"])
    save_json(DATA / "ai_status.json", ai_st)
    export_csv(arts, periods)
    print(f"기사 {len(arts)}건 · 일 {len(periods['day'])} · 주 {len(periods['week'])} · 월 {len(periods['month'])} · 연 {len(periods['year'])}")


if __name__ == "__main__":
    main()
