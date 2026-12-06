/* 군수정보 인텔리전스 — 정적 사이트 앱 (데이터: data/*.json) */
(() => {
  "use strict";
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = n => (n ?? 0).toLocaleString("ko-KR");
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 무시 */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* 무시 */ } },
  };
  const toast = (msg) => { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 2600); };

  let IDX, PER, TR, TAX, CAT = {}, AX = {}, RG = {}, DM = {}, PL = {};
  let SRCS = [], FST = { sources: {} }, CASES = [], SUMS = {}, WB = {}, ALINK = {}, ARCH = null, KBL = {}, INS = {};
  let BASE = [];          // 서버 기사(월 파일)
  let ARTS = [];          // DB 반영 후 기사
  let BYID = {};
  let DBS = { added: { articles: [] }, overrides: { hidden: [], pinned: [], notes: {}, edits: {} }, changelog: { log: [] } }; // 서버 DB
  let DBW = null;         // 작업본(로컬)
  const charts = {};

  // ---------- theme ----------
  const themeKey = "lis-theme";
  function applyTheme(t) { if (t) document.documentElement.setAttribute("data-theme", t); else document.documentElement.removeAttribute("data-theme"); }
  applyTheme(store.get(themeKey, null));
  $("#themeBtn").addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const nx = cur === "dark" ? "light" : "dark"; applyTheme(nx); store.set(themeKey, nx); rerender();
  });
  const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

  // ---------- data ----------
  async function j(p, d) { try { const r = await fetch(p, { cache: "no-cache" }); if (!r.ok) throw 0; return await r.json(); } catch { return d; } }
  async function load() {
    [IDX, PER, TR] = await Promise.all([j("data/index.json"), j("data/periods.json"), j("data/trends.json")]);
    if (!IDX) { $("#boot").textContent = "데이터를 불러오지 못했습니다. (로컬에서는 python3 -m http.server로 여세요)"; return false; }
    TAX = IDX.taxonomy;
    TAX.cats.forEach(c => (CAT[c.id] = c));
    TAX.axes.forEach(a => (AX[a.id] = a));
    (TAX.regions || []).forEach(r => (RG[r.id] = r));
    (TAX.domains || []).forEach(d => (DM[d.id] = d));
    (TAX.platforms || []).forEach(p => (PL[p.id] = p));
    const [sj, fj] = await Promise.all([j("data/sources.json", { sources: [] }), j("data/feeds_status.json", { sources: {} })]);
    SRCS = sj.sources || []; FST = fj || { sources: {} };
    CASES = (await j("data/cases.json", { cases: [] })).cases || [];
    SUMS = await j("data/article_sums.json", {});
    WB = await j("data/weekly_briefs.json", {});
    ALINK = await j("data/archive_links.json", {});
    KBL = await j("data/kb_links.json", {});
    INS = await j("data/ai_insights.json", {});
    const files = await Promise.all(IDX.files.map(f => j("data/news/" + f, { articles: [] })));
    BASE = files.flatMap(f => f.articles || []);
    const [ad, ov, cl] = await Promise.all([j("data/db/added.json", null), j("data/db/overrides.json", null), j("data/db/changelog.json", null)]);
    if (ad) DBS.added = ad; if (ov) DBS.overrides = Object.assign({ hidden: [], pinned: [], notes: {}, edits: {} }, ov); if (cl) DBS.changelog = cl;
    DBW = store.get("lis-db-work", null);
    applyDB();
    return true;
  }
  const db = () => DBW || DBS;
  function applyDB() {
    const d = db(), ov = d.overrides, hid = new Set(ov.hidden), pin = new Set(ov.pinned);
    const added = (d.added.articles || []).map(a => Object.assign({ origin: "manual", also: [], score: 5 }, a));
    const ids = new Set(BASE.map(a => a.id));
    ARTS = BASE.concat(added.filter(a => !ids.has(a.id))).map(a => {
      const e = ov.edits?.[a.id]; const x = e ? Object.assign({}, a, e) : Object.assign({}, a);
      x.pin = pin.has(a.id); x.hidden = hid.has(a.id); x.note = ov.notes?.[a.id] || "";
      const sm = SUMS[a.id]; if (sm) { x.ai_sum = sm.s; x.ai_basis = sm.b || ""; } return x;
    });
    BYID = {}; ARTS.forEach(a => (BYID[a.id] = a));
    ARTS = ARTS.filter(a => !a.hidden).sort((a, b) => (b.ts || b.date).localeCompare(a.ts || a.date));
    const n = pendingCount(); $("#nav-db-n").textContent = n ? ` ·${n}` : "";
  }
  function pendingCount() { if (!DBW) return 0; return (DBW._pending || 0); }

  // ---------- classify (수동 추가용) ----------
  function pat(term) {
    if (/[A-Za-z]/.test(term) && !/[가-힣]/.test(term)) {
      const e = term.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const cs = term === term.toUpperCase() && term.length <= 5;
      return new RegExp("(?<![A-Za-z0-9])" + e + "(?![A-Za-z0-9])", cs ? "" : "i");
    }
    return new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  }
  const hasAny = (t, arr) => arr.some(k => pat(k).test(t));
  function guessRegion(text) {
    let best = "", bs = 0;
    for (const r of TAX.regions || []) { const n = r.terms.filter(t => pat(t).test(text)).length; if (n > bs) { bs = n; best = r.id; } }
    return best || "etc";
  }
  function classify(text) {
    return {
      cats: TAX.cats.filter(c => hasAny(text, c.kw)).map(c => c.id),
      kw: TAX.keywords.filter(([, s]) => hasAny(text, s)).map(([k]) => k),
      ents: TAX.entities.filter(([, , s]) => hasAny(text, s)).map(([e]) => e),
      axes: TAX.axes.filter(a => hasAny(text, a.kw)).map(a => a.id),
      domains: (TAX.domains || []).map(d => [d.id, d.kw.filter(k => pat(k).test(text)).length]).filter(x => x[1]).sort((a, b) => b[1] - a[1]).map(x => x[0]),
      kind: (TAX.kinds || []).find(k => hasAny(text, k.kw))?.id || "news",
      region: guessRegion(text),
    };
  }

  // ---------- charts ----------
  function chart(id, opt) {
    const el = document.getElementById(id); if (!el || !window.echarts) return null;
    if (charts[id]) { charts[id].dispose(); }
    const c = echarts.init(el, null, { renderer: "canvas" });
    const ink = css("--ink-2"), line = css("--line"), mut = css("--muted");
    const base = {
      textStyle: { fontFamily: css("--font-body"), color: ink },
      grid: { left: 8, right: 16, top: 30, bottom: 8, containLabel: true },
      tooltip: { trigger: "axis", backgroundColor: css("--surface"), borderColor: line, textStyle: { color: css("--ink"), fontSize: 12 }, confine: true },
      legend: { top: 0, textStyle: { color: ink, fontSize: 12 }, icon: "roundRect", itemWidth: 10, itemHeight: 10 },
    };
    const ax = a => Object.assign({ axisLine: { lineStyle: { color: line } }, axisLabel: { color: mut, fontSize: 11 }, splitLine: { lineStyle: { color: css("--grid") === "" ? line : line, opacity: .5 } }, axisTick: { show: false } }, a);
    if (opt.xAxis) opt.xAxis = Array.isArray(opt.xAxis) ? opt.xAxis.map(ax) : ax(opt.xAxis);
    if (opt.yAxis) opt.yAxis = Array.isArray(opt.yAxis) ? opt.yAxis.map(ax) : ax(opt.yAxis);
    c.setOption(Object.assign(base, opt));
    charts[id] = c; return c;
  }
  window.addEventListener("resize", () => Object.values(charts).forEach(c => c && !c.isDisposed() && c.resize()));
  const catColor = id => CAT[id]?.color || "#64748b";
  const accent = () => css("--accent"), teal = () => css("--teal");
  function hbar(id, pairs, color, onClick) {
    const data = pairs.slice().reverse();
    const c = chart(id, {
      tooltip: { trigger: "item" }, legend: { show: false },
      grid: { left: 8, right: 34, top: 6, bottom: 4, containLabel: true },
      xAxis: { type: "value", minInterval: 1 }, yAxis: { type: "category", data: data.map(d => d[0]), axisLabel: { color: css("--ink-2"), fontSize: 12, width: 130, overflow: "truncate" } },
      series: [{ type: "bar", data: data.map(d => ({ value: d[1], itemStyle: { color: typeof color === "function" ? color(d[0]) : color, borderRadius: [0, 3, 3, 0] } })), barMaxWidth: 16, label: { show: true, position: "right", color: css("--muted"), fontSize: 11, fontFamily: css("--font-mono") } }],
    });
    if (c && onClick) c.on("click", p => onClick(data[p.dataIndex][0]));
    return c;
  }

  // ---------- cards ----------
  const PL_IDS = ["air", "naval", "ground", "missile", "unmanned", "space"];
  const platTags = a => (a.plat || []).map(p => `<span class="tag-p pl-${p}" title="무기체계 세부: ${esc(PL[p]?.name || p)}">${esc(PL[p]?.icon || "")} ${esc(PL[p]?.name || p)}</span>`).join("");
  const inPlat = (a, p) => !p || p === "all" ? true : p === "etc" ? !(a.plat || []).length : (a.plat || []).includes(p);
  function card(a, o = {}) {
    if (!a) return "";
    const doms = (a.domains || []).map(d => `<span class="tag-d">${esc(DM[d]?.name || d)}</span>`).join("") + platTags(a);
    const kindT = a.kind === "contract" ? '<span class="tag-kind">사업·계약</span>' : a.kind === "policy" ? '<span class="tag-kind" style="color:var(--accent);background:var(--accent-soft)">정책·보고서</span>' : "";
    const cats = kindT + doms + (a.cats || []).slice(0, 2).map(c => `<span class="tag-c" style="background:${catColor(c)}">${esc(CAT[c]?.name || c)}</span>`).join("");
    const axes = (a.axes || []).map(x => `<span class="tag-a">${esc(AX[x]?.name || x)}</span>`).join("");
    const also = (a.also || []).length ? `<div class="also">외 ${a.also.length}개 매체: ${a.also.slice(0, 4).map(x => esc(x.source)).join(", ")}${a.also.length > 4 ? " …" : ""}</div>` : "";
    return `<article class="card${a.pin ? " pin" : ""}${o.compact ? " compact" : ""}" data-id="${a.id}">
      <div class="card-top">${a.region ? `<span class="rbadge ${a.region}">${esc(RG[a.region]?.name || a.region)}</span>` : ""}<span class="lang ${a.lang === "ko" ? "" : "en"}">${a.lang === "ko" ? "국문" : "영문"}</span><span class="src">${esc(a.source || "")}</span><span class="mono">${esc(a.date)}</span>${a.origin === "manual" ? '<span class="pill">직접 추가</span>' : ""}${confBadges(a)}</div>
      <a class="card-title" href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.title)}</a>
      ${!o.compact ? (a.ai_sum && !/[가-힣]{8,}/.test(a.summary || "") ? `<p class="card-sum">${esc(a.ai_sum)} <span class="ai-tag" title="${a.ai_basis === "제목" ? "원문 발췌가 없어 제목을 바탕으로 정리" : "원문 발췌를 바탕으로 정리"}">AI 요약${a.ai_basis === "제목" ? "·제목 기준" : ""}</span></p>` : a.summary ? `<p class="card-sum">${esc(a.summary)}</p>` : "") : ""}
      ${o.compact ? "" : `<div class="tags">${cats}${axes}</div>`}
      ${a.note ? `<div class="memo">메모: ${esc(a.note)}</div>` : ""}${o.compact ? "" : also}${o.compact ? "" : archMini(a.id)}
      <div class="card-act"><button class="ibtn${a.pin ? " on" : ""}" data-act="pin" title="중요 표시" aria-label="중요 표시">★</button><button class="ibtn" data-act="more" title="상세" aria-label="상세">⋯</button></div>
    </article>`;
  }
  document.addEventListener("click", e => {
    const b = e.target.closest(".card .ibtn"); if (!b) return;
    const id = b.closest(".card").dataset.id;
    if (b.dataset.act === "pin") togglePin(id); else openDrawer(id);
  });

  // ---------- drawer ----------
  function openDrawer(id) {
    const a = BYID[id]; if (!a) return;
    const d = $("#drawer");
    const rel = ARTS.filter(x => x.id !== id).map(x => [x, (x.kw || []).filter(k => (a.kw || []).includes(k)).length + (x.ents || []).filter(k => (a.ents || []).includes(k)).length]).filter(x => x[1] >= 2).sort((p, q) => q[1] - p[1]).slice(0, 5);
    d.innerHTML = `<button class="ibtn x" id="dx" aria-label="닫기">✕</button>
      <div class="eyebrow">${a.lang === "ko" ? "국내" : "해외"} · ${esc(a.source)} · ${esc(a.date)}</div>
      <h2 style="font-size:20px">${esc(a.title)}</h2>
      ${a.conf ? `<div class="cf-row">${confBadges(a, true)}</div>` : ""}
      ${SUMS[id]?.p ? `<div>${newsCard(a, 1, true)}<div class="ig-actions" style="margin-top:6px"><button class="btn ghost" type="button" id="nc-save">뉴스 카드 이미지로 저장</button></div></div>` : ""}
      ${a.ai_sum ? `<div><h3>AI 요약 <span class="ai-tag">${a.ai_basis === "제목" ? "제목 기준" : "원문 발췌 기준"}</span></h3><p class="card-sum" style="font-size:14.5px">${esc(a.ai_sum)}</p></div>` : ""}
      ${KBL[id] ? '<div id="d-kb" class="kb-box"><h3>기술·과제 연계</h3><p class="note">불러오는 중…</p></div>' : ""}
      ${archHTML(id)}
      ${fbHTML("기사:" + id, "이 기사의 요약·연계 정보가 도움이 됐나요?")}
      ${a.summary ? `<div><h3>원문 발췌</h3><p class="card-sum" style="font-size:14px">${esc(a.summary)}</p></div>` : (a.ai_sum ? "" : '<p class="note">요약 없음(원문 발췌를 못 가져온 기사). 다음 정리 때 AI 요약이 추가됩니다.</p>')}
      <div class="tags">${a.region ? `<span class="rbadge ${a.region}">${esc(RG[a.region]?.name)}</span>` : ""}${(a.domains || []).map(d => `<span class="tag-d">${esc(DM[d]?.name)}</span>`).join("")}${platTags(a)}${(a.cats || []).map(c => `<span class="tag-c" style="background:${catColor(c)}">${esc(CAT[c]?.name)}</span>`).join("")}${(a.axes || []).map(x => `<span class="tag-a">${esc(AX[x]?.name)}</span>`).join("")}</div>
      <div class="note">키워드: ${(a.kw || []).map(esc).join(" · ") || "—"}<br>기관·기업·체계: ${(a.ents || []).map(esc).join(" · ") || "—"}<br>관련도 점수: <span class="mono">${a.score ?? "—"}</span></div>
      ${(a.also || []).length ? `<div><h3>같은 내용을 보도한 매체</h3><ul class="plain">${a.also.map(x => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.source)}</a></li>`).join("")}</ul></div>` : ""}
      <div class="controls" style="margin-top:0"><a class="btn" href="${esc(a.url)}" target="_blank" rel="noopener">원문 열기</a><button class="btn ghost" id="d-pin">${a.pin ? "중요 해제" : "중요 표시"}</button><button class="btn ghost" id="d-hide">이 기사 숨기기</button></div>
      <div class="field"><label for="d-note">메모</label><textarea id="d-note" rows="3" placeholder="과제 활용 메모 등">${esc(a.note)}</textarea></div>
      <div><button class="btn ghost" id="d-save">메모 저장</button></div>
      ${rel.length ? `<div><h3>관련 기사</h3><div class="cards">${rel.map(r => card(r[0], { compact: true })).join("")}</div></div>` : ""}`;
    d.hidden = false; $("#scrim").hidden = false;
    $("#dx").onclick = closeDrawer;
    fillDrawerKB(id);
    const ncs = $("#nc-save"); if (ncs) ncs.onclick = () => savePNG("#nc-card", `뉴스카드_${a.date}_${id}.png`, "#ffffff");
    $("#d-pin").onclick = () => { togglePin(id); openDrawer(id); };
    $("#d-hide").onclick = () => { mutate(w => { if (!w.overrides.hidden.includes(id)) w.overrides.hidden.push(id); }, "숨김", id, a.title); closeDrawer(); toast("숨겼습니다. 데이터 관리에서 되돌릴 수 있습니다."); };
    $("#d-save").onclick = () => { const v = $("#d-note").value.trim(); mutate(w => { if (v) w.overrides.notes[id] = v; else delete w.overrides.notes[id]; }, v ? "메모" : "메모 삭제", id, a.title); toast("메모를 저장했습니다(로컬)."); openDrawer(id); };
  }
  function closeDrawer() { $("#drawer").hidden = true; $("#scrim").hidden = true; }
  $("#scrim").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", e => { if (e.key === "Escape") closeDrawer(); });

  // ---------- DB mutate ----------
  function work() { if (!DBW) { DBW = JSON.parse(JSON.stringify(DBS)); DBW._pending = 0; } return DBW; }
  function mutate(fn, act, id, title) {
    const w = work(); fn(w); w._pending = (w._pending || 0) + 1;
    w.changelog.log.unshift({ at: new Date().toISOString().slice(0, 16).replace("T", " "), act, id, title: (title || "").slice(0, 80) });
    store.set("lis-db-work", w); applyDB(); rerender(true);
  }
  function togglePin(id) {
    const a = BYID[id];
    mutate(w => { const p = w.overrides.pinned, i = p.indexOf(id); if (i >= 0) p.splice(i, 1); else p.push(id); }, a?.pin ? "중요 해제" : "중요 표시", id, a?.title);
  }

  // ---------- router ----------
  const VIEWS = ["home", "daily", "weekly", "monthly", "yearly", "us", "eu", "kr", "etc", "compare", "sources", "topics", "network", "project", "system", "search", "db", "about", "archive", "reports", "kb", "ux", "tutorial"];
  const rendered = {};
  let cur = "home";
  function route() {
    const h = (location.hash || "#home").slice(1).split("/");
    const v = VIEWS.includes(h[0]) ? h[0] : "home";
    cur = v;
    $$(".view").forEach(s => (s.hidden = s.id !== "v-" + v));
    $$("#nav a").forEach(a => a.classList.toggle("on", a.dataset.v === v));
    $("#rail").classList.remove("open");
    render(v, h[1]);
    if (v === "home") window.HeroFX?.start(); else window.HeroFX?.stop();
    window.scrollTo(0, 0);
    setTimeout(() => Object.values(charts).forEach(c => c && !c.isDisposed() && c.resize()), 30);
  }
  function render(v, arg) {
    const fn = { home: rHome, daily: () => rPeriod("day", arg), weekly: () => rPeriod("week", arg), monthly: () => rPeriod("month", arg), yearly: () => rPeriod("year", arg), us: () => rRegion("us", arg), eu: () => rRegion("eu", arg), kr: () => rRegion("kr", arg), etc: () => rRegion("etc", arg), compare: rCompare, sources: rSources, topics: rTopics, network: rNetwork, project: rProject, system: rSystem, search: rSearch, db: rDB, about: rAbout, archive: () => rArchive(arg), reports: () => rReports(arg), kb: () => rKB(arg), ux: rUX, tutorial: rTutorial }[v];
    fn && fn();
    rendered[v] = true;
  }
  function rerender(soft) { if (soft && ["network", "topics"].includes(cur)) return; render(cur, (location.hash.split("/")[1])); }
  window.addEventListener("hashchange", route);
  $("#menuBtn").addEventListener("click", () => $("#rail").classList.toggle("open"));

  // ---------- helpers ----------
  const today = () => { const d = new Date(Date.now() + 9 * 3600e3); return d.toISOString().slice(0, 10); };
  function isoWeek(ds) {
    const d = new Date(ds + "T00:00:00Z"); const day = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - day + 3);
    const y = d.getUTCFullYear(), f = new Date(Date.UTC(y, 0, 4)); const w = 1 + Math.round(((d - f) / 864e5 - 3 + ((f.getUTCDay() + 6) % 7)) / 7);
    return `${y}-W${String(w).padStart(2, "0")}`;
  }
  const keyOf = (kind, ds) => kind === "day" ? ds : kind === "week" ? isoWeek(ds) : kind === "month" ? ds.slice(0, 7) : ds.slice(0, 4);
  const artsIn = (kind, key) => ARTS.filter(a => keyOf(kind, a.date) === key);
  const catName = id => CAT[id]?.name || id;

  // ---------- HOME ----------
  function rHome() {
    const t = today(), wk = isoWeek(t);
    const lastDay = IDX.last;
    const nToday = ARTS.filter(a => a.date === t).length;
    const nWeek = ARTS.filter(a => isoWeek(a.date) === wk).length;
    $("#heroStats").innerHTML = [
      [fmt(ARTS.length), "누적 기사"],
      [fmt(nToday || ARTS.filter(a => a.date === lastDay).length), nToday ? "오늘 수집" : `최근 수집일(${(lastDay || "").slice(5).replace("-", ".")})`],
      [fmt(nWeek), "이번 주"],
      [fmt(IDX.sources_n), "보도 매체"],
    ].map(([v, l]) => `<div class="hs"><b>${v}</b><span>${esc(l)}</span></div>`).join("");
    const lat = ARTS.filter(a => a.origin !== "api").slice(0, 14);
    const tk = lat.map(a => `<a href="${esc(a.url)}" target="_blank" rel="noopener"><span class="src">${esc(a.source)}</span>${esc(a.title)}</a>`).join("");
    $("#ticker").innerHTML = tk + tk;
    for (const ax of TAX.axes) { const el = $("#capn-" + ax.id); if (el) el.textContent = `관련 기사 ${fmt(ARTS.filter(a => (a.axes || []).includes(ax.id)).length)}건 →`; }
    // 브리핑: 가장 최근 일자
    const dk = Object.keys(PER.day).sort().pop();
    const p = PER.day[dk];
    const wkey = Object.keys(PER.week).sort().pop();
    $("#homeBrief").innerHTML = p ? `<div class="note mono">${esc(p.label)}</div>${p.ai ? `<p class="brief ai">${esc(p.ai)}</p>` : `<p class="brief">${esc(p.brief)}</p>`}
      <div class="brief-head">이번 주 흐름</div><p class="brief">${esc(PER.week[wkey]?.brief || "")}</p>
      <div class="toplist" style="margin-top:12px">${p.top.slice(0, 3).map(id => card(BYID[id], { compact: true })).join("")}</div>` : '<div class="empty">아직 수집된 기사가 없습니다.</div>';
    const m = TR.months.slice(-12);
    chart("c-home-trend", {
      xAxis: { type: "category", data: m.map(x => x.slice(2).replace("-", ".")) }, yAxis: { type: "value", minInterval: 1 },
      series: [{ name: "국내", type: "bar", stack: "a", data: TR.m_ko.slice(-12), itemStyle: { color: accent() }, barMaxWidth: 22 },
        { name: "해외", type: "bar", stack: "a", data: TR.m_en.slice(-12), itemStyle: { color: teal(), borderRadius: [3, 3, 0, 0] }, barMaxWidth: 22 }],
    });
    $("#homeLatest").innerHTML = ARTS.filter(a => a.origin !== "api").slice(0, 6).map(a => card(a)).join("");
    $("#homeDaily").innerHTML = dailyFeed(7);
    $("#homeRegions").innerHTML = REGION_IDS.map(r => {
      const L = ARTS.filter(a => a.region === r), mx = Math.max(1, ...DOM_IDS.map(d => L.filter(a => (a.domains || []).includes(d)).length));
      return `<a class="rtile" href="#${r}" style="--rc:${rc(r)}"><div class="code">${r.toUpperCase()}</div><h3>${esc(RG[r]?.name)}</h3><div class="v">${fmt(L.length)}<span class="note"> 건</span></div>
        <div class="bars">${DOM_IDS.map(d => { const n = L.filter(a => (a.domains || []).includes(d)).length; return `<div class="bar"><span>${esc(DM[d].name)}</span><i style="width:${Math.max(3, n / mx * 100)}%"></i><b>${n}</b></div>`; }).join("")}</div></a>`;
    }).join("");
  }

  // ---------- PERIOD ----------
  const PMETA = {
    day: { v: "daily", no: "01", en: "Daily", h: "일간 뉴스", lede: "날짜를 고르면 그날 수집한 기사와 자동 브리핑을 보여 줍니다. 달력의 색이 진할수록 기사가 많은 날입니다." },
    week: { v: "weekly", no: "02", en: "Weekly digest", h: "주간 정리", lede: "월요일부터 일요일까지 한 주의 기사를 묶어 주제·키워드·대표 기사와 직전 주 대비 변화를 정리합니다." },
    month: { v: "monthly", no: "03", en: "Monthly digest", h: "월간 정리", lede: "한 달 동안 쌓인 기사를 주제별로 정리하고, 일자별 흐름과 새로 떠오른 키워드를 봅니다." },
    year: { v: "yearly", no: "04", en: "Annual archive", h: "연간 정리", lede: "연도별 누적 기사를 월별 추이와 주제 구성으로 정리합니다." },
  };
  const pstate = {};
  function rPeriod(kind, arg) {
    const M = PMETA[kind], P = PER[kind] || {};
    const keys = Object.keys(P).sort().reverse();
    const sec = $("#v-" + M.v);
    let key = arg && P[arg] ? arg : (pstate[kind] && P[pstate[kind]] ? pstate[kind] : null);
    if (!key) { const now = keyOf(kind, today()); key = P[now] ? now : keys[0]; }
    pstate[kind] = key;
    if (!key) { sec.innerHTML = `<div class="vhead"><div class="eyebrow">${M.no} · ${M.en}</div><h1>${M.h}</h1></div><div class="empty">데이터가 없습니다.</div>`; return; }
    const s = P[key], i = keys.indexOf(key);
    const items = artsIn(kind, key);
    const delta = s.prev_n ? s.n - s.prev_n : null;
    const pctTxt = s.prev_n ? ` (${delta >= 0 ? "+" : ""}${Math.round(delta / s.prev_n * 100)}%)` : "";
    const filt = pstate[kind + ":cat"] || "";
    const subLabel = { day: "이날", week: "이번 주", month: "이번 달", year: "올해" }[kind];
    sec.innerHTML = `
      <div class="vhead"><div class="eyebrow">${M.no} · ${M.en}</div><h1>${M.h}</h1><p class="lede">${M.lede}</p></div>
      <div class="pbar">
        <button class="navbtn" id="p-prev" ${i >= keys.length - 1 ? "disabled" : ""} aria-label="이전">‹</button>
        <select id="p-sel" aria-label="기간 선택">${keys.map(k => `<option value="${k}" ${k === key ? "selected" : ""}>${esc(P[k].label)} · ${P[k].n}건</option>`).join("")}</select>
        <button class="navbtn" id="p-next" ${i <= 0 ? "disabled" : ""} aria-label="다음">›</button>
        <span class="note">기록이 있는 기간만 표시 · 전체 ${keys.length}개</span>
      </div>
      ${kind === "week" ? briefHTML(key, s) + flowHTML(key) + regHTML(WB[key]?.reg, WB[key]?.flow) + igHTML(key, s) : ""}
      ${kind === "day" ? insHTML(key) : ""}
      <div class="grid-2">
        <div class="panel">
          <h2>${esc(s.label)}</h2>
          <div class="kpis" style="margin-top:10px">
            <div class="kpi"><div class="v">${fmt(s.n)}</div><div class="l">기사</div>${delta == null ? "" : `<div class="d ${delta >= 0 ? "up" : "down"}">직전 대비 ${delta >= 0 ? "+" : ""}${delta}${pctTxt}</div>`}</div>
            <div class="kpi"><div class="v">${fmt(s.ko)}</div><div class="l">국내</div></div>
            <div class="kpi"><div class="v">${fmt(s.en)}</div><div class="l">해외</div></div>
          </div>
          ${s.ai ? `<div class="brief-head"><span class="pill ai">AI 브리핑</span>Claude가 기사 목록만 보고 작성</div><p class="brief ai">${esc(s.ai)}</p>` : ""}
          <div class="brief-head"><span class="pill">자동 정리</span>규칙 기반</div><p class="brief">${esc(s.brief)}</p>
          ${s.regions ? `<div class="brief-head">지역별</div><div class="chips small" style="margin-top:6px">${REGION_IDS.map(r => `<a class="chip" href="#${r}"><span class="rbadge ${r}">${r.toUpperCase()}</span> ${esc(RG[r]?.name)}<span class="n">${s.regions[r] || 0}</span></a>`).join("")}</div>` : ""}
          ${s.rising?.length ? `<div class="brief-head">직전 기간보다 늘어난 키워드</div><div class="rise">${s.rising.map(([k, d, nw]) => `<span class="${nw ? "new" : ""}">${esc(k)} +${d}</span>`).join("")}</div>` : ""}
        </div>
        <div class="panel"><h2>${kind === "day" ? "달력" : kind === "year" ? "월별 기사 수" : "일자별 기사 수"}</h2>${kind === "day" ? `<div id="p-cal"></div>` : `<div class="chart" id="c-p-sub"></div>`}</div>
      </div>
      <div class="grid-2">
        <div class="panel"><h2>주제 분포</h2><p class="note">막대를 누르면 아래 기사 목록을 그 주제로 거릅니다.</p><div class="chart" id="c-p-cat"></div></div>
        <div class="panel"><h2>핵심 키워드</h2><div class="chart" id="c-p-kw"></div></div>
      </div>
      <div class="grid-2">
        <div class="panel"><h2>대표 기사</h2><p class="note">관련도 + 함께 보도한 매체 수 + 중요 표시 기준</p><div class="toplist" style="margin-top:10px">${s.top.slice(0, 5).map(id => card(BYID[id], { compact: true })).join("") || '<div class="empty">—</div>'}</div></div>
        <div class="panel"><h2>${subLabel} 많이 나온 기관·기업·체계</h2><div class="chips" style="margin-top:10px">${(s.ents || []).map(([e, n]) => `<span class="chip">${esc(e)}<span class="n">${n}</span></span>`).join("") || '<span class="note">—</span>'}</div>
          <h3 style="margin-top:16px">과제 축 연계</h3><div class="chips" style="margin-top:8px">${TAX.axes.map(a => `<a class="chip" href="#project">${esc(a.name)}<span class="n">${s.axes?.[a.id] || 0}</span></a>`).join("")}</div>
          <h3 style="margin-top:16px">주요 매체</h3><div class="chips small" style="margin-top:8px">${(s.sources || []).map(([x, n]) => `<span class="chip">${esc(x)}<span class="n">${n}</span></span>`).join("")}</div></div>
      </div>
      ${(() => { const cards = items.filter(x => x.origin !== "api" && SUMS[x.id]?.p).sort((x, y) => (y.score || 0) - (x.score || 0)).slice(0, kind === "day" ? 12 : 9); return cards.length ? `<div class="panel"><div class="sec-head"><h2>뉴스 카드 <span class="note mono">${cards.length}건</span></h2><span class="note">기사별 핵심을 한 장으로 · AI 정리</span></div><div class="nc-grid">${cards.map((x, i) => newsCard(x, i + 1)).join("")}</div></div>` : ""; })()}
      <div class="panel">
        <div class="sec-head"><h2>기사 목록 <span class="note mono">${items.length}건</span></h2>
          <div class="chips small" id="p-filt"><button class="chip ${filt ? "" : "on"}" data-c="">전체</button>${Object.keys(s.cats).map(c => `<button class="chip ${filt === c ? "on" : ""}" data-c="${c}">${esc(catName(c))}<span class="n">${s.cats[c]}</span></button>`).join("")}</div></div>
        <div class="cards" id="p-list"></div>
      </div>`;
    const go = k => { location.hash = `#${M.v}/${k}`; };
    const igb = $("#ig-save", sec); if (igb) igb.onclick = () => saveIG(key);
    const wbb = $("#wb-save", sec); if (wbb) wbb.onclick = () => savePNG("#wb-card", `주간보고서_${key}.png`, "#ffffff");
    const wbp = $("#wb-ppt", sec); if (wbp) wbp.onclick = () => wrPPT(wrModel(key, s));
    fillFlowKB();
    $("#p-sel", sec).onchange = e => go(e.target.value);
    $("#p-prev", sec).onclick = () => go(keys[i + 1]);
    $("#p-next", sec).onclick = () => go(keys[i - 1]);
    const drawList = () => {
      const f = pstate[kind + ":cat"] || "";
      const L = items.filter(a => !f || (a.cats || []).includes(f));
      $("#p-list", sec).innerHTML = L.map(a => card(a)).join("") || '<div class="empty">해당 기사가 없습니다.</div>';
      $$("#p-filt .chip", sec).forEach(b => b.classList.toggle("on", b.dataset.c === f));
    };
    $("#p-filt", sec).onclick = e => { const b = e.target.closest(".chip"); if (!b) return; pstate[kind + ":cat"] = b.dataset.c; drawList(); };
    drawList();
    hbar("c-p-cat", Object.entries(s.cats).map(([c, n]) => [catName(c), n]), name => catColor(TAX.cats.find(c => c.name === name)?.id), name => { pstate[kind + ":cat"] = TAX.cats.find(c => c.name === name)?.id || ""; drawList(); $("#p-list", sec).scrollIntoView({ behavior: "smooth", block: "start" }); });
    hbar("c-p-kw", (s.kw || []).slice(0, 12), accent());
    if (kind === "day") drawCal(key, sec);
    else drawSub(kind, key, s);
  }
  function drawCal(key, sec) {
    const [y, m] = key.split("-").map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1)), days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const off = (first.getUTCDay() + 6) % 7;
    const counts = IDX.days || {};
    const max = Math.max(1, ...Object.entries(counts).filter(([d]) => d.startsWith(key.slice(0, 7))).map(([, n]) => n));
    let h = `<div class="pbar" style="justify-content:space-between"><button class="navbtn" id="cal-p">‹</button><b class="mono">${y}.${String(m).padStart(2, "0")}</b><button class="navbtn" id="cal-n">›</button></div><div class="cal">${"월화수목금토일".split("").map(d => `<div class="dw">${d}</div>`).join("")}`;
    for (let i = 0; i < off; i++) h += `<button class="blank" tabindex="-1"></button>`;
    for (let d = 1; d <= days; d++) {
      const ds = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`, n = PER.day[ds]?.n || 0;
      h += `<button class="${n ? "has" : ""} ${ds === key ? "sel" : ""}" style="--lv:${n ? 18 + Math.round(n / max * 62) : 0}" ${n ? `data-d="${ds}" title="${n}건"` : "disabled"}>${d}</button>`;
    }
    h += `</div><p class="note">색이 진할수록 기사가 많은 날. 기사가 있는 날만 누를 수 있습니다.</p>`;
    $("#p-cal", sec).innerHTML = h;
    $("#p-cal", sec).onclick = e => { const b = e.target.closest("button[data-d]"); if (b) location.hash = "#daily/" + b.dataset.d; };
    const ks = Object.keys(PER.day).sort();
    const prevM = ks.filter(k => k < key.slice(0, 7)).pop(), nextM = ks.find(k => k.slice(0, 7) > key.slice(0, 7));
    $("#cal-p", sec).disabled = !prevM; $("#cal-n", sec).disabled = !nextM;
    $("#cal-p", sec).onclick = () => prevM && (location.hash = "#daily/" + prevM);
    $("#cal-n", sec).onclick = () => nextM && (location.hash = "#daily/" + nextM);
  }
  function drawSub(kind, key, s) {
    let labels = [], data = [];
    if (kind === "week") {
      const st = new Date(s.start + "T00:00:00Z");
      for (let i = 0; i < 7; i++) { const d = new Date(st.getTime() + i * 864e5).toISOString().slice(0, 10); labels.push(d.slice(5).replace("-", ".") + " " + "월화수목금토일"[i]); data.push(PER.day[d]?.n || 0); }
      chart("c-p-sub", { legend: { show: false }, xAxis: { type: "category", data: labels }, yAxis: { type: "value", minInterval: 1 }, series: [{ type: "bar", data, itemStyle: { color: accent(), borderRadius: [3, 3, 0, 0] }, barMaxWidth: 28 }] });
    } else if (kind === "month") {
      const [y, m] = key.split("-").map(Number), n = new Date(Date.UTC(y, m, 0)).getUTCDate();
      for (let d = 1; d <= n; d++) { const ds = `${key}-${String(d).padStart(2, "0")}`; labels.push(String(d)); data.push(PER.day[ds]?.n || 0); }
      chart("c-p-sub", { legend: { show: false }, xAxis: { type: "category", data: labels }, yAxis: { type: "value", minInterval: 1 }, series: [{ type: "bar", data, itemStyle: { color: accent(), borderRadius: [2, 2, 0, 0] }, barMaxWidth: 14 }] });
    } else {
      labels = Array.from({ length: 12 }, (_, i) => `${i + 1}월`);
      const series = TAX.cats.map(c => ({ name: c.name, type: "bar", stack: "c", barMaxWidth: 26, itemStyle: { color: c.color }, data: labels.map((_, i) => PER.month[`${key}-${String(i + 1).padStart(2, "0")}`]?.cats?.[c.id] || 0) }));
      const tot = labels.map((_, i) => PER.month[`${key}-${String(i + 1).padStart(2, "0")}`]?.n || 0);
      series.push({ name: "기사 수", type: "line", data: tot, symbol: "circle", symbolSize: 6, itemStyle: { color: css("--ink") }, lineStyle: { width: 1.5 }, z: 5 });
      chart("c-p-sub", { legend: { type: "scroll", top: 0 }, grid: { left: 8, right: 16, top: 40, bottom: 8, containLabel: true }, xAxis: { type: "category", data: labels }, yAxis: { type: "value", minInterval: 1 }, series });
    }
  }




  // ---------- NEWS CARDS / WEEKLY BRIEFING (light infographic) ----------
  const NI = {"org": "<circle cx=\"12\" cy=\"4.5\" r=\"2.2\"/><path d=\"M8.5 10.5c0-2 1.6-3.4 3.5-3.4s3.5 1.4 3.5 3.4\"/><path d=\"M12 10.5v2.5M5 16v-2.5h14V16\"/><circle cx=\"5\" cy=\"18\" r=\"1.8\"/><circle cx=\"19\" cy=\"18\" r=\"1.8\"/><circle cx=\"12\" cy=\"18\" r=\"2.4\"/><path d=\"M12 15.6v-1M12 20.4v1M9.6 18h-1M15.4 18h-1\"/>", "network": "<path d=\"M3 7l9-4 9 4-9 4z\"/><path d=\"M3 11l9 4 4-1.8\"/><path d=\"M3 15l9 4 3-1.3\"/><circle cx=\"19\" cy=\"14\" r=\"1.8\"/><circle cx=\"19\" cy=\"20\" r=\"1.8\"/><circle cx=\"15.5\" cy=\"17\" r=\"1.8\"/><path d=\"M17.2 14.9l-.6.9M17.2 19.1l-.6-.9\"/>", "target": "<path d=\"M3 7V3h4M17 3h4v4M21 17v4h-4M7 21H3v-4\"/><circle cx=\"12\" cy=\"12\" r=\"5\"/><circle cx=\"12\" cy=\"12\" r=\"1.6\" fill=\"currentColor\"/><path d=\"M12 5v2.5M12 16.5V19M5 12h2.5M16.5 12H19\"/>", "learn": "<circle cx=\"12\" cy=\"5\" r=\"2.6\"/><path d=\"M7.5 12.5c0-2.4 2-4.2 4.5-4.2s4.5 1.8 4.5 4.2\"/><path d=\"M3 13.5c3-.8 6 0 9 2 3-2 6-2.8 9-2v7c-3-.8-6 0-9 2-3-2-6-2.8-9-2z\"/><path d=\"M12 15.5v7\"/>", "policy": "<path d=\"M6 3h9l4 4v8\"/><path d=\"M15 3v4h4\"/><path d=\"M6 3v18h7\"/><path d=\"M9 9h6M9 12h6M9 15h3\"/><path d=\"M17 14l4 1.5v3c0 2-1.8 3.2-4 4-2.2-.8-4-2-4-4v-3z\"/><path d=\"M15.4 18.4l1.2 1.2 2.2-2.4\"/>", "shield": "<path d=\"M12 2.5l8 3v6c0 5-3.6 8.6-8 10-4.4-1.4-8-5-8-10v-6z\"/><rect x=\"8.5\" y=\"11\" width=\"7\" height=\"5.5\" rx=\"1\"/><path d=\"M10 11V9.5a2 2 0 014 0V11\"/>", "gear": "<circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1\"/>", "chart": "<path d=\"M3 21h18\"/><rect x=\"5\" y=\"12\" width=\"3\" height=\"6\"/><rect x=\"10.5\" y=\"8\" width=\"3\" height=\"10\"/><rect x=\"16\" y=\"4\" width=\"3\" height=\"14\"/><path d=\"M4 9l5-4 4 2 7-5\"/>", "truck": "<path d=\"M2 6h11v10H2zM13 9h5l3 3.5V16h-8\"/><circle cx=\"6\" cy=\"17.5\" r=\"1.8\"/><circle cx=\"17\" cy=\"17.5\" r=\"1.8\"/>", "plane": "<path d=\"M12 2c.8 0 1.4.8 1.4 2v5l7.6 4.5v2l-7.6-2.2V18l2.2 1.8V21L12 20l-3.6 1v-1.2l2.2-1.8v-4.7L3 15.5v-2L10.6 9V4c0-1.2.6-2 1.4-2z\"/>", "ship": "<path d=\"M3 15l2 5h14l2-5z\"/><path d=\"M6 15V10h12v5\"/><path d=\"M9 10V6h6v4M12 3v3\"/><path d=\"M2 21.5c2 0 2-1 4-1s2 1 4 1 2-1 4-1 2 1 4 1 2-1 4-1\"/>", "data": "<ellipse cx=\"12\" cy=\"5\" rx=\"8\" ry=\"2.6\"/><path d=\"M4 5v14c0 1.4 3.6 2.6 8 2.6s8-1.2 8-2.6V5\"/><path d=\"M4 12c0 1.4 3.6 2.6 8 2.6s8-1.2 8-2.6\"/>", "money": "<rect x=\"2.5\" y=\"6\" width=\"19\" height=\"12\" rx=\"2\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"M6 9v.01M18 15v.01\"/>", "robot": "<rect x=\"5\" y=\"8\" width=\"14\" height=\"11\" rx=\"2.5\"/><circle cx=\"9.5\" cy=\"13\" r=\"1.4\"/><circle cx=\"14.5\" cy=\"13\" r=\"1.4\"/><path d=\"M12 8V4.5M10 4.5h4M9.5 16.5h5M3 12v3M21 12v3\"/>", "tank": "<path d=\"M3 14h18l-1.5 3.5h-15z\"/><circle cx=\"6.5\" cy=\"17.5\" r=\"1.4\"/><circle cx=\"12\" cy=\"17.5\" r=\"1.4\"/><circle cx=\"17.5\" cy=\"17.5\" r=\"1.4\"/><path d=\"M6 14v-3h9v3M10 11V9h4M14 10h7\"/>", "parts": "<circle cx=\"9\" cy=\"9\" r=\"4\"/><circle cx=\"9\" cy=\"9\" r=\"1.4\"/><path d=\"M9 3.5v1.5M9 13v1.5M3.5 9H5M13 9h1.5\"/><path d=\"M14 14l6.5 6.5M16 18.5l2.5-2.5\"/><circle cx=\"18\" cy=\"6\" r=\"2.5\"/>"};
  const nIcon = k => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${NI[k] || NI.gear}</svg>`;
  function newsCard(a, no, big) {
    const c = SUMS[a.id];
    if (!c || !c.p) return "";
    return `<div class="nc ${big ? "big" : ""}" ${big ? 'id="nc-card"' : ""}>
      <div class="nc-top"><span class="nc-no">${String(no || 1).padStart(2, "0")}</span><span class="nc-cat">${esc(c.c || "")}</span><span class="nc-ico">${nIcon(c.i)}</span></div>
      <div class="nc-h">${esc(c.h || a.title)}</div>
      <ul class="nc-p">${(c.p || []).map(x => `<li>${esc(x)}</li>`).join("")}</ul>
      <div class="nc-f"><span class="rbadge ${a.region}">${esc(RG[a.region]?.name || "")}</span><span>${esc(a.source || "")} · ${esc(a.date)}</span>${archChip(a.id)}${big ? "" : `<a href="#" data-nc="${a.id}">자세히</a>`}</div>
    </div>`;
  }
  document.addEventListener("click", e => { const x = e.target.closest("[data-nc]"); if (x) { e.preventDefault(); openDrawer(x.dataset.nc); } });
  // ---------- WEEKLY REPORT (3분 브리핑 양식 + PPT) ----------
  const WR_COL = [
    { c: "#1f4fa3", l: "#e8eefa" }, { c: "#0f7a5c", l: "#e4f4ee" }, { c: "#1b6aa0", l: "#e5f0f8" },
    { c: "#6a3fb0", l: "#f0eaf9" }, { c: "#c0453a", l: "#fbeceb" }, { c: "#a26a0c", l: "#fbf3e3" },
  ];
  const WR_MOTIF = { org: ["org", "policy", "network"], network: ["network", "data", "org"], target: ["target", "plane", "shield"], learn: ["learn", "org", "data"],
    policy: ["policy", "money", "org"], shield: ["shield", "network", "data"], gear: ["gear", "parts", "truck"], chart: ["chart", "data", "money"],
    truck: ["truck", "parts", "ship"], plane: ["plane", "gear", "parts"], ship: ["ship", "gear", "truck"], data: ["data", "network", "chart"],
    money: ["money", "chart", "policy"], robot: ["robot", "data", "gear"], tank: ["tank", "truck", "gear"], parts: ["parts", "gear", "truck"] };
  const clip = (t, n) => { t = String(t || ""); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
  function wrModel(key, s) {
    const b = WB[key]; if (!b || !b.themes) return null;
    const v2 = b.v2 || {}, gv = {}; (v2.groups || []).forEach(g => gv[g.g] = g);
    let no = 0; const seen = {};
    const groups = b.themes.slice(0, 6).map((t, i) => {
      const g = gv[i + 1] || {}, iv = {}; (g.items || []).forEach(x => iv[x.id] = x);
      const order = (g.items || []).map(x => x.id).filter(id => (t.ids || []).includes(id));
      (t.ids || []).forEach(id => { if (!order.includes(id)) order.push(id); });
      const items = order.filter(id => BYID[id]).map(id => {
        if (!seen[id]) seen[id] = ++no;
        const a = BYID[id], c = SUMS[id] || {}, x = iv[id] || {};
        return { no: seen[id], id, h: x.h || c.h || clip(a.title, 22), d: x.d || (c.p || [])[0] || clip(c.s || a.summary || "", 40),
          s: c.s || a.summary || "", src: a.source || "", date: a.date, url: a.url };
      });
      return { i, col: WR_COL[i % 6], icon: t.icon || "gear", title: g.title || t.cat || t.head, sub: g.sub || t.head, points: t.points || [],
        items, tr: t.tr || "", im: t.im || "", arch: t.arch || null };
    });
    const imps = (v2.imps && v2.imps.length ? v2.imps : (b.recs || [])).slice(0, 4);
    return { key, start: s.start, end: s.end, week: key.replace("-W", "년 ") + "주차", tag: v2.tag || b.core || "", core: b.core || "",
      groups, imps, recs: b.recs || [], flow: b.flow || null, cmp: b.cmp || null, reg: b.reg || null, n: no, total: b.n || s.n, at: v2.at || b.at || "" };
  }
  function wrBanner(icon, col, W = 400, H = 92) {
    const m = WR_MOTIF[icon] || WR_MOTIF.gear, id = "g" + Math.random().toString(36).slice(2, 7);
    const ic = (k, x, y, sz, op) => `<svg x="${x}" y="${y}" width="${sz}" height="${sz}" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-opacity="${op}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${NI[k] || NI.gear}</svg>`;
    let grid = ""; for (let x = 0; x <= W; x += 20) grid += `<path d="M${x} 0V${H}"/>`; for (let y = 0; y <= H; y += 20) grid += `<path d="M0 ${y}H${W}"/>`;
    let dots = ""; for (let k = 0; k < 26; k++) { const x = (k * 97) % W, y = (k * 53) % H; dots += `<circle cx="${x}" cy="${y}" r="${k % 3 ? .9 : 1.6}"/>`; }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice">
      <defs><linearGradient id="${id}a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#081a36"/><stop offset=".55" stop-color="${col}" stop-opacity=".85"/><stop offset="1" stop-color="#0a1f3f"/></linearGradient>
      <radialGradient id="${id}b" cx=".72" cy=".2" r=".6"><stop offset="0" stop-color="#ffffff" stop-opacity=".35"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient></defs>
      <rect width="${W}" height="${H}" fill="url(#${id}a)"/><rect width="${W}" height="${H}" fill="url(#${id}b)"/>
      <g stroke="#9fd8ff" stroke-opacity=".12" stroke-width=".6">${grid}</g>
      <path d="M-20 ${H + 40} Q ${W / 2} ${H - 38} ${W + 20} ${H + 40}" fill="none" stroke="#7fe3ff" stroke-opacity=".55" stroke-width="1.4"/>
      <path d="M-20 ${H + 52} Q ${W / 2} ${H - 26} ${W + 20} ${H + 52}" fill="#ffffff" fill-opacity=".06"/>
      <g fill="#bfeaff" fill-opacity=".55">${dots}</g>
      ${ic(m[1], W * .1, H * .24, H * .54, .55)}${ic(m[0], W * .5 - H * .38, H * .1, H * .76, .95)}${ic(m[2], W * .9 - H * .54, H * .24, H * .54, .6)}
    </svg>`;
  }
  const wrLink = (x, cls, txt) => BYID[x.id] ? `<a href="#" data-nc="${x.id}" class="${cls}">${txt}</a>` : `<a href="${esc(x.url || "#")}" target="_blank" rel="noopener" class="${cls}">${txt}</a>`;
  function wrPrep(M) { M.groups.forEach(g => g.col = WR_COL[g.i % 6]); return M; }
  function wrHTML(M, opt = {}) {
    const ymdDot = d => d.replace(/-/g, ". ").replace(/^(\d{4}). 0?(\d+). 0?(\d+)$/, "$1. $2. $3") + ".";
    const period = `${ymdDot(M.start)} ~ ${M.end.slice(5).replace(/^0?(\d+)-0?(\d+)$/, "$1. $2.")}`;
    return `<div class="wb-wrap"><div class="wr" id="wb-card">
      <div class="wr-head"><div class="wr-badge"><b>LOG</b><span>BRIEF</span></div>
        <div class="wr-tt"><h2>국방 군수·AI 주간 보고서 <em>${esc(M.week)}</em></h2><div class="wr-meta">${esc(period)} <i>|</i> ${M.groups.length}개 주제 · ${M.n}개 기사</div></div>
        <div class="wr-tag"><b>3분 브리핑</b><span>${esc(M.tag)}</span></div></div>
      ${cmpHTML(M.cmp)}
      <div class="wr-grid">${M.groups.map(g => `<div class="wr-g" style="--c:${g.col.c};--l:${g.col.l}">
        <div class="wr-gh"><span class="wr-gn">${g.i + 1}</span><h3>${esc(g.title)}</h3>${streakBadge(M.cmp, g.i)}</div>
        <div class="wr-gs">${esc(g.sub)}</div>
        <div class="wr-ban">${wrBanner(g.icon, g.col.c)}</div>
        <ol class="wr-items">${g.items.slice(0, 4).map(x => `<li>${wrLink(x, "wr-no", x.no)}<div>${wrLink(x, "wr-h", esc(x.h))}<p>${esc(x.d)}</p></div></li>`).join("")}</ol>
        ${g.items.length > 4 ? `<div class="wr-more">외 ${g.items.length - 4}건 · ${g.items.slice(4).map(x => wrLink(x, "", x.no)).join(" ")}</div>` : ""}
        ${g.tr ? `<div class="wr-tr"><b>추이</b>${esc(g.tr)}</div>` : ""}
      </div>`).join("")}</div>
      ${M.imps.length ? `<div class="wr-imp" style="--k:${M.imps.length}"><div class="wr-imp-h">이번 주<br>핵심 시사점</div>${M.imps.map((r, i) => `<div class="wr-ic"><div><span>${i + 1}</span><b>${esc(r.t)}</b></div><p>${esc(r.d)}</p></div>`).join("")}</div>` : ""}
      <div class="wr-foot"><span>자동 수집 기사 ${M.total}건 중 ${M.n}건을 주제별 배치 · AI 정리(${esc(M.at)}) · 번호를 누르면 원문 정보</span><span>군수정보 인텔리전스 · 국방 고위관리자용 1페이지 브리핑</span></div>
    </div><div class="ig-actions"><button class="btn" type="button" id="wb-ppt">PPT 파일로 다운로드</button><button class="btn ghost" type="button" id="wb-save">이미지로 저장(PNG)</button>${opt.extra || ""}<span class="note" id="wb-ppt-msg">1장 요약 + 전주 대비 + 주제별 상세 + 시사점, 파워포인트에서 바로 편집 가능</span></div>${fbHTML("주간보고서:" + M.key, "이번 주 보고서가 동향 파악·보고에 도움이 됐나요?")}</div>`;
  }
  function briefHTML(key, s) { const M = wrModel(key, s); return M ? wrHTML(M, { extra: `<a class="btn ghost" href="#reports/${key}">보고서 게시판</a>` }) : ""; }
  function loadScript(src) { return new Promise((ok, no) => { if (window.PptxGenJS) return ok(); const e = document.createElement("script"); e.src = src; e.onload = ok; e.onerror = no; document.head.appendChild(e); }); }
  function svgToPng(svg, w, h) {
    return new Promise(res => {
      const img = new Image(), cv = document.createElement("canvas"); cv.width = w; cv.height = h;
      img.onload = () => { const x = cv.getContext("2d"); x.drawImage(img, 0, 0, w, h); res(cv.toDataURL("image/jpeg", 0.86)); };
      img.onerror = () => res(null);
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    });
  }
  async function wrPPT(M) {
    const msg = $("#wb-ppt-msg"); if (!M) return; const key = M.key;
    if (msg) msg.textContent = "PPT 만드는 중…";
    try { await loadScript("assets/vendor/pptxgen.bundle.js"); } catch (e) { if (msg) msg.textContent = "PPT 라이브러리를 불러오지 못했습니다."; return; }
    try {
    const P = new PptxGenJS(); P.layout = "LAYOUT_WIDE"; P.author = "군수정보 인텔리전스"; P.title = `국방 군수·AI 주간 보고서 ${M.week}`;
    const F = "맑은 고딕", NAVY = "0B1F3F", hx = c => c.replace("#", "");
    const ban = await Promise.all(M.groups.map(g => svgToPng(wrBanner(g.icon, g.col.c, 800, 184), 800, 184)));
    const banW = await Promise.all(M.groups.map(g => svgToPng(wrBanner(g.icon, g.col.c, 1000, 150), 1000, 150)));
    const period = `${M.start.replace(/-/g, ". ")}. ~ ${M.end.slice(5).replace("-", ". ")}.`;
    // 1) 1장 요약
    let sl = P.addSlide(); sl.background = { color: "F4F7FB" };
    sl.addShape(P.ShapeType.rect, { x: 0, y: 0, w: 13.333, h: 0.86, fill: { color: NAVY } });
    sl.addShape(P.ShapeType.roundRect, { x: 0.22, y: 0.12, w: 0.66, h: 0.62, fill: { color: "16325E" }, line: { color: "3B6CB0", width: 1 }, rectRadius: 0.08 });
    sl.addText([{ text: "LOG", options: { fontSize: 15, bold: true, breakLine: true } }, { text: "BRIEF", options: { fontSize: 7, bold: true } }], { x: 0.22, y: 0.12, w: 0.66, h: 0.62, color: "FFFFFF", fontFace: F, align: "center", valign: "middle", margin: 0 });
    sl.addText(`국방 군수·AI 주간 보고서 ${M.week}`, { x: 1.0, y: 0.08, w: 8.4, h: 0.48, fontSize: 24, bold: true, color: "FFFFFF", fontFace: F, margin: 0 });
    sl.addText(`${period}  |  ${M.groups.length}개 주제 · ${M.n}개 기사`, { x: 1.0, y: 0.54, w: 8.4, h: 0.26, fontSize: 11, color: "D6E2F5", fontFace: F, margin: 0 });
    sl.addText("3분 브리핑", { x: 9.4, y: 0.1, w: 3.75, h: 0.4, fontSize: 18, bold: true, color: "F5C542", fontFace: F, align: "right", margin: 0 });
    sl.addText(M.tag, { x: 8.4, y: 0.5, w: 4.75, h: 0.28, fontSize: 10.5, bold: true, color: "FFFFFF", fontFace: F, align: "right", margin: 0 });
    const CW = 4.18, GX = 0.13, X0 = 0.2, Y0 = 0.98, CH = 2.72;
    M.groups.forEach((g, i) => {
      const x = X0 + (i % 3) * (CW + GX), y = Y0 + Math.floor(i / 3) * (CH + 0.1), c = hx(g.col.c), l = hx(g.col.l);
      const last = i === M.groups.length - 1, CWi = last ? CW + (2 - (i % 3)) * (CW + GX) : CW;
      sl.addShape(P.ShapeType.roundRect, { x, y, w: CWi, h: CH, fill: { color: "FFFFFF" }, line: { color: c, width: 1.25 }, rectRadius: 0.06 });
      sl.addShape(P.ShapeType.rect, { x: x + 0.01, y: y + 0.01, w: CWi - 0.02, h: 0.36, fill: { color: c } });
      sl.addShape(P.ShapeType.ellipse, { x: x + 0.1, y: y + 0.05, w: 0.26, h: 0.26, fill: { color: "FFFFFF" } });
      sl.addText(String(i + 1), { x: x + 0.1, y: y + 0.05, w: 0.26, h: 0.26, fontSize: 11, bold: true, color: c, align: "center", valign: "middle", fontFace: F, margin: 0 });
      const stk = M.cmp && M.cmp.themes && M.cmp.themes[i];
      if (stk) sl.addText(stk.streak > 1 ? `${stk.streak}주 연속` : "신규", { x: x + CWi - 1.0, y: y + 0.07, w: 0.9, h: 0.22, fontSize: 8.5, bold: true, color: c, fill: { color: "FFFFFF" }, align: "center", valign: "middle", fontFace: F, margin: 0 });
      sl.addText(g.title, { x: x + 0.44, y: y + 0.02, w: CWi - 1.5, h: 0.34, fontSize: 14, bold: true, color: "FFFFFF", fontFace: F, valign: "middle", margin: 0, fit: "shrink" });
      sl.addShape(P.ShapeType.rect, { x: x + 0.01, y: y + 0.37, w: CWi - 0.02, h: 0.25, fill: { color: l } });
      sl.addText(g.sub, { x: x + 0.1, y: y + 0.37, w: CWi - 0.2, h: 0.25, fontSize: 9.5, bold: true, color: c, fontFace: F, valign: "middle", margin: 0, fit: "shrink" });
      if (ban[i]) sl.addImage({ data: ban[i], x: x + 0.1, y: y + 0.66, w: CWi - 0.2, h: 0.5, sizing: { type: "cover", w: CWi - 0.2, h: 0.5 } });
      g.items.slice(0, 4).forEach((it, k) => {
        const yy = y + 1.22 + k * 0.365;
        sl.addShape(P.ShapeType.roundRect, { x: x + 0.12, y: yy + 0.03, w: 0.3, h: 0.28, fill: { color: c }, rectRadius: 0.04 });
        sl.addText(String(it.no), { x: x + 0.12, y: yy + 0.03, w: 0.3, h: 0.28, fontSize: 11, bold: true, color: "FFFFFF", align: "center", valign: "middle", fontFace: F, margin: 0 });
        sl.addText(it.h, { x: x + 0.5, y: yy, w: CWi - 0.6, h: 0.2, fontSize: 10.5, bold: true, color: "16233A", fontFace: F, margin: 0, valign: "middle", fit: "shrink" });
        sl.addText(it.d, { x: x + 0.5, y: yy + 0.19, w: CWi - 0.6, h: 0.16, fontSize: 7.5, color: "56657A", fontFace: F, margin: 0, valign: "middle", fit: "shrink" });
        if (k < Math.min(4, g.items.length) - 1) sl.addShape(P.ShapeType.line, { x: x + 0.12, y: yy + 0.36, w: CWi - 0.24, h: 0, line: { color: "E1E7EF", width: 0.6 } });
      });
      if (g.items.length > 4) sl.addText(`외 ${g.items.length - 4}건 (상세 슬라이드 참조)`, { x: x + 0.12, y: y + CH - 0.07 - 0.14, w: CWi - 0.24, h: 0.14, fontSize: 7, color: "8A97A8", align: "right", fontFace: F, margin: 0 });
    });
    const by = 6.62;
    sl.addShape(P.ShapeType.roundRect, { x: 0.2, y: by, w: 12.93, h: 0.66, fill: { color: "FFFFFF" }, line: { color: "1B3B70", width: 1.25 }, rectRadius: 0.06 });
    sl.addShape(P.ShapeType.rect, { x: 0.21, y: by + 0.01, w: 1.85, h: 0.64, fill: { color: NAVY } });
    sl.addText("이번 주\n핵심 시사점", { x: 0.21, y: by + 0.01, w: 1.85, h: 0.64, fontSize: 14, bold: true, color: "FFFFFF", fontFace: F, align: "center", valign: "middle", margin: 0 });
    const IW = (12.93 - 1.95) / Math.max(1, M.imps.length);
    M.imps.forEach((r, i) => {
      const x = 2.15 + i * IW;
      sl.addShape(P.ShapeType.ellipse, { x, y: by + 0.08, w: 0.26, h: 0.26, fill: { color: "1F4FA3" } });
      sl.addText(String(i + 1), { x, y: by + 0.08, w: 0.26, h: 0.26, fontSize: 10, bold: true, color: "FFFFFF", align: "center", valign: "middle", fontFace: F, margin: 0 });
      sl.addText(r.t, { x: x + 0.32, y: by + 0.06, w: IW - 0.4, h: 0.3, fontSize: 12, bold: true, color: "16233A", fontFace: F, margin: 0, valign: "middle", fit: "shrink" });
      sl.addText(r.d, { x, y: by + 0.37, w: IW - 0.1, h: 0.24, fontSize: 8.5, color: "56657A", fontFace: F, margin: 0, valign: "middle", fit: "shrink" });
    });
    sl.addText(`자동 수집 기사 ${M.total}건 중 ${M.n}건 주제별 배치 · AI 정리(${M.at})`, { x: 0.2, y: 7.3, w: 7, h: 0.16, fontSize: 7, color: "7A8799", fontFace: F, margin: 0 });
    sl.addText("군수정보 인텔리전스 · 국방 고위관리자용 1페이지 브리핑", { x: 6.2, y: 7.3, w: 6.93, h: 0.16, fontSize: 7, color: "7A8799", fontFace: F, align: "right", margin: 0 });
    // 1-1) 전주 대비 비교
    if (M.cmp) {
      const c = M.cmp, sc = P.addSlide(); sc.background = { color: "FFFFFF" };
      sc.addShape(P.ShapeType.rect, { x: 0, y: 0, w: 13.333, h: 0.78, fill: { color: NAVY } });
      sc.addText("전주 대비 비교", { x: 0.35, y: 0.1, w: 8, h: 0.58, fontSize: 24, bold: true, color: "FFFFFF", fontFace: F, valign: "middle", margin: 0 });
      sc.addText(`${M.week} vs ${c.prev_label || c.prev}`, { x: 7.3, y: 0.1, w: 5.75, h: 0.58, fontSize: 11, color: "FFFFFF", fontFace: F, align: "right", valign: "middle", margin: 0 });
      const pct = c.pct == null ? "" : ` (${c.pct >= 0 ? "▲" : "▼"}${Math.abs(c.pct)}%)`;
      sc.addText([{ text: `${c.n}건`, options: { fontSize: 40, bold: true, color: "1F4FA3" } }, { text: `   전주 ${c.pn}건${pct}`, options: { fontSize: 16, color: "44546A" } }], { x: 0.35, y: 0.95, w: 8, h: 0.75, fontFace: F, margin: 0, valign: "middle" });
      const tb = (title, arr, nm, x) => {
        const rows = [[title, "이번 주", "전주", "증감"].map(t => ({ text: t, options: { bold: true, color: "FFFFFF", fill: { color: "1B3B70" }, fontSize: 10.5, fontFace: F, align: "center" } }))];
        arr.filter(v => v.now || v.prev).forEach(v => rows.push([{ text: nm[v.k] || v.k, options: { fontSize: 10.5, fontFace: F, bold: true } }, { text: String(v.now), options: { fontSize: 10.5, fontFace: F, align: "center" } }, { text: String(v.prev), options: { fontSize: 10.5, fontFace: F, align: "center", color: "6B7A8C" } },
          { text: v.d > 0 ? `▲${v.d}` : v.d < 0 ? `▼${-v.d}` : "–", options: { fontSize: 10.5, fontFace: F, align: "center", bold: true, color: v.d > 0 ? "C0453A" : v.d < 0 ? "1D4ED8" : "6B7A8C" } }]));
        sc.addTable(rows, { x, y: 1.85, w: 4.1, colW: [1.7, 0.8, 0.8, 0.8], border: { type: "solid", color: "DCE3EC", pt: 0.6 }, valign: "middle", margin: 0.04 });
      };
      tb("지역", c.regions, RGN, 0.35); tb("분야", c.domains, DMN, 4.6); tb("유형", c.kinds, KDN, 8.85);
      const kwl = [];
      if (c.new_kw.length) kwl.push({ text: "새로 등장  ", options: { bold: true, color: "0F7A5C" } }, { text: c.new_kw.join(", "), options: { breakLine: true } });
      if (c.up_kw.length) kwl.push({ text: "증가  ", options: { bold: true, color: "C0453A" } }, { text: c.up_kw.map(x => `${x[0]}(+${x[1]})`).join(", "), options: { breakLine: true } });
      if (c.down_kw.length) kwl.push({ text: "감소  ", options: { bold: true, color: "1D4ED8" } }, { text: c.down_kw.map(x => `${x[0]}(−${x[1]})`).join(", "), options: { breakLine: true } });
      sc.addText("키워드 변화", { x: 0.35, y: 4.0, w: 6, h: 0.3, fontSize: 12, bold: true, color: "16233A", fontFace: F, margin: 0 });
      sc.addText(kwl.length ? kwl : [{ text: "큰 변화 없음" }], { x: 0.35, y: 4.35, w: 6.1, h: 1.6, fontSize: 11, color: "1F2937", fontFace: F, margin: 0, valign: "top", paraSpaceAfter: 4 });
      sc.addText("주제 연속성", { x: 6.85, y: 4.0, w: 6, h: 0.3, fontSize: 12, bold: true, color: "16233A", fontFace: F, margin: 0 });
      sc.addText(M.groups.map((g, i) => { const t = (c.themes || [])[i] || {}; return [{ text: `${i + 1}. ${g.title}  `, options: { bold: true, color: hx(g.col.c) } }, { text: t.streak > 1 ? `${t.streak}주 연속 (직전: ${t.prev || "-"})` : "신규 주제", options: { breakLine: true, color: t.streak > 1 ? "1F2937" : "0F7A5C" } }]; }).flat(),
        { x: 6.85, y: 4.35, w: 6.1, h: 2.2, fontSize: 11, color: "1F2937", fontFace: F, margin: 0, valign: "top", paraSpaceAfter: 3 });
      if (M.flow && M.flow.ov) sc.addText([{ text: "흐름 요약  ", options: { bold: true, color: "0B7A70" } }, { text: M.flow.ov }], { x: 0.35, y: 6.15, w: 12.6, h: 1.0, fontSize: 11, color: "1F2937", fontFace: F, margin: 0, valign: "top", fit: "shrink" });
    }
    // 2) 주제별 상세 (기사 8건씩 나눠 슬라이드)
    M.groups.forEach((g, i) => {
      const c = hx(g.col.c), l = hx(g.col.l);
      const hasArch = !!(g.tr || g.im || (g.arch && (g.arch.l || []).length));
      const per = 8, pages = Math.max(1, Math.ceil(g.items.length / per));
      for (let pg = 0; pg < pages; pg++) {
        const s2 = P.addSlide(); s2.background = { color: "FFFFFF" };
        s2.addShape(P.ShapeType.rect, { x: 0, y: 0, w: 13.333, h: 0.78, fill: { color: c } });
        s2.addShape(P.ShapeType.ellipse, { x: 0.3, y: 0.14, w: 0.5, h: 0.5, fill: { color: "FFFFFF" } });
        s2.addText(`${i + 1}`, { x: 0.3, y: 0.14, w: 0.5, h: 0.5, fontSize: 20, bold: true, color: c, align: "center", valign: "middle", fontFace: F, margin: 0 });
        s2.addText(g.title + (pages > 1 ? `  (${pg + 1}/${pages})` : ""), { x: 0.95, y: 0.1, w: 8.5, h: 0.58, fontSize: 24, bold: true, color: "FFFFFF", fontFace: F, valign: "middle", margin: 0 });
        s2.addText(M.week + " · 주제 상세", { x: 9.3, y: 0.1, w: 3.75, h: 0.58, fontSize: 11, color: "FFFFFF", fontFace: F, align: "right", valign: "middle", margin: 0 });
        s2.addShape(P.ShapeType.rect, { x: 0, y: 0.78, w: 13.333, h: 0.42, fill: { color: l } });
        s2.addText(g.sub + (g.points.length ? "  —  " + g.points.join(" · ") : ""), { x: 0.35, y: 0.78, w: 12.6, h: 0.42, fontSize: 12.5, bold: true, color: c, fontFace: F, valign: "middle", margin: 0, fit: "shrink" });
        if (banW[i]) s2.addImage({ data: banW[i], x: 0.35, y: 1.3, w: 12.63, h: 0.75 });
        const hdr = ["No", "헤드라인", "요약", "출처 · 일자"].map(t => ({ text: t, options: { bold: true, color: "FFFFFF", fill: { color: c }, fontSize: 10, fontFace: F, align: "center" } }));
        const rows = [hdr];
        g.items.slice(pg * per, pg * per + per).forEach(it => rows.push([
          { text: String(it.no), options: { bold: true, color: c, align: "center", fontSize: 11, fontFace: F } },
          it.url ? { text: it.h, options: { bold: true, fontSize: 10.5, color: "16233A", fontFace: F, hyperlink: { url: it.url } } } : { text: it.h, options: { bold: true, fontSize: 10.5, color: "16233A", fontFace: F } },
          { text: clip(it.s, 140) || "-", options: { fontSize: 9, color: "3E4B5E", fontFace: F } },
          { text: `${clip(it.src, 26) || "-"}\n${it.date}`, options: { fontSize: 8.5, color: "6B7A8C", fontFace: F } }]));
        s2.addTable(rows, { x: 0.35, y: 2.15, w: 12.63, colW: [0.55, 3.0, 7.0, 2.08], border: { type: "solid", color: "DCE3EC", pt: 0.6 }, valign: "middle", margin: 0.04 });
        if (hasArch && pg === pages - 1) {
          const ay = 6.2;
          s2.addShape(P.ShapeType.roundRect, { x: 0.35, y: ay, w: 12.63, h: 1.1, fill: { color: "F6F9FC" }, line: { color: "CBD8E4", width: 0.8 }, rectRadius: 0.05 });
          s2.addText("아카이브 연계 추이", { x: 0.5, y: ay + 0.06, w: 3, h: 0.26, fontSize: 10.5, bold: true, color: "0B7A70", fontFace: F, margin: 0 });
          const chain = ((g.arch && g.arch.l) || []).slice(-4).map(x => `${x.nl ? `제${x.nl}호` : x.d.slice(2, 7).replace("-", ".")} ${clip(x.t, 22)}`).join("  →  ");
          s2.addText(chain ? chain + "  →  금주" : "아카이브 최초 등장 주제", { x: 0.5, y: ay + 0.32, w: 12.3, h: 0.24, fontSize: 8.5, color: "44546A", fontFace: F, margin: 0, fit: "shrink" });
          s2.addText([{ text: "추이  ", options: { bold: true, color: "0B7A70" } }, { text: g.tr || "—" }], { x: 0.5, y: ay + 0.58, w: 12.3, h: 0.22, fontSize: 9.5, color: "1F2937", fontFace: F, margin: 0 });
          s2.addText([{ text: "우리 군 시사점  ", options: { bold: true, color: "1D4ED8" } }, { text: g.im || "—" }], { x: 0.5, y: ay + 0.82, w: 12.3, h: 0.22, fontSize: 9.5, color: "1F2937", fontFace: F, margin: 0 });
        }
      }
    });
    // 2-1) 주간 흐름 분석·기술/과제 연계
    if (M.flow && M.flow.ov) {
      await getKB();
      const f = M.flow, sf = P.addSlide(); sf.background = { color: "FFFFFF" };
      sf.addShape(P.ShapeType.rect, { x: 0, y: 0, w: 13.333, h: 0.78, fill: { color: NAVY } });
      sf.addText("주간 흐름 분석 · 기술·과제 연계", { x: 0.35, y: 0.1, w: 10, h: 0.58, fontSize: 24, bold: true, color: "FFFFFF", fontFace: F, valign: "middle", margin: 0 });
      sf.addText(M.week, { x: 9.3, y: 0.1, w: 3.75, h: 0.58, fontSize: 11, color: "FFFFFF", fontFace: F, align: "right", valign: "middle", margin: 0 });
      sf.addText(f.ov, { x: 0.35, y: 0.95, w: 12.6, h: 0.8, fontSize: 13, color: "1F2937", fontFace: F, margin: 0, valign: "top", fit: "shrink" });
      const DC = { 확대: "C0453A", 지속: "1B6AA0", 전환: "6A3FB0", 신규: "0F7A5C" };
      (f.flows || []).forEach((x, i) => {
        const xx = 0.35 + i * 4.24, c = DC[x.dir] || "475569";
        sf.addShape(P.ShapeType.roundRect, { x: xx, y: 1.85, w: 4.1, h: 1.55, fill: { color: "F6F9FC" }, line: { color: c, width: 1.25 }, rectRadius: 0.06 });
        sf.addText(`${i + 1}  ${x.t}`, { x: xx + 0.15, y: 1.92, w: 3.0, h: 0.4, fontSize: 14, bold: true, color: c, fontFace: F, margin: 0, valign: "middle" });
        sf.addText(x.dir || "", { x: xx + 3.1, y: 1.97, w: 0.85, h: 0.3, fontSize: 10, bold: true, color: "FFFFFF", fill: { color: c }, align: "center", valign: "middle", fontFace: F, margin: 0 });
        sf.addText(x.d, { x: xx + 0.15, y: 2.35, w: 3.8, h: 0.98, fontSize: 10.5, color: "3E4B5E", fontFace: F, margin: 0, valign: "top", fit: "shrink" });
      });
      const kb = (f.tech || []).concat(f.tasks || []).filter(x => KBMAP[x.id]);
      if (kb.length) {
        sf.addText("기술·과제 연계 (’26-’40 국방기술기획서 · ’25~’34 국방전력지원체계 소요기획서)", { x: 0.35, y: 3.55, w: 12.6, h: 0.32, fontSize: 12, bold: true, color: "0B7A70", fontFace: F, margin: 0 });
        const rows = [["구분", "항목", "이번 주 연계성"].map(t => ({ text: t, options: { bold: true, color: "FFFFFF", fill: { color: "0B7A70" }, fontSize: 10, fontFace: F, align: "center" } }))];
        kb.slice(0, 6).forEach(x => { const e = KBMAP[x.id]; rows.push([
          { text: `${e.lab}\n${e.path}`, options: { fontSize: 8.5, color: "44546A", fontFace: F } },
          { text: `${e.name}${e.meta ? "\n" + e.meta : ""}`, options: { fontSize: 10, bold: true, color: "16233A", fontFace: F } },
          { text: x.why || "", options: { fontSize: 10, color: "1F2937", fontFace: F } }]); });
        sf.addTable(rows, { x: 0.35, y: 3.92, w: 12.6, colW: [2.6, 4.6, 5.4], border: { type: "solid", color: "DCE3EC", pt: 0.6 }, valign: "middle", margin: 0.05 });
      }
    }
    // 2-2) 국가별 주간 주요내용
    if (M.reg) {
      const sr = P.addSlide(); sr.background = { color: "F4F7FB" };
      sr.addShape(P.ShapeType.rect, { x: 0, y: 0, w: 13.333, h: 0.78, fill: { color: NAVY } });
      sr.addText("국가별 주간 주요내용", { x: 0.35, y: 0.1, w: 9, h: 0.58, fontSize: 24, bold: true, color: "FFFFFF", fontFace: F, valign: "middle", margin: 0 });
      sr.addText(M.week, { x: 9.3, y: 0.1, w: 3.75, h: 0.58, fontSize: 11, color: "FFFFFF", fontFace: F, align: "right", valign: "middle", margin: 0 });
      const RC = { us: "1F4FA3", eu: "6A3FB0", kr: "0B7A70", etc: "A26A0C" }, txt = (M.flow && M.flow.regions) || {};
      ["us", "eu", "kr", "etc"].forEach((r, i) => {
        const v = M.reg[r] || { n: 0, d: 0 }, it = regItems(v).slice(0, 3), x = 0.35 + (i % 2) * 6.38, y = 0.98 + Math.floor(i / 2) * 3.2;
        sr.addShape(P.ShapeType.roundRect, { x, y, w: 6.25, h: 3.05, fill: { color: "FFFFFF" }, line: { color: RC[r], width: 1.25 }, rectRadius: 0.06 });
        sr.addShape(P.ShapeType.rect, { x: x + 0.01, y: y + 0.01, w: 6.23, h: 0.5, fill: { color: RC[r] } });
        sr.addText(`${RFLAG[r][1]}   ${v.n}건 (전주 대비 ${v.d > 0 ? "+" : ""}${v.d})`, { x: x + 0.2, y: y + 0.01, w: 5.9, h: 0.5, fontSize: 15, bold: true, color: "FFFFFF", fontFace: F, valign: "middle", margin: 0 });
        sr.addText(txt[r] || (v.n ? "" : "이번 주 수집 기사 없음"), { x: x + 0.2, y: y + 0.6, w: 5.85, h: 1.05, fontSize: 11.5, color: "1F2937", fontFace: F, margin: 0, valign: "top", fit: "shrink" });
        if (it.length) sr.addText(it.map(a => ({ text: `• ${a.h}`, options: { breakLine: true, hyperlink: a.url ? { url: a.url } : undefined } })), { x: x + 0.2, y: y + (txt[r] ? 1.7 : 0.65), w: 5.85, h: txt[r] ? 1.25 : 2.3, fontSize: 10.5, color: "16233A", fontFace: F, margin: 0, valign: "top", paraSpaceAfter: 3, fit: "shrink" });
      });
    }
    // 3) 시사점·제언
    const s3 = P.addSlide(); s3.background = { color: "F4F7FB" };
    s3.addShape(P.ShapeType.rect, { x: 0, y: 0, w: 13.333, h: 0.78, fill: { color: NAVY } });
    s3.addText("이번 주 핵심 시사점 · 우리 군 의사결정 과제", { x: 0.35, y: 0.1, w: 10, h: 0.58, fontSize: 24, bold: true, color: "FFFFFF", fontFace: F, valign: "middle", margin: 0 });
    s3.addText(M.tag, { x: 0.35, y: 0.95, w: 12.6, h: 0.45, fontSize: 16, bold: true, color: "1F4FA3", fontFace: F, margin: 0 });
    M.imps.forEach((r, i) => {
      const x = 0.35 + (i % 2) * 6.38, y = 1.55 + Math.floor(i / 2) * 1.35;
      s3.addShape(P.ShapeType.roundRect, { x, y, w: 6.25, h: 1.2, fill: { color: "FFFFFF" }, line: { color: "C9D6E6", width: 1 }, rectRadius: 0.06 });
      s3.addText(String(i + 1), { x: x + 0.2, y: y + 0.3, w: 0.6, h: 0.6, fontSize: 22, bold: true, color: "FFFFFF", fill: { color: "1F4FA3" }, align: "center", valign: "middle", fontFace: F, margin: 0, shape: P.ShapeType.ellipse });
      s3.addText(r.t, { x: x + 1.0, y: y + 0.18, w: 5.1, h: 0.42, fontSize: 16, bold: true, color: "16233A", fontFace: F, margin: 0, valign: "middle" });
      s3.addText(r.d, { x: x + 1.0, y: y + 0.6, w: 5.1, h: 0.45, fontSize: 11.5, color: "44546A", fontFace: F, margin: 0, valign: "top" });
    });
    const tr = M.groups.filter(g => g.im).map(g => [{ text: g.title + "  ", options: { bold: true, color: hx(g.col.c) } }, { text: g.im, options: { breakLine: true } }]).flat();
    if (tr.length) {
      s3.addText("주제별 우리 군 시사점 (아카이브 연계 기반)", { x: 0.35, y: 4.35, w: 12.6, h: 0.32, fontSize: 12, bold: true, color: "0B7A70", fontFace: F, margin: 0 });
      s3.addText(tr, { x: 0.35, y: 4.7, w: 12.6, h: 2.3, fontSize: 11, color: "1F2937", fontFace: F, margin: 0, valign: "top", paraSpaceAfter: 4, fit: "shrink" });
    }
    s3.addText(`출처: 군수정보 인텔리전스 자동 수집 기사 · ${period} · AI 정리(${M.at}) · 기사 원문 링크는 상세 슬라이드의 헤드라인에 연결`, { x: 0.35, y: 7.15, w: 12.6, h: 0.2, fontSize: 8, color: "7A8799", fontFace: F, margin: 0 });
    await P.writeFile({ fileName: `군수AI_주간보고서_${key}.pptx` });
    if (msg) msg.textContent = `다운로드 완료 · 군수AI_주간보고서_${key}.pptx`;
    } catch (e) { console.error(e); if (msg) msg.textContent = "PPT 생성 중 오류: " + e.message; }
  }

  // ---------- ARCHIVE LINKAGE (아카이브 연계) ----------
  const ym = d => (d || "").slice(2, 7).replace("-", ".");
  const ymd = d => (d || "").slice(2).replace(/-/g, ".");
  const lbl = x => x.nl ? `제${x.nl}호` : (x.s || "").split(" · ")[0];
  function archMini(id) {
    const v = ALINK[id]; if (!v) return "";
    if (!v.n) return v.first ? `<div class="arch-mini new"><span class="arch-new">아카이브 최초 등장</span><span>${v.terms.slice(0, 3).map(esc).join(" · ")}</span></div>` : "";
    return `<div class="arch-mini"><span class="arch-ic"></span><b>아카이브 연계 ${v.n}건</b><span>${ym(v.since)} 첫 등장</span><span class="arch-terms">${(v.terms || []).map(esc).join(" · ")}</span><a href="#" data-arch="${id}">흐름 보기</a></div>`;
  }
  function archChip(id) {
    const v = ALINK[id]; if (!v || (!v.n && !v.first)) return "";
    return v.n ? `<span class="nc-arch" title="아카이브 연계: ${esc((v.terms || []).join(", "))}">연계 ${v.n} · ${ym(v.since)}~</span>` : `<span class="nc-arch new">최초 등장</span>`;
  }
  document.addEventListener("click", e => { const x = e.target.closest("[data-arch]"); if (x) { e.preventDefault(); openDrawer(x.dataset.arch); setTimeout(() => $("#d-arch")?.scrollIntoView({ block: "start", behavior: "smooth" }), 60); } });
  function archTimeline(list, nowLabel, gap) {
    return `<ol class="arch-tl">${list.map((x, i) => `${gap && i === 2 ? `<li class="gap"><span class="arch-d">⋯</span><span class="note">중간 ${gap}건 생략</span></li>` : ""}<li><span class="arch-d">${esc(ymd(x.d))}</span><span class="arch-lb${x.nl ? " nl" : ""}">${esc(lbl(x))}</span>
      ${x.id && BYID[x.id] ? `<a href="#" data-nc="${x.id}">${esc(x.t)}</a>` : `<a href="${esc(x.u || "#")}" target="_blank" rel="noopener">${esc(x.t)}</a>`}
      ${(x.k || []).length ? `<span class="arch-k">${x.k.map(esc).join(" · ")}</span>` : ""}</li>`).join("")}
      <li class="now"><span class="arch-d">${esc(nowLabel[0])}</span><span class="arch-lb now">${esc(nowLabel[1])}</span><b>${esc(nowLabel[2])}</b></li></ol>`;
  }
  function archHTML(id) {
    const v = ALINK[id], a = BYID[id]; if (!v || !a) return "";
    if (!v.n) return v.first ? `<div id="d-arch" class="arch-box"><h3>아카이브 연계 추이 <span class="arch-new">아카이브 최초 등장 주제</span></h3><p class="note">핵심 개념(${v.terms.map(esc).join(" · ")})을 공유하는 과거 기사가 수집 DB와 국방 AI 뉴스레터 아카이브(제1호~)에 아직 없습니다. 앞으로 같은 개념의 기사가 쌓이면 여기서 흐름으로 이어집니다.</p></div>` : "";
    const span = Math.max(1, Math.round((new Date(a.date) - new Date(v.since)) / 864e5 / 30));
    return `<div id="d-arch" class="arch-box"><h3>아카이브 연계 추이 <span class="note">(온톨로지 기반 직접 연결 기사)</span></h3>
      <div class="arch-sum"><b>${ym(v.since)} 첫 등장 → 관련 ${v.n}건 누적</b> · 약 ${span}개월 흐름 · 핵심 개념 ${(v.terms || []).map(t => `<a href="#archive/${encodeURIComponent(t)}" class="arch-term">${esc(t)}</a>`).join("")}</div>
      ${archTimeline(v.l || [], [ymd(a.date), "이 기사", SUMS[id]?.h || a.title])}
      <p class="note">같은 기관·기업·사업·체계·정책 개념을 공유하는 과거 기사를 연결도(희소 개념일수록 가중) 순으로 고른 뒤 날짜순으로 보여 줍니다. ‘제N호’는 국방 AI(AI+IT) 뉴스레터 아카이브 기사입니다.</p></div>`;
  }
  function wbArch(t) {
    const ch = t.arch; if (!ch) return "";
    if (!(ch.l || []).length) return `<div class="wb-arch"><span class="wb-arch-new">아카이브 최초 등장 주제</span></div>`;
    const steps = ch.l.length > 4 ? [ch.l[0], ...ch.l.slice(-3)] : ch.l;
    return `<div class="wb-arch"><div class="wb-arch-h">아카이브 연계 추이 <em>· 관련 ${ch.n}건, ${ym(ch.since)}~</em></div>
      <ol class="wb-arch-tl">${steps.map(x => `<li title="${esc(x.t)}"><i>${esc(x.nl ? `제${x.nl}호` : ymd(x.d).slice(0, 5))}</i><span>${esc(x.t)}</span></li>`).join("")}<li class="now"><i>금주</i><span>${esc(t.head || "")}</span></li></ol>
      ${t.tr ? `<div class="wb-arch-tr"><b>추이</b>${esc(t.tr)}</div>` : `<div class="wb-arch-tr"><b>개념</b>${(ch.terms || []).map(esc).join(" · ")}</div>`}
      ${t.im ? `<div class="wb-arch-im"><b>우리 군 시사점</b>${esc(t.im)}</div>` : ""}</div>`;
  }
  const arcState = { t: null, iss: 6 };


  // ---------- 사용법 영상(튜토리얼) ----------
  const TUT = [["0:00", 0, "소개", "사이트 이름과 한 줄 소개"], ["0:14", 14.2, "배경 및 목적", "왜 만들었는지 — 흩어진 정보를 모아 흐름과 기술·과제 연계를 판단"],
    ["0:36", 36.5, "작동 방식", "하루 2회 자동 수집 → 분류 → AI 분석 → 보고서"], ["1:03", 63.1, "첫 화면", "지역별 동향, 일자별 요약과 착안점", "#home"],
    ["1:15", 75.2, "주간 보고서", "3분 브리핑, PPT 다운로드, 주간 흐름 분석", "#weekly"], ["1:36", 95.8, "지역·분야", "미국·유럽·한국·그 외, 분야·무기체계 세부", "#us"],
    ["1:48", 107.8, "기사 상세", "AI 요약, 기술·과제 연계, 아카이브 연계 추이"], ["2:16", 136.3, "아카이브·국방기술 연계", "개념별 누적 흐름, 세부기술·과제 검색", "#archive"],
    ["2:33", 152.9, "게시판·데이터", "주간 보고서 누적, GitHub·구글 드라이브 저장, 모니터링 소스", "#reports"], ["2:52", 171.7, "활용 방법", "매일 아침 → 주말 보고 → 과제·연구 준비"]];
  function rTutorial() {
    const sec = $("#v-tutorial");
    sec.innerHTML = `<div class="vhead"><div class="eyebrow">00 · Tutorial</div><h1>사용법 영상</h1>
      <p class="lede">사이트를 만든 목적과 활용 방법, 주요 화면을 3분 15초로 소개합니다. 자막이 함께 나오며, 오른쪽 장면 목록을 누르면 그 부분으로 바로 이동합니다.</p></div>
      <div class="tut"><div class="tut-v"><video id="tut-video" controls preload="metadata" playsinline poster="assets/video/intro-poster.jpg"><source src="assets/video/intro.mp4" type="video/mp4">이 브라우저는 영상 재생을 지원하지 않습니다. <a href="assets/video/intro.mp4">영상 파일 내려받기</a></video>
        <div class="tut-act"><a class="btn ghost sm" href="assets/video/intro.mp4" download="군수정보인텔리전스_사용법.mp4">영상 내려받기(MP4)</a><span class="note">1080p · 한국어 내레이션·자막</span></div></div>
      <ol class="tut-ch" id="tut-ch">${TUT.map(([t, s, h, d, go], i) => `<li data-s="${s}"><button type="button"><span class="mono">${t}</span><b>${esc(h)}</b><span class="note">${esc(d)}</span></button>${go ? `<a href="${go}" class="tut-go">화면 열기 →</a>` : ""}</li>`).join("")}</ol></div>
      <div class="tut2">${[["explain-lis","설명 영상 ① LIS와 군수지원체계","1분 34초 · 무기가 ‘싸울 수 있게’ 만드는 군수지원체계와, 그 정보 신경망인 국방군수통합정보체계(DELIIS)를 쉽게 설명합니다."],
        ["scenario-2036","설명 영상 ② 2036 전투비행단의 새벽","2분 28초 · 실사 영화형 시나리오. 수집 기사·국방 기획문서·통계를 종합해, 10년 뒤 전투기 한 대의 고장을 AI 군수정보체계가 미리 막는 하루를 그리고 정리합니다(전망 시나리오)."]].map(([f, h, d]) => `<div class="panel tut2-c"><video controls preload="none" playsinline poster="assets/video/${f}-poster.jpg"><source src="assets/video/${f}.mp4" type="video/mp4"></video>
        <h3>${esc(h)}</h3><p class="note">${esc(d)}</p><a class="btn ghost sm" href="assets/video/${f}.mp4" download="${esc(h)}.mp4">영상 내려받기(MP4)</a></div>`).join("")}</div>
      <div class="panel prose"><h2>처음 쓰는 분을 위한 3단계</h2>
        <p><b>① 매일 아침</b> — <a href="#home">첫 화면</a>의 ‘일자별 뉴스 요약’과 착안점으로 전날 소식을 확인합니다.</p>
        <p><b>② 매주 말</b> — <a href="#weekly">주간 정리</a>에서 3분 브리핑·전주 대비·주간 흐름을 보고, ‘PPT 파일로 다운로드’로 보고에 씁니다. 지난 보고서는 <a href="#reports">보고서 게시판</a>에 쌓입니다.</p>
        <p><b>③ 과제·연구 준비</b> — <a href="#kb">국방기술 연계</a>에서 세부기술·과제를 검색하고, <a href="#archive">아카이브 연계</a>에서 관련 흐름을 찾습니다. 지역 화면의 ‘무기체계 세부’ 탭으로 항공기·함정·전차 등만 골라 볼 수 있습니다.</p></div>`;
    const v = $("#tut-video"), ch = $("#tut-ch");
    ch.onclick = e => { const li = e.target.closest("li"); if (!li || e.target.closest(".tut-go")) return; const go = () => { v.currentTime = +li.dataset.s; v.play().catch(() => {}); }; if (v.readyState >= 1) go(); else { v.addEventListener("loadedmetadata", go, { once: true }); v.load(); } };
    v.ontimeupdate = () => { const t = v.currentTime; let k = 0; TUT.forEach((x, i) => { if (t >= x[1]) k = i; }); ch.querySelectorAll("li").forEach((li, i) => li.classList.toggle("on", i === k)); };
  }
  // ---------- 출처·분류 신뢰도 ----------
  const TIER = { A: ["공식 기관", "정부·군·조달·감사 기관이 직접 낸 자료"], B: ["전문 매체", "국방·정부 IT 전문지, 싱크탱크, 뉴스레터"], C: ["일반 언론", "일반 언론·검색 수집 기사(사실 확인 권장)"] };
  function confBadges(a, long) {
    const c = a.conf; if (!c) return "";
    const t = TIER[c.src] || TIER.C;
    const why = `지역 판단 점수차 ${c.r} · 분야 근거 키워드 ${c.dh}개 · 관련도 ${c.rel}/10`;
    return `<span class="cf-s cf-${c.src}" title="출처 신뢰도 ${c.src}: ${t[1]}">출처 ${c.src}·${t[0]}</span><span class="cf-c cf-${c.lv}" title="분류 신뢰도 ${c.lv}: ${why}">분류 ${c.lv}</span>${long ? `<span class="note cf-why">${esc(why)}</span>` : ""}`;
  }
  // ---------- 전주 대비 비교 ----------
  const RGN = { us: "미국", eu: "유럽", kr: "한국", etc: "그 외" }, DMN = { lis: "군수통합정보체계", wpn: "무기체계", fcst: "소요예측" }, KDN = { contract: "사업·계약", policy: "정책·보고서", news: "뉴스" };
  const arrow = d => d > 0 ? `<em class="up">▲${d}</em>` : d < 0 ? `<em class="dn">▼${-d}</em>` : `<em class="eq">–</em>`;
  function cmpHTML(c) {
    if (!c) return "";
    const row = (lab, arr, nm) => `<div class="cm-r"><b>${lab}</b>${arr.filter(x => x.now || x.prev).map(x => `<span>${esc(nm[x.k] || x.k)} ${x.now}${arrow(x.d)}</span>`).join("")}</div>`;
    return `<div class="wr-cmp"><div class="cm-h">전주 대비<small>${esc(c.prev_label || c.prev)}</small></div>
      <div class="cm-n"><b>${c.n}</b>건 <span>(전주 ${c.pn}건 ${c.pct == null ? "" : (c.pct >= 0 ? "▲" : "▼") + Math.abs(c.pct) + "%"})</span></div>
      <div class="cm-b">${row("지역", c.regions, RGN)}${row("분야", c.domains, DMN)}${row("유형", c.kinds, KDN)}
        <div class="cm-r"><b>키워드</b>${c.new_kw.length ? `<span class="nw">새로 등장: ${c.new_kw.map(esc).join(", ")}</span>` : ""}${c.up_kw.length ? `<span class="up">증가: ${c.up_kw.map(x => `${esc(x[0])}(+${x[1]})`).join(", ")}</span>` : ""}${c.down_kw.length ? `<span class="dn">감소: ${c.down_kw.map(x => `${esc(x[0])}(−${x[1]})`).join(", ")}</span>` : ""}</div></div></div>`;
  }
  const streakBadge = (c, i) => { const t = c && c.themes && c.themes[i]; if (!t) return ""; return t.streak > 1 ? `<span class="wr-st" title="직전 주 '${esc(t.prev || "")}' 주제에서 이어짐">${t.streak}주 연속</span>` : `<span class="wr-st nw">신규</span>`; };

  // ---------- 사용성 측정 및 피드백 ----------
  const UXK = "lis-ux-v1";
  const uxLoad = () => { try { return JSON.parse(localStorage.getItem(UXK) || "{}"); } catch (e) { return {}; } };
  const uxSave = v => { try { localStorage.setItem(UXK, JSON.stringify(v)); } catch (e) {} };
  const UX_TASKS = [
    { id: "find", t: "필요한 기사 찾기", goal: 120, unit: "초", d: "‘DLA(미 국방군수국)의 AI 활용’과 관련된 최근 기사 1건을 찾아 상세 화면을 여세요.", hint: "기사 검색·지역 화면·국방기술 연계 어느 것을 써도 됩니다." },
    { id: "trend", t: "주간 핵심 동향 파악", goal: 180, unit: "초", d: "이번 주 주간 보고서를 보고 핵심 흐름 3가지를 말할 수 있을 때까지 읽으세요.", hint: "주간 정리 → 3분 브리핑·전주 대비·주간 흐름 분석" },
    { id: "report", t: "보고서 작성·수정", goal: null, unit: "분", d: "주간 보고서 PPT를 내려받아 상사 보고용으로 1장 요약을 고치세요. 끝나면 기존 방식으로 했을 때 걸렸을 시간도 적어 주세요.", hint: "기존 대비 50% 절감이 목표" },
    { id: "link", t: "기술·과제 연계 확인", goal: 120, unit: "초", d: "‘예지정비(PHM, CBM+)’ 세부기술과 연결된 기사를 1건 찾으세요.", hint: "국방기술 연계 화면" },
    { id: "src", t: "출처 신뢰도 판단", goal: 60, unit: "초", d: "아무 기사나 열어 출처 등급과 분류 신뢰도를 확인하고, 사실 확인이 더 필요한지 판단하세요.", hint: "기사 카드·상세의 ‘출처’·‘분류’ 표시" },
  ];
  let uxTimer = null;
  function fbHTML(target, label) {
    const v = uxLoad().fb?.[target];
    return `<div class="fb" data-fb="${esc(target)}"><span>${esc(label || "이 내용이 업무에 도움이 됐나요?")}</span>
      <button type="button" class="fb-b${v?.v === 1 ? " on" : ""}" data-v="1">👍 도움 됨</button><button type="button" class="fb-b${v?.v === -1 ? " on" : ""}" data-v="-1">👎 부족함</button>
      <input class="fb-m" placeholder="개선 의견(선택)" value="${esc(v?.m || "")}" aria-label="개선 의견"></div>`;
  }
  document.addEventListener("click", e => {
    const b = e.target.closest(".fb-b"); if (!b) return;
    const box = b.closest(".fb"), u = uxLoad(); u.fb = u.fb || {};
    u.fb[box.dataset.fb] = { v: +b.dataset.v, m: box.querySelector(".fb-m").value, at: new Date().toISOString().slice(0, 16) };
    uxSave(u); box.querySelectorAll(".fb-b").forEach(x => x.classList.toggle("on", x === b));
  });
  document.addEventListener("change", e => {
    const m = e.target.closest(".fb-m"); if (!m) return;
    const box = m.closest(".fb"), u = uxLoad(); u.fb = u.fb || {}; u.fb[box.dataset.fb] = Object.assign(u.fb[box.dataset.fb] || {}, { m: m.value, at: new Date().toISOString().slice(0, 16) }); uxSave(u);
  });
  function uxCSV(rows) { return "﻿" + rows.map(r => r.map(x => `"${String(x ?? "").replace(/"/g, '""')}"`).join(",")).join("\n"); }
  function uxExport() {
    const u = uxLoad(), who = u.who || "익명", rows = [["구분", "응답자", "항목", "소요(초)", "성공", "기존 방식(분)", "만족도", "의견", "일시"]];
    UX_TASKS.forEach(t => { const r = (u.tasks || {})[t.id]; if (r) rows.push(["과업", who, t.t, r.sec, r.ok ? "성공" : "실패", r.base ?? "", "", r.m || "", r.at]); });
    if (u.sat) rows.push(["만족도", who, "분석 결과 만족도", "", "", "", u.sat, u.satm || "", u.satAt || ""]);
    Object.entries(u.fb || {}).forEach(([k, v]) => rows.push(["피드백", who, k, "", "", "", v.v === 1 ? "도움 됨" : v.v === -1 ? "부족함" : "", v.m || "", v.at || ""]));
    const b = new Blob([uxCSV(rows)], { type: "text/csv;charset=utf-8" }), a = document.createElement("a");
    a.href = URL.createObjectURL(b); a.download = `사용성측정_${who}_${new Date().toISOString().slice(0, 10)}.csv`; a.click();
  }
  function parseCSV(t) {
    const out = []; let row = [], cur = "", q = false;
    for (let i = 0; i < t.length; i++) { const ch = t[i];
      if (q) { if (ch === '"' && t[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"') q = true; else if (ch === ",") { row.push(cur); cur = ""; } else if (ch === "\n") { row.push(cur); out.push(row); row = []; cur = ""; } else if (ch !== "\r" && ch !== "﻿") cur += ch; }
    if (cur || row.length) { row.push(cur); out.push(row); } return out;
  }
  function uxAgg(rows) {
    const T = {}, sat = [], who = new Set();
    rows.filter(r => r[0] === "과업").forEach(r => { who.add(r[1]); (T[r[2]] = T[r[2]] || []).push({ sec: +r[3], ok: r[4] === "성공", base: r[5] === "" ? null : +r[5] }); });
    rows.filter(r => r[0] === "만족도").forEach(r => { who.add(r[1]); sat.push(+r[6]); });
    const med = a => { const s = a.slice().sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
    const res = UX_TASKS.map(t => { const a = T[t.t] || []; const secs = a.map(x => x.sec); const base = a.filter(x => x.base).map(x => x.sec / 60 / x.base);
      return { t, n: a.length, med: med(secs), ok: a.length ? a.filter(x => x.ok).length / a.length : null, save: base.length ? 1 - med(base) : null }; });
    const allOk = Object.values(T).flat(); const okRate = allOk.length ? allOk.filter(x => x.ok).length / allOk.length : null;
    return { res, who: who.size, sat: sat.length ? sat.reduce((p, q) => p + q, 0) / sat.length : null, okRate };
  }
  function uxAggHTML(A) {
    const mmss = s => s == null ? "-" : `${Math.floor(s / 60)}분 ${Math.round(s % 60)}초`;
    const pass = (v, ok) => v == null ? '<span class="note">자료 없음</span>' : ok ? '<span class="ux-ok">목표 달성</span>' : '<span class="ux-no">미달</span>';
    const rep = A.res.find(r => r.t.id === "report");
    return `<table class="rp-tb"><thead><tr><th>측정 지표</th><th>초기 목표</th><th>측정값(중앙값)</th><th>응답</th><th>판정</th></tr></thead><tbody>
      ${A.res.filter(r => r.t.goal).map(r => `<tr><td>${esc(r.t.t)} 시간</td><td>${r.t.goal / 60}분 이내</td><td class="mono">${mmss(r.med)}</td><td class="mono">${r.n}</td><td>${pass(r.med, r.med != null && r.med <= r.t.goal)}</td></tr>`).join("")}
      <tr><td>보고서 작성·수정 소요 시간</td><td>기존 대비 50% 절감</td><td class="mono">${rep.save == null ? "-" : Math.round(rep.save * 100) + "% 절감"}</td><td class="mono">${rep.n}</td><td>${pass(rep.save, rep.save != null && rep.save >= 0.5)}</td></tr>
      <tr><td>사용자 과업 성공률</td><td>90% 이상</td><td class="mono">${A.okRate == null ? "-" : Math.round(A.okRate * 100) + "%"}</td><td class="mono">${A.res.reduce((p, r) => p + r.n, 0)}</td><td>${pass(A.okRate, A.okRate >= 0.9)}</td></tr>
      <tr><td>분석 결과 만족도</td><td>5점 만점 4점 이상</td><td class="mono">${A.sat == null ? "-" : A.sat.toFixed(1) + "점"}</td><td class="mono">${A.who}명</td><td>${pass(A.sat, A.sat >= 4)}</td></tr></tbody></table>`;
  }
  function rUX() {
    const sec = $("#v-ux"), u = uxLoad(); u.tasks = u.tasks || {};
    const A = uxAgg(uxCSVRowsLocal(u));
    sec.innerHTML = `<div class="vhead"><div class="eyebrow">15 · Usability</div><h1>사용성 측정 및 피드백</h1>
      <p class="lede">기능 개수보다 실제 사용 결과로 효용을 판단하기 위한 화면입니다. 대표 사용자 5~10명이 아래 5개 과업을 수행하고 결과 파일을 보내 주면, 아래 ‘결과 모으기’에서 목표 대비 달성 여부를 집계합니다. 기록은 이 브라우저에만 저장되며 서버로 전송되지 않습니다.</p></div>
      <div class="panel"><div class="rp-tools"><label>응답자 <input id="ux-who" value="${esc(u.who || "")}" placeholder="이름 또는 번호(예: 사용자1)"></label>
        <span><button class="btn" id="ux-exp" type="button">결과 파일 내려받기(CSV)</button> <button class="btn ghost" id="ux-reset" type="button">내 기록 지우기</button></span></div>
      <div class="ux-tasks">${UX_TASKS.map((t, i) => { const r = u.tasks[t.id]; return `<div class="ux-t" data-t="${t.id}"><div class="ux-h"><span class="ux-n">${i + 1}</span><b>${esc(t.t)}</b><span class="note">목표 ${t.goal ? t.goal / 60 + "분 이내" : "기존 대비 50% 절감"}</span></div>
        <p>${esc(t.d)}</p><p class="note">${esc(t.hint)}</p>
        <div class="ux-a"><button class="btn sm" data-ux="start" type="button">시작</button><span class="mono ux-clock">${r ? Math.round(r.sec) + "초" : "0초"}</span>
          <button class="btn ghost sm" data-ux="ok" type="button">완료(성공)</button><button class="btn ghost sm" data-ux="fail" type="button">포기·실패</button>
          ${t.id === "report" ? `<label class="note">기존 방식 <input class="ux-base" type="number" min="1" step="1" value="${r?.base ?? ""}" style="width:64px">분</label>` : ""}
          ${r ? `<span class="${r.ok ? "ux-ok" : "ux-no"}">${r.ok ? "성공" : "실패"} · ${Math.round(r.sec)}초</span>` : ""}</div></div>`; }).join("")}</div>
      <div class="ux-sat"><b>분석 결과 만족도</b> ${[1, 2, 3, 4, 5].map(n => `<button type="button" class="chip ${u.sat === n ? "on" : ""}" data-sat="${n}">${n}점</button>`).join("")}
        <input id="ux-satm" placeholder="좋았던 점·불편한 점(선택)" value="${esc(u.satm || "")}"></div></div>
      <div class="panel"><div class="sec-head"><h2>목표 대비 결과</h2><span class="note">내 기록 기준 · 여러 명은 아래에서 결과 파일을 모아 집계</span></div><div id="ux-agg">${uxAggHTML(A)}</div>
        <div class="rp-tools" style="margin-top:12px"><label class="btn ghost">결과 모으기(여러 CSV 선택)<input id="ux-files" type="file" accept=".csv" multiple hidden></label><span class="note" id="ux-fn"></span></div>
        <p class="note">이는 현재 성과가 아니라 사용자 테스트로 검증할 초기 목표치입니다. 각 화면의 ‘도움이 됐나요?’ 응답도 결과 파일에 함께 담깁니다.</p></div>`;
    const save = () => uxSave(u);
    $("#ux-who").onchange = e => { u.who = e.target.value.trim(); save(); };
    $("#ux-exp").onclick = uxExport;
    $("#ux-reset").onclick = () => { if (confirm("이 브라우저의 측정 기록을 지울까요?")) { uxSave({}); rUX(); } };
    sec.querySelectorAll("[data-sat]").forEach(b => b.onclick = () => { u.sat = +b.dataset.sat; u.satAt = new Date().toISOString().slice(0, 16); save(); rUX(); });
    $("#ux-satm").onchange = e => { u.satm = e.target.value; save(); };
    sec.querySelectorAll(".ux-t").forEach(box => {
      const id = box.dataset.t, clock = box.querySelector(".ux-clock");
      box.querySelector('[data-ux="start"]').onclick = () => { clearInterval(uxTimer); const t0 = Date.now(); box.dataset.t0 = t0; uxTimer = setInterval(() => clock.textContent = Math.round((Date.now() - t0) / 1000) + "초", 500); };
      const end = ok => { if (!box.dataset.t0) return; clearInterval(uxTimer); const base = box.querySelector(".ux-base"); u.tasks[id] = { sec: (Date.now() - +box.dataset.t0) / 1000, ok, base: base && base.value ? +base.value : null, at: new Date().toISOString().slice(0, 16) }; save(); rUX(); };
      box.querySelector('[data-ux="ok"]').onclick = () => end(true); box.querySelector('[data-ux="fail"]').onclick = () => end(false);
      const bs = box.querySelector(".ux-base"); if (bs) bs.onchange = () => { if (u.tasks[id]) { u.tasks[id].base = +bs.value || null; save(); rUX(); } };
    });
    $("#ux-files").onchange = async e => { const rows = []; for (const f of e.target.files) rows.push(...parseCSV(await f.text()).slice(1)); $("#ux-agg").innerHTML = uxAggHTML(uxAgg(rows)); $("#ux-fn").textContent = `${e.target.files.length}개 파일 집계`; };
  }
  function uxCSVRowsLocal(u) {
    const who = u.who || "나", rows = [];
    UX_TASKS.forEach(t => { const r = (u.tasks || {})[t.id]; if (r) rows.push(["과업", who, t.t, r.sec, r.ok ? "성공" : "실패", r.base ?? ""]); });
    if (u.sat) rows.push(["만족도", who, "", "", "", "", u.sat]); return rows;
  }

  // ---------- 국방기술 지식베이스 연계(국방기술기획서·전력지원체계 소요기획서) ----------
  let KBD = null, KBMAP = null;
  async function getKB() {
    if (KBD) return KBD;
    KBD = await j("data/kb/kb_lite.json", { docs: [], tech: [], tasks: [], stasks: [], sfields: [] });
    KBMAP = {};
    KBD.tech.forEach(t => KBMAP[t.id] = { kind: "tech", doc: "국방기술기획서", lab: "세부기술", path: `${t.area} › ${t.mid}`, name: `${t.code} ${t.name}`, desc: t.desc, meta: "" , raw: t });
    KBD.tasks.forEach(t => KBMAP[t.id] = { kind: "task", doc: "국방기술기획서", lab: "국방기술 과제", path: `${t.sec}${t.sub ? " · " + t.sub : ""}`, name: `${t.no}. ${t.name}`, desc: t.summary, meta: [t.period, t.budget && t.budget + "억원", t.org, t.type].filter(Boolean).join(" · "), raw: t });
    KBD.stasks.forEach(t => KBMAP[t.id] = { kind: "stask", doc: "전력지원체계 소요기획서", lab: "전력지원 과제", path: t.field, name: `${t.name} (${t.kind})`, desc: t.summary, meta: "", raw: t });
    KBD.sfields.forEach(f => f.tech.forEach((x, k) => KBMAP[`${f.id}-${k + 1}`] = { kind: "sfield", doc: "전력지원체계 소요기획서", lab: "전력지원 주요기술", path: f.field, name: x.t, desc: x.d, meta: "", raw: x }));
    return KBD;
  }
  const KB_COL = { tech: "#1f4fa3", task: "#6a3fb0", stask: "#0f7a5c", sfield: "#0b7a70" };
  function kbItemHTML(id, why, ai) {
    const e = KBMAP && KBMAP[id]; if (!e) return "";
    return `<div class="kb-it" style="--k:${KB_COL[e.kind]}"><div class="kb-h"><span class="kb-lab">${esc(e.lab)}</span><span class="kb-path">${esc(e.doc)} · ${esc(e.path)}</span></div>
      <a href="#kb/${encodeURIComponent(id)}" class="kb-n">${esc(e.name)}</a>
      ${why ? `<div class="kb-why"><b>${ai ? "연계 포인트" : "연계 후보"}</b>${esc(why)}</div>` : ""}
      <p>${esc(clip(e.desc, 150))}</p>${e.meta ? `<div class="kb-meta">${esc(e.meta)}</div>` : ""}</div>`;
  }
  async function fillDrawerKB(id) {
    const box = $("#d-kb"), v = KBL[id]; if (!box || !v) return;
    await getKB();
    box.innerHTML = `<h3>기술·과제 연계 <span class="note">(국방기술기획서 ’26-’40 · 전력지원체계 소요기획서 ’25~’34)</span></h3>
      ${v.l.map(x => kbItemHTML(x.id, x.why || (v.ai ? "" : "기사 내용과 용어가 겹치는 기획문서 항목(자동 후보)"), v.ai)).join("")}`;
  }
  function insHTML(d) {
    const v = INS[d]; if (!v || !(v.pts || []).length) return "";
    return `<div class="ins"><div class="ins-h">착안점</div>${v.pts.map(x => `<div class="ins-i"><b>${esc(x.t)}</b><span>${esc(x.d)}</span>${(x.kb || []).map(k => `<a href="#kb/${encodeURIComponent(k)}" class="ins-kb">${esc(k)}</a>`).join("")}</div>`).join("")}</div>`;
  }
  function flowHTML(key, fo) {
    const f = fo || WB[key]?.flow; if (!f || !f.ov) return "";
    const DIRC = { 확대: "#c0453a", 지속: "#1b6aa0", 전환: "#6a3fb0", 신규: "#0f7a5c" };
    const kb = (f.tech || []).concat(f.tasks || []);
    return `<div class="panel wkflow" id="wk-flow"><div class="sec-head"><h2>주간 흐름 분석</h2><span class="note">AI 분석 · ${esc(f.at || "")}</span></div>
      <p class="flow-ov">${esc(f.ov)}</p>
      <div class="flow-g">${(f.flows || []).map((x, i) => `<div class="flow-c" style="--c:${DIRC[x.dir] || "#475569"}"><div><span class="flow-n">${i + 1}</span><b>${esc(x.t)}</b><em>${esc(x.dir || "")}</em></div><p>${esc(x.d)}</p></div>`).join("")}</div>
      ${kb.length ? `<h3 class="flow-kh">기술·과제 연계 <span class="note">국방기술기획서·전력지원체계 소요기획서 기준</span></h3><div class="kb-grid" id="flow-kb" data-kb='${esc(JSON.stringify(kb))}'><p class="note">불러오는 중…</p></div>` : ""}</div>`;
  }

  const RFLAG = { us: ["🇺🇸", "미국"], eu: ["🇪🇺", "유럽"], kr: ["🇰🇷", "한국"], etc: ["🌐", "그 외"] };
  function regItems(v) {
    if (v.items) return v.items;
    return (v.top || []).filter(i => BYID[i]).map(i => ({ id: i, h: SUMS[i]?.h || BYID[i].title, src: BYID[i].source || "", url: BYID[i].url, date: BYID[i].date }));
  }
  function regHTML(reg, flow) {
    if (!reg) return "";
    const txt = (flow && flow.regions) || {};
    return `<div class="panel" id="wk-reg"><div class="sec-head"><h2>국가별 주간 주요내용</h2><span class="note">기사 수는 전주 대비 증감 · 요약은 AI 분석</span></div>
      <div class="reg-g">${["us", "eu", "kr", "etc"].map(r => { const v = reg[r] || { n: 0, d: 0 }; const it = regItems(v);
        return `<div class="reg-c reg-${r}"><div class="reg-h"><span class="reg-f">${RFLAG[r][0]}</span><b>${RFLAG[r][1]}</b><span class="reg-n">${v.n}건 ${arrow(v.d)}</span></div>
        ${txt[r] ? `<p class="reg-t">${esc(txt[r])}</p>` : (v.n ? "" : '<p class="note">이번 주 수집 기사 없음</p>')}
        ${it.length ? `<ul class="reg-l">${it.slice(0, 3).map(x => `<li>${BYID[x.id] ? `<a href="#" data-nc="${x.id}">${esc(x.h)}</a>` : `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.h)}</a>`}<span class="note"> · ${esc((x.src || "").slice(0, 24))}</span></li>`).join("")}</ul>` : ""}</div>`; }).join("")}</div></div>`;
  }
  async function fillFlowKB() {
    const el = $("#flow-kb"); if (!el) return;
    await getKB(); const kb = JSON.parse(el.dataset.kb);
    el.innerHTML = kb.map(x => kbItemHTML(x.id, x.why, true)).join("");
  }
  const kbState = { tab: "tech", q: "" };
  async function rKB(arg) {
    const sec = $("#v-kb");
    sec.innerHTML = '<div class="vhead"><h1>국방기술 연계</h1><p class="lede">불러오는 중…</p></div>';
    const K = await getKB();
    const cnt = {}; Object.entries(KBL).forEach(([aid, v]) => v.l.forEach(x => (cnt[x.id] = cnt[x.id] || []).push(aid)));
    const head = `<div class="vhead"><div class="eyebrow">14 · Tech & program linkage</div><h1>국방기술 연계</h1>
      <p class="lede">우리 군 공개 기획문서 2종을 지식베이스로 정리해, 기사마다 관련 세부기술·과제를 찾아 연결합니다. 기사 상세의 ‘기술·과제 연계’, 일자별 ‘착안점’, 주간 ‘흐름 분석’이 이 지식베이스를 근거로 작성됩니다.</p></div>
      <div class="kpis">${K.docs.map(d => `<div class="kpi"><div class="v" style="font-size:15px;line-height:1.35">${esc(d.title)}</div><div class="l">${esc(d.org)} · ${esc(d.desc)}</div></div>`).join("")}
        <div class="kpi"><div class="v">${K.tech.length + K.tasks.length + K.stasks.length}</div><div class="l">세부기술 ${K.tech.length} · 국방기술 과제 ${K.tasks.length} · 전력지원 과제 ${K.stasks.length}</div></div>
        <div class="kpi"><div class="v">${Object.keys(KBL).length}</div><div class="l">기술·과제와 연결된 최근 기사</div></div></div>`;
    if (arg) {
      const id = decodeURIComponent(arg), e = KBMAP[id];
      const arts = (cnt[id] || []).map(a => BYID[a]).filter(Boolean).sort((a, b) => b.date.localeCompare(a.date));
      sec.innerHTML = head + `<div class="panel"><a class="btn ghost" href="#kb">← 지식베이스</a>${e ? kbItemHTML(id, "", false) : '<p class="note">항목 없음</p>'}
        ${e && e.kind === "task" && e.raw.items ? `<p class="note"><b>연구항목</b> ${esc(e.raw.items)}</p>` : ""}${e && e.kind === "stask" && e.raw.need ? `<p class="note"><b>필요성·운용개념</b> ${esc(e.raw.need)}</p>` : ""}
        <h3>연결된 기사 ${arts.length}건</h3><div class="cards">${arts.map(a => card(a)).join("") || '<p class="note">아직 연결된 기사가 없습니다.</p>'}</div></div>`;
      return;
    }
    const tabs = [["tech", "세부기술(국방전략기술)"], ["task", "국방기술 과제"], ["stask", "전력지원체계 과제"], ["sfield", "전력지원 주요기술"]];
    const q = kbState.q.trim().toLowerCase();
    const list = Object.entries(KBMAP).filter(([id, e]) => e.kind === kbState.tab && (!q || (e.name + e.path + e.desc).toLowerCase().includes(q)))
      .sort((a, b) => (cnt[b[0]]?.length || 0) - (cnt[a[0]]?.length || 0));
    sec.innerHTML = head + `<div class="panel"><div class="rp-tools"><div class="chips small" id="kb-tabs">${tabs.map(([k, l]) => `<button class="chip ${k === kbState.tab ? "on" : ""}" data-t="${k}">${l}</button>`).join("")}</div>
      <input id="kb-q" type="search" placeholder="예: 예지정비, 수리부속, 드론, 탄약" value="${esc(kbState.q)}" aria-label="지식베이스 검색"></div>
      <p class="note">${list.length}개 · 연결 기사 많은 순</p>
      <table class="rp-tb"><thead><tr><th>분류</th><th>항목</th><th class="rp-m">설명</th><th>연결 기사</th></tr></thead><tbody>
      ${list.slice(0, 120).map(([id, e]) => `<tr><td class="kb-path">${esc(e.path)}</td><td><a href="#kb/${encodeURIComponent(id)}" class="rp-t">${esc(e.name)}</a>${e.meta ? `<div class="kb-meta">${esc(e.meta)}</div>` : ""}</td><td class="rp-m note">${esc(clip(e.desc, 90))}</td><td class="mono">${cnt[id]?.length || ""}</td></tr>`).join("")}</tbody></table>
      ${list.length > 120 ? `<p class="note">상위 120개만 표시 · 검색으로 좁혀 보세요</p>` : ""}</div>`;
    $("#kb-tabs").onclick = e => { const b = e.target.closest(".chip"); if (b) { kbState.tab = b.dataset.t; rKB(); } };
    const qi = $("#kb-q"); qi.oninput = () => { kbState.q = qi.value; clearTimeout(qi._t); qi._t = setTimeout(() => { rKB().then(() => { const n = $("#kb-q"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }); }, 250); };
  }

  // ---------- 주간 보고서 게시판 ----------
  let RPI = null; const rpState = { q: "", page: 0 };
  async function rReports(arg) {
    const sec = $("#v-reports");
    if (!RPI) { sec.innerHTML = '<div class="vhead"><h1>주간 보고서 게시판</h1><p class="lede">불러오는 중…</p></div>'; RPI = await j("data/reports/index.json", { items: [] }); }
    const head = `<div class="vhead"><div class="eyebrow">13 · Weekly reports</div><h1>주간 보고서 게시판</h1>
      <p class="lede">매주 만든 ‘국방 군수·AI 주간 보고서’를 쌓아 둡니다. 주가 끝나면 확정본으로 고정되고, 진행 중인 주는 수집 때마다 갱신됩니다. 각 보고서는 화면으로 보고 PPT로 내려받을 수 있으며, GitHub 저장소 <a href="https://github.com/JaewoonAhn-HRnews/Logistics-Information-System/tree/main/reports" target="_blank" rel="noopener">reports 폴더</a>에도 같은 내용이 남습니다.</p></div>`;
    if (arg) {
      const r = RPI.items.find(x => x.key === arg);
      const M = await j(`data/reports/${arg}.json`, null);
      if (!M) { sec.innerHTML = head + `<div class="panel"><p class="note">보고서를 찾을 수 없습니다.</p><a class="btn ghost" href="#reports">목록으로</a></div>`; return; }
      wrPrep(M);
      const i = RPI.items.findIndex(x => x.key === arg), prev = RPI.items[i + 1], next = RPI.items[i - 1];
      sec.innerHTML = head + `<div class="rp-nav"><a class="btn ghost" href="#reports">← 목록</a>
          <span class="rp-st ${M.final ? "fin" : ""}">${M.final ? "확정" : "진행 중"}</span><span class="note">No.${r ? r.no : ""} · 작성 ${esc(M.created || "")} · 최종 갱신 ${esc(M.updated || "")}</span>
          <span class="rp-pn">${prev ? `<a href="#reports/${prev.key}">‹ ${esc(prev.week)}</a>` : ""}${next ? `<a href="#reports/${next.key}">${esc(next.week)} ›</a>` : ""}</span></div>
        ${wrHTML(M, { extra: `${r && r.ppt ? `<a class="btn ghost" href="${esc(r.ppt)}" download>저장된 PPT 파일</a>` : ""}<a class="btn ghost" href="https://github.com/JaewoonAhn-HRnews/Logistics-Information-System/blob/main/reports/${arg}.md" target="_blank" rel="noopener">GitHub 원문(.md)</a><a class="btn ghost" href="#weekly/${arg}">그 주 전체 분석</a>` })}
        ${flowHTML(arg, M.flow)}${regHTML(M.reg, M.flow)}`;
      fillFlowKB();
      $("#wb-ppt", sec).onclick = () => wrPPT(M);
      $("#wb-save", sec).onclick = () => savePNG("#wb-card", `주간보고서_${arg}.png`, "#ffffff");
      return;
    }
    const q = rpState.q.trim().toLowerCase();
    const list = RPI.items.filter(r => !q || [r.week, r.tag, r.core, ...(r.titles || [])].join(" ").toLowerCase().includes(q));
    const PER = 15, pages = Math.max(1, Math.ceil(list.length / PER)); rpState.page = Math.min(rpState.page, pages - 1);
    const rows = list.slice(rpState.page * PER, rpState.page * PER + PER);
    sec.innerHTML = head + `<div class="panel">
      <div class="rp-tools"><span class="note">전체 ${RPI.items.length}건 · 확정 ${RPI.items.filter(r => r.final).length}건</span><input id="rp-q" type="search" placeholder="제목·주제 검색" value="${esc(rpState.q)}" aria-label="보고서 검색"></div>
      <table class="rp-tb"><thead><tr><th>번호</th><th>보고서</th><th class="rp-m">기간</th><th>주제</th><th class="rp-m">기사</th><th>상태</th><th class="rp-m">작성일</th><th>PPT</th></tr></thead>
      <tbody>${rows.map(r => `<tr><td class="mono">${r.no}</td>
        <td><a href="#reports/${r.key}" class="rp-t">${esc(r.week)}</a><div class="rp-tag">${esc(r.tag)}</div></td>
        <td class="rp-m mono">${esc(r.start.slice(5))} ~ ${esc(r.end.slice(5))}</td>
        <td><div class="rp-chips">${(r.titles || []).map(t => `<span>${esc(t)}</span>`).join("")}</div></td>
        <td class="rp-m mono">${r.n}</td><td><span class="rp-st ${r.final ? "fin" : ""}">${r.final ? "확정" : "진행 중"}</span></td>
        <td class="rp-m mono">${esc((r.created || "").slice(0, 10))}</td>
        <td><button class="btn ghost sm" data-rp-ppt="${r.key}" type="button">PPT</button></td></tr>`).join("") || `<tr><td colspan="8" class="note">결과 없음</td></tr>`}</tbody></table>
      ${pages > 1 ? `<div class="rp-pg">${Array.from({ length: pages }, (_, k) => `<button class="chip ${k === rpState.page ? "on" : ""}" data-pg="${k}">${k + 1}</button>`).join("")}</div>` : ""}
      <span class="note" id="wb-ppt-msg"></span></div>`;
    const qi = $("#rp-q", sec); qi.oninput = () => { rpState.q = qi.value; rpState.page = 0; rReports(); setTimeout(() => { const n = $("#rp-q"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 0); };
    sec.querySelectorAll("[data-pg]").forEach(b => b.onclick = () => { rpState.page = +b.dataset.pg; rReports(); });
    sec.querySelectorAll("[data-rp-ppt]").forEach(b => b.onclick = async () => { const M = await j(`data/reports/${b.dataset.rpPpt}.json`, null); if (M) wrPPT(wrPrep(M)); });
  }
  async function rArchive(arg) {
    const sec = $("#v-archive");
    if (!ARCH) { sec.innerHTML = '<div class="vhead"><h1>아카이브 연계</h1><p class="lede">불러오는 중…</p></div>'; ARCH = await j("data/archive_index.json", { threads: [], issues: [] }); }
    const A = ARCH;
    if (arg) arcState.t = decodeURIComponent(arg);
    if (!arcState.t || !A.threads.find(x => x.t === arcState.t)) arcState.t = A.threads[0]?.t;
    const th = A.threads.find(x => x.t === arcState.t);
    const linked = Object.values(ALINK).filter(v => v.n).length, firsts = Object.values(ALINK).filter(v => v.first).length;
    const recentFirst = ARTS.filter(a => ALINK[a.id]?.first && a.origin !== "api").slice(0, 8);
    const TYC = { 기관: "#1d5fd1", 조직: "#1d5fd1", 체계: "#0e9488", 사업: "#7c3aed", 기업: "#b45309", 인물: "#be185d", 제도: "#4d7c0f", 정책: "#4d7c0f", 개념: "#475569", 군: "#475569" };
    const months = th ? Object.keys(th.m) : [];
    const mx = th ? Math.max(...Object.values(th.m)) : 1;
    sec.innerHTML = `
      <div class="vhead"><div class="eyebrow">12 · Archive linkage</div><h1>아카이브 연계</h1>
        <p class="lede">수집 기사와 <a href="${esc(A.site || "#")}" target="_blank" rel="noopener">국방 AI(AI+IT) 뉴스레터 아카이브</a>(제1호~제${A.n_issues}호)를 한 말뭉치로 묶어, 같은 기관·기업·사업·체계·정책 개념을 공유하는 기사를 시간순으로 잇습니다. 새 기사가 들어오면 과거 흐름 위에서 읽히고, 처음 나온 주제는 ‘최초 등장’으로 표시됩니다.</p></div>
      <div class="kpis"><div class="kpi"><div class="v">${fmt(A.n_docs)}</div><div class="l">말뭉치 · 수집 기사 + 뉴스레터 ${fmt(A.n_nl)}건</div></div><div class="kpi"><div class="v">${fmt(A.n_terms)}</div><div class="l">개념(온톨로지) · 정리 사전 + 뉴스레터 키워드</div></div><div class="kpi"><div class="v">${fmt(linked)}</div><div class="l">과거 기사와 연결된 최근 75일 기사</div></div><div class="kpi"><div class="v">${fmt(firsts)}</div><div class="l">아카이브 최초 등장 주제</div></div></div>
      <div class="panel"><div class="sec-head"><h2>개념 스레드</h2><span class="note">최근 120일에 자주 나온 개념 · 누르면 누적 흐름</span></div>
        <div class="chips small" id="arc-chips">${A.threads.map(x => `<button class="chip ${x.t === arcState.t ? "on" : ""}" data-t="${esc(x.t)}" style="${x.t === arcState.t ? "" : `border-left:3px solid ${TYC[x.type] || "#64748b"}`}">${esc(x.t)}<span class="n">${x.n}</span></button>`).join("")}</div>
        ${th ? `<div class="thr"><div class="thr-head"><h3>${esc(th.t)} <span class="pill">${esc(th.type)}</span></h3><span class="note">${ymd(th.since)} 첫 등장 · 최근 ${ymd(th.last)} · 누적 ${th.n}건</span></div>
          <div class="thr-bars">${months.map(m => `<div title="${m}: ${th.m[m]}건"><i style="height:${Math.max(6, th.m[m] / mx * 100)}%"></i><span>${m.slice(2).replace("-", ".")}</span></div>`).join("")}</div>
          ${archTimeline(th.items, [new Date().toISOString().slice(2, 10).replace(/-/g, "."), "현재", "이 개념의 다음 기사는 자동으로 이 흐름에 이어집니다"], th.gap)}</div>` : ""}
      </div>
      <div class="grid-2">
        <div class="panel"><div class="sec-head"><h2>최근 ‘최초 등장’ 주제</h2></div>
          ${recentFirst.length ? `<ul class="plain arc-first">${recentFirst.map(a => `<li><span class="arch-new">최초</span> <a href="#" data-nc="${a.id}">${esc(SUMS[a.id]?.h || a.title)}</a><span class="note"> · ${esc(a.date)} · ${(ALINK[a.id].terms || []).map(esc).join(" · ")}</span></li>`).join("")}</ul>` : '<p class="note">없음</p>'}</div>
        <div class="panel prose"><div class="sec-head"><h2>연계 방법</h2></div>
          <p>① 개념 사전: 직접 정리한 기관·체계·사업·기업·정책 ${"약 80개"}(국·영문 별칭을 하나로) + 뉴스레터 기사 키워드 중 2회 이상 나온 것. ② 연결: 두 기사가 공유한 개념의 희소도(흔한 개념은 낮게) 합이 기준을 넘고, 기관·사업 같은 고유 개념을 1개 이상 또는 개념을 2개 이상 공유할 때. ③ 주간 브리핑의 주제 카드마다 과거 흐름과 ‘추이’·‘우리 군 시사점’을 붙입니다(추이 문장은 Claude가 과거 기사 목록만 보고 작성).</p></div>
      </div>
      <div class="panel"><div class="sec-head"><h2>뉴스레터 호별 아카이브</h2><a class="more" href="${esc(A.site || "#")}" target="_blank" rel="noopener">아카이브 사이트 →</a></div>
        <div class="arc-iss">${A.issues.slice(0, arcState.iss).map(i => `<details${i === A.issues[0] ? " open" : ""}><summary><b>제${i.id}호</b><span class="mono">${esc(i.period)}</span><span>${esc((i.theme || "").slice(0, 120))}${(i.theme || "").length > 120 ? "…" : ""}</span></summary>
          ${(i.insights || []).map(x => `<div class="arc-ins"><b>${esc(x.t)}</b><p>${esc(x.b)}</p></div>`).join("")}
          <ul class="plain">${i.items.map(x => `<li><span class="mono note">${esc(ymd(x.d))}</span> <a href="${esc(x.u)}" target="_blank" rel="noopener">${esc(x.t)}</a> <span class="note">· ${esc(x.s)}</span></li>`).join("")}</ul></details>`).join("")}</div>
        ${A.issues.length > arcState.iss ? `<button class="btn ghost" id="arc-more" type="button">이전 호 더 보기 (${A.issues.length - arcState.iss}개 호)</button>` : ""}
      </div>`;
    $("#arc-chips").onclick = e => { const b = e.target.closest(".chip"); if (b) { arcState.t = b.dataset.t; history.replaceState(null, "", "#archive/" + encodeURIComponent(b.dataset.t)); rArchive(); } };
    const mo = $("#arc-more"); if (mo) mo.onclick = () => { arcState.iss += 10; rArchive(); };
  }
  async function savePNG(sel, name, bg) {
    const el = $(sel);
    if (!el || !window.html2canvas) { toast("이미지 저장 도구를 불러오지 못했습니다."); return; }
    const c = await html2canvas(el, { scale: 2, backgroundColor: bg || "#ffffff", useCORS: true });
    const a = document.createElement("a"); a.href = c.toDataURL("image/png"); a.download = name; a.click();
  }

  // ---------- DAILY FEED / INFOGRAPHIC / CASES ----------
  const DOW = "일월화수목금토";
  function digestList(dg, n) {
    return `<ul class="dlist">${(dg || []).slice(0, n).map(x => { const a = BYID[x.id]; return `<li><span class="rbadge ${x.r}">${x.r.toUpperCase()}</span><div><a href="${esc(a?.url || "#")}" target="_blank" rel="noopener">${esc(x.t)}</a><span class="also">${esc(x.src)}${x.also ? ` 외 ${x.also}개 매체` : ""}</span>${x.s ? `<p>${esc(x.s)}</p>` : ""}</div></li>`; }).join("")}</ul>`;
  }
  function dailyFeed(n) {
    const days = Object.keys(PER.day).sort().reverse().filter(d => PER.day[d].n > 0).slice(0, n);
    if (!days.length) return '<div class="empty">아직 수집된 기사가 없습니다.</div>';
    return days.map(d => {
      const p = PER.day[d], dt = new Date(d + "T00:00:00Z");
      const body = p.ai ? `<p class="dsum">${esc(p.ai)}</p><div class="dsum-by">AI 요약 · ${esc(p.ai_by || "Claude")} · 대표 기사 아래</div>${digestList(p.digest, 3)}` : digestList(p.digest, 4);
      return `<div class="dday"><div class="dd"><b>${d.slice(5).replace("-", ".")}</b><span>${DOW[dt.getUTCDay()]}요일 · ${p.n}건</span>
        <div class="rg">${REGION_IDS.filter(r => p.regions?.[r]).map(r => `<span class="rbadge ${r}">${r.toUpperCase()} ${p.regions[r]}</span>`).join("")}</div><a href="#daily/${d}">이날 기사 →</a></div><div>${body}${insHTML(d)}</div></div>`;
    }).join("");
  }
  const IG_ICON = {"lis": "<path d=\"M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zm0 0v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3\"/>", "wpn": "<path d=\"M12 2l2.2 6.6H21l-5.4 4 2 6.6L12 15.3 6.4 19.2l2-6.6L3 8.6h6.8z\"/>", "fcst": "<path d=\"M3 20h18M5 16l4-5 4 3 6-8\"/><path d=\"M15 6h4v4\"/>"};
  function igHTML(key, s) {
    const d0 = new Date(s.start + "T00:00:00Z");
    const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(d0.getTime() + i * 864e5).toISOString().slice(0, 10); return [d, PER.day[d]?.n || 0, "월화수목금토일"[i]]; });
    const dmax = Math.max(1, ...days.map(x => x[1]));
    const rtot = Math.max(1, s.n);
    const dcol = { lis: "#3b82f6", wpn: "#f59e0b", fcst: "#10b981" };
    const dsum = DOM_IDS.reduce((t, d) => t + (s.domains?.[d] || 0), 0) || 1;
    let acc = 0;
    const grad = DOM_IDS.map(d => { const a = acc; acc += (s.domains?.[d] || 0) / dsum * 360; return `${dcol[d]} ${a}deg ${acc}deg`; }).join(",");
    const kmax = Math.max(1, ...(s.kw || []).map(x => x[1]));
    const delta = s.prev_n ? s.n - s.prev_n : null;
    const sum = s.ai || s.brief;
    return `<div class="ig-wrap"><div class="ig" id="ig-card">
      <div class="ig-top"><div><div class="ig-eyebrow">WEEKLY INFOGRAPHIC · DEFENSE LOGISTICS AI</div><h2>${esc(s.label)}</h2><div class="ig-eyebrow" style="color:#8ea3bd;letter-spacing:.06em;margin-top:4px">군수통합정보체계 · 무기체계 · 소요예측 주간 동향</div></div>
        <div class="ig-big"><b>${s.n}</b><span>관련 기사${delta == null ? "" : ` · 전주 대비 <span class="${delta >= 0 ? "up" : "down"}">${delta >= 0 ? "+" : ""}${delta}</span>`}</span></div></div>
      <div class="ig-row">
        <div class="ig-card"><h3>REGION</h3>${REGION_IDS.map(r => { const n = s.regions?.[r] || 0; return `<div class="ig-reg"><span class="c" style="background:${rc(r)}">${r.toUpperCase()}</span><div class="bar"><i style="width:${n / rtot * 100}%;background:${rc(r)}"></i></div><b>${n}</b></div>`; }).join("")}
          <div class="ig-kinds"><span><b>${s.kinds?.contract || 0}</b>사업·계약</span><span><b>${s.kinds?.policy || 0}</b>정책·보고서</span><span><b>${s.ko}</b>국문 · <b>${s.en}</b>영문</span></div></div>
        <div class="ig-card"><h3>DOMAIN</h3><div class="ig-dom"><div class="ig-donut">${donutSVG(DOM_IDS.map(d => [s.domains?.[d] || 0, dcol[d]]), DOM_IDS.reduce((t, d) => t + (s.domains?.[d] || 0), 0))}</div>
          <div class="ig-leg">${DOM_IDS.map(d => `<div><i style="background:${dcol[d]}"></i>${esc(DM[d].name)} <b class="mono">${s.domains?.[d] || 0}</b></div>`).join("")}</div></div></div>
        <div class="ig-card"><h3>DAILY</h3><div class="ig-days">${days.map(([d, n, w]) => `<div><b>${n || ""}</b><i style="height:${n ? Math.max(6, n / dmax * 70) : 2}px"></i>${w}</div>`).join("")}</div></div>
      </div>
      <div class="ig-heads">${(s.digest || []).slice(0, 3).map((x, i) => { const a = BYID[x.id] || {}; const line = a.ai_sum || x.s || ""; return `<div class="ig-head" style="--rc:${rc(x.r)}"><div class="ig-head-top"><span class="ig-rank">${i + 1}</span><svg viewBox="0 0 24 24" class="ig-ico" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${IG_ICON[x.d] || IG_ICON.wpn}</svg><span class="rbadge ${x.r}">${x.r.toUpperCase()}</span>${x.d ? `<span class="ig-dn">${esc(DM[x.d]?.name || "")}</span>` : ""}</div><div class="ig-ht">${esc(x.t)}</div>${line ? `<div class="ig-hs">${esc(line)}</div>` : ""}<div class="ig-hm">${esc(x.src)}${x.also ? ` 외 ${x.also}개 매체` : ""}</div></div>`; }).join("")}</div>
      ${(s.rising || []).length ? `<div class="ig-rise"><span class="ig-rise-l">전주 대비 늘어난 키워드</span>${s.rising.slice(0, 6).map(([k, d, nw]) => `<span class="ig-rk">${esc(k)} <b>▲${d}</b>${nw ? '<em>NEW</em>' : ""}</span>`).join("")}</div>` : ""}
      <div class="ig-main">
        <div class="ig-card"><h3>TOP NEWS</h3><ol class="ig-top5">${(s.digest || []).slice(0, 5).map(x => `<li><div><div class="t">${esc(x.t)}</div><div class="m"><span class="rbadge ${x.r}">${x.r.toUpperCase()}</span>${x.d ? `<span>${esc(DM[x.d]?.name || "")}</span>` : ""}<span>${esc(x.src)}${x.also ? ` 외 ${x.also}개 매체` : ""}</span>${x.k === "contract" ? '<span style="color:#fbbf24">사업·계약</span>' : ""}</div></div></li>`).join("")}</ol></div>
        <div class="ig-card"><h3>KEYWORDS</h3><div class="ig-cloud">${(s.kw || []).slice(0, 14).map(([k, n]) => `<span style="font-size:${12 + Math.round(n / kmax * 14)}px;opacity:${.55 + n / kmax * .45}">${esc(k)}</span>`).join("")}</div>
          <h3 style="margin-top:6px">SUMMARY</h3><div class="ig-sum">${esc(sum)}</div></div>
      </div>
      <div class="ig-foot"><span>군수정보 인텔리전스 · 자동 수집·분류</span><span>${s.ai ? "요약: " + esc(s.ai_by || "Claude") + " · " : ""}갱신 ${esc(IDX.updated)}</span></div>
    </div><div class="ig-actions"><button class="btn ghost" type="button" id="ig-save">인포그래픽 이미지로 저장(PNG)</button></div></div>`;
  }
  function donutSVG(parts, total) {
    const R = 44, C = 2 * Math.PI * R, sum = parts.reduce((t, p) => t + p[0], 0) || 1;
    let off = 0;
    const segs = parts.filter(p => p[0]).map(([v, col]) => { const len = v / sum * C; const el = `<circle cx="56" cy="56" r="${R}" fill="none" stroke="${col}" stroke-width="18" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 56 56)"/>`; off += len; return el; }).join("");
    return `<svg viewBox="0 0 112 112" role="img" aria-label="분야 구성"><circle cx="56" cy="56" r="${R}" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="18"/>${segs}<text x="56" y="62" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="18" font-weight="600" fill="#f2f7ff">${total}</text></svg>`;
  }
  async function saveIG(key) {
    const el = $("#ig-card");
    if (!el || !window.html2canvas) { toast("이미지 저장 도구를 불러오지 못했습니다. 잠시 후 다시 시도하세요."); return; }
    const c = await html2canvas(el, { scale: 2, backgroundColor: "#06101e", useCORS: true });
    const a = document.createElement("a"); a.href = c.toDataURL("image/png"); a.download = `주간인포그래픽_${key}.png`; a.click();
  }
  function caseHTML(c) {
    return `<div class="panel case">
      <div class="case-head"><div><div class="eyebrow">해외 사례 심층 · ${esc(RG[c.country]?.name || "")} · ${esc(c.org)}</div><h2>${esc(c.title)}</h2><p class="lede" style="margin-top:4px">${esc(c.summary)}</p></div>
        <div class="case-tags"><span class="ok">${esc(c.status)}</span>${c.tags.map((t, i) => `<span class="${i === 0 ? "ml" : ""}">${esc(t)}</span>`).join("")}<span>${esc(c.vendor)}</span></div></div>
      <div class="case-body">
        <div style="display:grid;gap:14px;align-content:start">
          <div><h3>목적 · 해결하려는 문제</h3><p class="note" style="font-size:14px;color:var(--ink-2)">${esc(c.problem)}</p></div>
          <div><h3>핵심 수치</h3><p class="note">초록 = 실적·계약, 주황 = 추정치(회사·시제 분석). 출처 번호는 아래 목록.</p>
            <div class="case-metrics" style="margin-top:8px">${c.metrics.map(m => `<div class="cm"><b>${esc(m.v)}</b><span>${esc(m.l)}</span><em class="${/추정/.test(m.t) ? "est" : ""}">${esc(m.t)} [${m.src + 1}]</em></div>`).join("")}</div></div>
          <div><h3>연혁</h3><ol class="timeline">${c.timeline.map(t => `<li><div class="when">${esc(t.when)}</div><p>${esc(t.what)}</p></li>`).join("")}</ol></div>
        </div>
        <div class="case-flow"><div class="note" style="color:#a9bcd6;text-align:center">작동 개념</div>${c.flow.map((f, i) => `${i ? '<div class="ar">▼</div>' : ""}<div class="st ${/AI/.test(f.k) ? "ai" : ""}"><small>${esc(f.k)}</small><b>${esc(f.v)}</b></div>`).join("")}</div>
      </div>
      <div class="case-cols">
        <div><h3>한계 · 감사 지적</h3><ul class="plain">${c.limits.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>
        <div class="case-imp"><h3>과제 · 한국 시사점</h3><ul class="plain">${c.implications.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>
      </div>
      <div><h3>출처</h3><ol class="plain" style="font-size:13px">${c.sources.map(x => `<li><a href="${esc(x.u)}" target="_blank" rel="noopener">${esc(x.t)}</a></li>`).join("")}</ol></div>
    </div>`;
  }

  // ---------- REGIONS ----------
  const REGION_IDS = ["us", "eu", "kr", "etc"];
  const DOM_IDS = ["lis", "wpn", "fcst"];
  const rc = r => css("--r-" + r) || "#2563eb";
  const REGION_INFO = {
    us: { en: "United States", lede: "이 분야에서 가장 빠르게 움직이는 지역입니다. 미 육군 AI 정비 도구(AIAM)의 Vantage 데이터 플랫폼 이전, F-35 ALIS→ODIN 클라우드 전환, DLA 수요예측 정확도 목표(85%), 국방부 공급망 위험 예측 도구(JDST)처럼 정보체계·예측 사업이 활발합니다." },
    eu: { en: "Europe · NATO", lede: "영국 DE&S·국방부, NATO 지원조달청(NSPA), EU 방위청(EDA)을 중심으로 공동조달, 군수 디지털화, 공급망 회복력 사업을 추적합니다." },
    kr: { en: "Republic of Korea", lede: "2020년 6개 체계를 통합한 국방군수통합정보체계를 기반으로, 국방 AX, 수리부속 상호융통 AI, 성과기반군수지원(PBL) 확대, 스마트 물류센터 등 미국을 따라잡으려는 움직임을 모읍니다." },
    etc: { en: "Rest of world · Global", lede: "호주·일본·인도·이스라엘·캐나다·싱가포르 등과, 특정 국가로 나누기 어려운 글로벌 시장·기술 기사를 모읍니다." },
  };
  const rstate = {};
  const inDom = (a, d) => d === "all" ? true : d === "none" ? !(a.domains || []).length : (a.domains || []).includes(d);
  function srcStatus(id) {
    const st = FST.sources?.[id];
    if (!st) return `<span class="stat"><i class="na"></i>다음 수집 때 확인</span>`;
    const how = st.mode === "rss" ? "RSS" : st.mode === "gnews" ? "검색 대체" : st.mode === "api" ? "API" : st.mode === "github" ? "GitHub 동기화" : "";
    return st.ok ? `<span class="stat"><i class="ok"></i>정상 ${how} · 최근 ${st.n}건 중 관련 ${st.kept || 0}건 · 누적 ${st.total_kept || 0}건</span>`
      : `<span class="stat"><i class="bad"></i>${esc(st.err || st.rss_err || "실패")}</span>`;
  }
  function srcCard(s) {
    const sub = s.sub || {};
    const btn = sub.url ? `<a class="main" href="${esc(sub.url)}" target="_blank" rel="noopener">${esc(sub.label || "가입")}</a>` : "";
    const btn2 = sub.url2 ? `<a href="${esc(sub.url2)}" target="_blank" rel="noopener">${esc(sub.label2)}</a>` : "";
    const auto = s.auto && (s.auto.rss || s.auto.gnews || s.auto.api);
    const how = { newsletter: "뉴스레터 가입 권장", account: "계정·알림 설정 권장", api: "API 신청 시 자동 연결", paid: "유료", site: "사이트 방문", auto: "가입 불필요 · 자동 수집" }[sub.mode] || "";
    return `<div class="srcc" style="--rc:${rc(s.region)}"><h3>${esc(s.name)} <span class="pill">${esc(s.type)}</span><span class="stars" title="추천도">${"★".repeat(s.rec || 1)}${"☆".repeat(3 - (s.rec || 1))}</span></h3>
      <p>${esc(s.desc)}</p>
      <div class="tags"><span class="rbadge ${s.region}">${esc(RG[s.region]?.name)}</span>${(s.domains || []).map(d => `<span class="tag-d">${esc(DM[d]?.name)}</span>`).join("")}<span class="tag-k">${esc(how)}</span></div>
      ${auto ? srcStatus(s.id === "d2b" && FST.sources?.["d2b-api"]?.ok ? "d2b-api" : s.id) : `<span class="stat"><i class="na"></i>자동 수집 없음 — 직접 구독</span>`}
      <div class="acts">${btn}${btn2}<a href="${esc(s.url)}" target="_blank" rel="noopener">사이트</a></div></div>`;
  }
  function rRegion(rid, arg) {
    const st = rstate[rid] = rstate[rid] || { d: "all", page: 0, p: "all" };
    if (arg) { const [d0, p0] = arg.split(":"); if (["all", "lis", "wpn", "fcst", "none"].includes(d0) && (d0 !== st.d || (p0 || "all") !== st.p)) { st.d = d0; st.p = p0 || "all"; st.page = 0; } }
    if (st.d !== "wpn") st.p = "all";
    const sec = $("#v-" + rid), info = REGION_INFO[rid];
    const L0 = ARTS.filter(a => a.region === rid);
    const LW = L0.filter(a => inDom(a, st.d));
    const L = LW.filter(a => inPlat(a, st.p));
    const d30 = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
    const srcs = SRCS.filter(x => x.region === rid);
    const okSrc = srcs.filter(x => FST.sources?.[x.id]?.ok).length;
    const contracts = L.filter(a => a.kind === "contract");
    const tabs = [["all", "전체", "이 지역 모든 기사"]].concat(DOM_IDS.map(d => [d, DM[d].name, DM[d].desc]), [["none", "분야 미분류", "세 분야 키워드가 없는 기사"]]);
    const dn = (st.d === "all" ? "전체" : st.d === "none" ? "분야 미분류" : DM[st.d].name) + (st.p !== "all" ? " › " + (st.p === "etc" ? "기타·공통" : PL[st.p]?.name) : "");
    const ptabs = st.d === "wpn" ? `<div class="ptabs" id="r-ptabs"><span class="note">무기체계 세부</span>${[["all", "전체", "◇"]].concat(PL_IDS.map(p => [p, PL[p]?.name || p, PL[p]?.icon || ""]), [["etc", "기타·공통", "·"]]).map(([k, l, ic]) => { const n = LW.filter(a => inPlat(a, k)).length; return `<button class="ptab pl-${k} ${st.p === k ? "on" : ""}" data-p="${k}" ${n ? "" : "disabled"}>${esc(ic)} ${esc(l)} <span class="n">${n}</span></button>`; }).join("")}</div>` : "";
    sec.style.setProperty("--rc", rc(rid));
    sec.innerHTML = `
      <div class="rhead"><div class="vhead"><div class="eyebrow" style="color:${rc(rid)}">REGION · ${esc(info.en)}</div><h1>${esc(RG[rid].name)}</h1><p class="lede">${esc(info.lede)}</p></div><div class="rcode">${rid.toUpperCase()}</div></div>
      <div class="dtabs" id="r-tabs">${tabs.map(([k, l, d]) => `<button class="dtab ${st.d === k ? "on" : ""}" data-d="${k}"><span class="n">${L0.filter(a => inDom(a, k)).length}</span><span class="l">${esc(l)}</span><span class="d">${esc(d)}</span></button>`).join("")}</div>
      ${ptabs}
      ${CASES.filter(c => c.country === rid).map(c => `<a class="panel" href="#system" style="display:flex;gap:14px;align-items:center;color:var(--ink);text-decoration:none;border-left:4px solid ${rc(rid)}"><span class="pill" style="background:#15803d;color:#fff">대표 사례</span><span><b>${esc(c.title)}</b> <span class="note">· ${esc(c.org)} · ${esc(c.vendor)}</span><br><span class="note">${esc(c.summary)}</span></span><span class="more" style="margin-left:auto;white-space:nowrap">사례 보기 →</span></a>`).join("")}
      <div class="kpis">
        <div class="kpi"><div class="v">${fmt(L.length)}</div><div class="l">${esc(dn)} 기사</div></div>
        <div class="kpi"><div class="v">${fmt(L.filter(a => a.date >= d30).length)}</div><div class="l">최근 30일</div></div>
        <div class="kpi"><div class="v">${fmt(contracts.length)}</div><div class="l">사업·계약</div></div>
        <div class="kpi"><div class="v">${okSrc}<span class="note"> / ${srcs.length}</span></div><div class="l">자동 수집 중인 소스</div></div>
      </div>
      <div class="grid-2">
        <div class="panel"><h2>월별 기사 수(분야별)</h2><div class="chart" id="c-r-trend"></div></div>
        <div class="panel"><h2>핵심 키워드 · ${esc(dn)}</h2><div class="chart" id="c-r-kw"></div></div>
      </div>
      <div class="grid-2">
        <div class="panel"><h2>신규 사업·계약</h2><p class="note">계약·수주·입찰·투자 표현이 있는 기사</p><div class="cards" style="margin-top:10px">${contracts.slice(0, 8).map(a => card(a, { compact: true })).join("") || '<div class="empty">아직 없습니다.</div>'}</div></div>
        <div class="panel"><h2>자주 나온 기관·기업·체계</h2><div class="chips" style="margin-top:10px">${topCount(L.flatMap(a => a.ents || []), 18).map(([e, n]) => `<span class="chip">${esc(e)}<span class="n">${n}</span></span>`).join("") || '<span class="note">—</span>'}</div>
          <h3 style="margin-top:16px">주요 매체</h3><div class="chips small" style="margin-top:8px">${topCount(L.map(a => a.source), 10).map(([e, n]) => `<span class="chip">${esc(e)}<span class="n">${n}</span></span>`).join("")}</div></div>
      </div>
      <div class="panel"><div class="sec-head"><h2>${esc(RG[rid].name)} · ${esc(dn)} 기사 <span class="note mono">${L.length}건</span></h2><a class="more" href="#search">상세 검색 →</a></div><div class="cards" id="r-list"></div><div class="pager" id="r-pager"></div></div>
      <div class="panel"><div class="sec-head"><h2>${esc(RG[rid].name)} 모니터링 소스</h2><a class="more" href="#sources">전체 소스 →</a></div><div class="srcgrid">${srcs.map(srcCard).join("")}</div></div>`;
    $("#r-tabs", sec).onclick = e => { const b = e.target.closest(".dtab"); if (b) location.hash = `#${rid}/${b.dataset.d}`; };
    const pt = $("#r-ptabs", sec); if (pt) pt.onclick = e => { const b = e.target.closest(".ptab"); if (b && !b.disabled) location.hash = `#${rid}/wpn${b.dataset.p === "all" ? "" : ":" + b.dataset.p}`; };
    const per = 20, pages = Math.max(1, Math.ceil(L.length / per)); st.page = Math.min(st.page, pages - 1);
    const draw = () => {
      $("#r-list", sec).innerHTML = L.slice(st.page * per, st.page * per + per).map(a => card(a)).join("") || '<div class="empty">아직 수집된 기사가 없습니다. 매일 자동 수집으로 쌓입니다.</div>';
      $("#r-pager", sec).innerHTML = pages > 1 ? `<button class="navbtn" ${st.page ? "" : "disabled"} data-p="-1">‹</button><span class="mono">${st.page + 1} / ${pages}</span><button class="navbtn" ${st.page < pages - 1 ? "" : "disabled"} data-p="1">›</button>` : "";
    };
    $("#r-pager", sec).onclick = e => { const b = e.target.closest("button[data-p]"); if (b) { st.page += +b.dataset.p; draw(); } };
    draw();
    const ax = TR.months.map(m => m.slice(2).replace("-", "."));
    const dpal = { lis: "#2563eb", wpn: "#d97706", fcst: "#059669" };
    chart("c-r-trend", { xAxis: { type: "category", data: ax }, yAxis: { type: "value", minInterval: 1 },
      series: DOM_IDS.filter(d => st.d === "all" || st.d === d).map(d => ({ name: DM[d].name, type: "bar", stack: "d", barMaxWidth: 18, itemStyle: { color: dpal[d] }, data: TR.m_rd?.[`${rid}:${d}`] || [] })) });
    hbar("c-r-kw", topCount(L.flatMap(a => a.kw || []), 12), rc(rid));
  }
  function topCount(arr, n) { const c = {}; arr.forEach(x => { if (x) c[x] = (c[x] || 0) + 1; }); return Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, n); }

  // ---------- COMPARE ----------
  function rCompare() {
    const cnt = (r, d) => ARTS.filter(a => a.region === r && (d ? (a.domains || []).includes(d) : true)).length;
    let h = `<table><tr><th></th>${DOM_IDS.map(d => `<th>${esc(DM[d].name)}</th>`).join("")}<th>지역 전체</th></tr>`;
    for (const r of REGION_IDS) {
      const tot = cnt(r), mx = Math.max(1, ...DOM_IDS.map(d => cnt(r, d)));
      h += `<tr style="--rc:${rc(r)}"><th class="rl"><span class="rbadge ${r}">${r.toUpperCase()}</span> ${esc(RG[r].name)}</th>${DOM_IDS.map(d => { const n = cnt(r, d); return `<td style="--lv:${n ? 12 + Math.round(n / mx * 55) : 0}" data-go="${r}/${d}"><b>${n}</b><span>${tot ? Math.round(n / tot * 100) : 0}%</span></td>`; }).join("")}<td class="tot"><b>${tot}</b><span>건</span></td></tr>`;
    }
    h += `</table>`;
    $("#cmp-matrix").innerHTML = h;
    $("#cmp-matrix").onclick = e => { const td = e.target.closest("td[data-go]"); if (td) location.hash = "#" + td.dataset.go; };
    const ax = TR.months.map(m => m.slice(2).replace("-", "."));
    chart("c-cmp-trend", { xAxis: { type: "category", data: ax }, yAxis: { type: "value", minInterval: 1 },
      series: REGION_IDS.map(r => ({ name: RG[r].name, type: "line", smooth: true, symbolSize: 5, data: TR.m_regions?.[r] || [], itemStyle: { color: rc(r) } })) });
    const dpal = { lis: "#2563eb", wpn: "#d97706", fcst: "#059669" };
    chart("c-cmp-share", { tooltip: { trigger: "axis", valueFormatter: v => v + "%" }, xAxis: { type: "category", data: REGION_IDS.map(r => RG[r].name) }, yAxis: { type: "value", max: 100, axisLabel: { formatter: "{value}%" } },
      series: DOM_IDS.map(d => ({ name: DM[d].name, type: "bar", stack: "s", barMaxWidth: 46, itemStyle: { color: dpal[d] },
        data: REGION_IDS.map(r => { const t = DOM_IDS.reduce((s, x) => s + cnt(r, x), 0); return t ? Math.round(cnt(r, d) / t * 100) : 0; }) })) });
    // 키워드 비중 차이
    const share = r => { const L = ARTS.filter(a => a.region === r), c = {}; L.forEach(a => (a.kw || []).forEach(k => (c[k] = (c[k] || 0) + 1))); const n = Math.max(1, L.length); return [c, n]; };
    const [cu, nu] = share("us"), [ck, nk] = share("kr");
    const keys = [...new Set(Object.keys(cu).concat(Object.keys(ck)))];
    const diff = keys.map(k => [k, Math.round(((cu[k] || 0) / nu - (ck[k] || 0) / nk) * 100)]).filter(x => x[1] !== 0).sort((a, b) => a[1] - b[1]);
    const shown = diff.slice(0, 8).concat(diff.slice(-8)).filter((x, i, arr) => arr.findIndex(y => y[0] === x[0]) === i).sort((a, b) => a[1] - b[1]);
    chart("c-cmp-gap", { tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, valueFormatter: v => (v > 0 ? "+" : "") + v + "%p" }, legend: { show: false },
      grid: { left: 8, right: 30, top: 10, bottom: 8, containLabel: true },
      xAxis: { type: "value", axisLabel: { formatter: v => (v > 0 ? "+" : "") + v + "%p" } }, yAxis: { type: "category", data: shown.map(x => x[0]), axisLabel: { color: css("--ink-2"), fontSize: 12 } },
      series: [{ type: "bar", barMaxWidth: 16, data: shown.map(x => ({ value: x[1], itemStyle: { color: x[1] > 0 ? rc("us") : rc("kr"), borderRadius: 3 } })), label: { show: true, position: "right", fontSize: 11, color: css("--muted"), formatter: p => (p.value > 0 ? "+" : "") + p.value } }] });
    const usMore = diff.filter(x => x[1] > 0).slice(-4).reverse().map(x => x[0]), krMore = diff.filter(x => x[1] < 0).slice(0, 4).map(x => x[0]);
    const ins = [];
    ins.push(`누적 기사: 미국 <b>${nu === 1 && !cnt("us") ? 0 : cnt("us")}건</b>, 한국 <b>${cnt("kr")}건</b>, 유럽 <b>${cnt("eu")}건</b>, 그외 <b>${cnt("etc")}건</b>.`);
    if (usMore.length) ins.push(`미국 기사에서 상대적으로 많이 다루는 주제: <b>${usMore.map(esc).join(", ")}</b>. 한국이 아직 덜 다루는 영역으로, 벤치마킹 후보입니다.`);
    if (krMore.length) ins.push(`한국 기사에서 상대적으로 많이 다루는 주제: <b>${krMore.map(esc).join(", ")}</b>.`);
    ins.push(`표본이 적은 초기에는 차이가 크게 보일 수 있습니다. 매일 수집이 쌓일수록 비교가 안정됩니다.`);
    $("#cmp-ins").innerHTML = ins.map(x => `<li>${x}</li>`).join("");
    const d90 = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10);
    $("#cmp-contracts").innerHTML = REGION_IDS.map(r => { const L = ARTS.filter(a => a.region === r && a.kind === "contract" && a.date >= d90); return `<div style="--rc:${rc(r)}"><h3><span class="rbadge ${r}">${r.toUpperCase()}</span> ${esc(RG[r].name)} <span class="note mono">${L.length}건</span></h3><div class="cards" style="margin-top:8px">${L.slice(0, 4).map(a => card(a, { compact: true })).join("") || '<div class="empty">—</div>'}</div></div>`; }).join("");
  }

  // ---------- SOURCES ----------
  let srcTab = "all";
  const subKey = "lis-subscribed";
  function rSources() {
    const done = store.get(subKey, {});
    const subs = SRCS.filter(s => ["newsletter", "account", "api"].includes(s.sub?.mode)).sort((a, b) => (b.rec || 0) - (a.rec || 0) || REGION_IDS.indexOf(a.region) - REGION_IDS.indexOf(b.region));
    const autos = SRCS.filter(s => s.auto && (s.auto.rss || s.auto.gnews || s.auto.api));
    const okN = autos.filter(s => FST.sources?.[s.id]?.ok).length;
    const doneN = subs.filter(s => done[s.id]).length;
    $("#src-kpis").innerHTML = [[SRCS.length, "추천 소스"], [`${okN}/${autos.length}`, "자동 수집 정상"], [subs.length, "가입 추천"], [`${doneN}/${subs.length}`, "내가 가입 완료"]]
      .map(([v, l]) => `<div class="kpi"><div class="v">${v}</div><div class="l">${l}</div></div>`).join("");
    $("#src-prog").textContent = `${doneN} / ${subs.length} 완료`;
    $("#src-sub").innerHTML = subs.map(s => `<label class="subitem ${done[s.id] ? "done" : ""}"><input type="checkbox" data-id="${s.id}" ${done[s.id] ? "checked" : ""}>
      <span><span class="nm"><span class="rbadge ${s.region}">${s.region.toUpperCase()}</span> ${esc(s.name)}</span><br><span class="ds">${esc(s.sub.label)} · ${esc(s.desc.slice(0, 60))}${s.desc.length > 60 ? "…" : ""}</span></span>
      <a class="btn ghost" href="${esc(s.sub.url)}" target="_blank" rel="noopener" style="padding:5px 10px;font-size:13px">열기</a></label>`).join("");
    $("#src-sub").onchange = e => { const c = e.target.closest("input[data-id]"); if (!c) return; const d = store.get(subKey, {}); if (c.checked) d[c.dataset.id] = new Date().toISOString().slice(0, 10); else delete d[c.dataset.id]; store.set(subKey, d); rSources(); };
    $("#src-tabs").innerHTML = [["all", "전체"]].concat(REGION_IDS.map(r => [r, RG[r].name])).map(([k, l]) => `<button class="chip ${srcTab === k ? "on" : ""}" data-t="${k}">${esc(l)}<span class="n">${SRCS.filter(s => k === "all" || s.region === k).length}</span></button>`).join("");
    $("#src-tabs").onclick = e => { const b = e.target.closest(".chip"); if (b) { srcTab = b.dataset.t; rSources(); } };
    const lr = FST.last_run, q = FST.sources?.["gnews-queries"];
    $("#src-run").innerHTML = FST.updated ? `마지막 수집 ${esc(FST.updated)} · 원자료 ${fmt(lr?.raw)}건 → 관련 ${fmt(lr?.relevant)}건 → 신규 ${fmt(lr?.new)}건${q ? ` · 주제 검색어 ${q.queries_ok}/${q.queries}개 정상` : ""}` : "수집 상태는 다음 자동 수집 후 표시됩니다.";
    $("#src-list").innerHTML = SRCS.filter(s => srcTab === "all" || s.region === srcTab).sort((a, b) => REGION_IDS.indexOf(a.region) - REGION_IDS.indexOf(b.region) || (b.rec || 0) - (a.rec || 0)).map(srcCard).join("");
  }

  // ---------- TOPICS ----------
  let tpUnit = "month", tpSel = null;
  function rTopics() {
    const ax = tpUnit === "month" ? TR.months.map(m => m.slice(2).replace("-", ".")) : TR.weeks_label;
    $("#tp-unit").innerHTML = [["month", "월별(최근 24개월)"], ["week", "주별(최근 26주)"]].map(([k, l]) => `<button class="chip ${tpUnit === k ? "on" : ""}" data-u="${k}">${l}</button>`).join("");
    $("#tp-unit").onclick = e => { const b = e.target.closest(".chip"); if (b) { tpUnit = b.dataset.u; rTopics(); } };
    const src = tpUnit === "month" ? TR.m_cats : TR.w_cats;
    chart("c-tp-cats", { legend: { type: "scroll" }, grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true }, xAxis: { type: "category", data: ax }, yAxis: { type: "value", minInterval: 1 },
      series: TAX.cats.map(c => ({ name: c.name, type: "line", smooth: true, symbol: "none", data: src[c.id], itemStyle: { color: c.color }, lineStyle: { width: 2 }, areaStyle: { opacity: .05 } })) });
    const tot = {}; ARTS.forEach(a => (a.cats || []).forEach(c => (tot[c] = (tot[c] || 0) + 1)));
    chart("c-tp-share", { tooltip: { trigger: "item" }, legend: { show: false },
      series: [{ type: "pie", radius: ["45%", "72%"], itemStyle: { borderColor: css("--surface"), borderWidth: 2 }, label: { color: css("--ink-2"), fontSize: 12, formatter: "{b}\n{c}건" },
        data: TAX.cats.map(c => ({ name: c.name, value: tot[c.id] || 0, itemStyle: { color: c.color } })).filter(d => d.value) }] });
    const lk = tpUnit === "month" ? [TR.m_ko, TR.m_en] : [null, null];
    if (tpUnit === "month") chart("c-tp-lang", { xAxis: { type: "category", data: ax }, yAxis: { type: "value", minInterval: 1 }, series: [{ name: "국내", type: "bar", stack: "l", data: lk[0], itemStyle: { color: accent() } }, { name: "해외", type: "bar", stack: "l", data: lk[1], itemStyle: { color: teal() } }] });
    else chart("c-tp-lang", { xAxis: { type: "category", data: ax }, yAxis: { type: "value", minInterval: 1 }, series: [{ name: "전체", type: "bar", data: TR.w_total, itemStyle: { color: accent() } }] });
    const kws = Object.keys(TR.kw_month);
    if (!tpSel) tpSel = kws.slice(0, 5);
    $("#tp-kw").innerHTML = kws.map(k => `<button class="chip ${tpSel.includes(k) ? "on" : ""}" data-k="${esc(k)}">${esc(k)}</button>`).join("");
    $("#tp-kw").onclick = e => { const b = e.target.closest(".chip"); if (!b) return; const k = b.dataset.k; tpSel = tpSel.includes(k) ? tpSel.filter(x => x !== k) : tpSel.concat(k); rTopics(); };
    const ks = tpUnit === "month" ? TR.kw_month : TR.kw_week;
    const pal = ["#2563eb", "#0d9488", "#d97706", "#dc2626", "#7c3aed", "#db2777", "#475569", "#059669", "#0891b2", "#ca8a04"];
    chart("c-tp-kw", { legend: { type: "scroll" }, grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true }, xAxis: { type: "category", data: ax }, yAxis: { type: "value", minInterval: 1 },
      series: tpSel.map((k, i) => ({ name: k, type: "line", smooth: true, data: ks[k], symbolSize: 5, itemStyle: { color: pal[i % pal.length] } })) });
    hbar("c-tp-ents", TR.ents.slice(0, 16).map(([e, n]) => [e, n]), teal());
    hbar("c-tp-src", TR.sources.slice(0, 16), accent());
  }

  // ---------- NETWORK ----------
  const NET_TYPES = ["주제", "키워드", "기관", "군", "해외기관", "기업", "무기체계", "행사"];
  const NET_COL = { "주제": "#0f766e", "키워드": "#2563eb", "기관": "#b45309", "군": "#dc2626", "해외기관": "#7c3aed", "기업": "#db2777", "무기체계": "#475569", "행사": "#0891b2" };
  function rNetwork() {
    const min = +$("#net-min").value;
    const links = TR.net.links.filter(l => l.w >= min);
    const used = new Set(links.flatMap(l => [l.s, l.t]));
    const nodes = TR.net.nodes.filter(n => used.has(n.id));
    const types = NET_TYPES.filter(t => nodes.some(n => n.type === t));
    $("#net-legend").innerHTML = types.map(t => `<span><i style="background:${NET_COL[t]}"></i>${t}</span>`).join("");
    const mx = Math.max(1, ...nodes.map(n => n.n));
    const c = chart("c-net", {
      tooltip: { trigger: "item", formatter: p => p.dataType === "edge" ? `${esc(p.data.sn)} — ${esc(p.data.tn)}: ${p.data.value}회` : `${esc(p.data.name)} (${esc(p.data.t)}) · ${p.data.n}건` },
      legend: { show: false },
      series: [{
        type: "graph", layout: "force", roam: true, draggable: true,
        force: { repulsion: 420, edgeLength: [70, 200], gravity: .12, layoutAnimation: false, friction: .2 },
        label: { show: true, position: "right", fontSize: 11, color: css("--ink-2") },
        labelLayout: { hideOverlap: true },
        emphasis: { focus: "adjacency", lineStyle: { width: 3 } },
        data: nodes.map(n => ({ id: n.id, name: n.name, t: n.type, n: n.n, symbolSize: 8 + 30 * Math.sqrt(n.n / mx), itemStyle: { color: NET_COL[n.type] || "#64748b" } })),
        links: links.map(l => ({ source: l.s, target: l.t, value: l.w, sn: l.s.slice(2), tn: l.t.slice(2), lineStyle: { width: Math.min(6, .6 + l.w * .7), color: css("--muted"), opacity: .35, curveness: .1 } })),
      }],
    });
    c && c.on("click", p => { if (p.dataType === "node") netDetail(p.data); });
    $("#net-min").onchange = rNetwork;
  }
  function netDetail(n) {
    const [k, name] = [n.id[0], n.id.slice(2)];
    const L = ARTS.filter(a => k === "k" ? (a.kw || []).includes(name) : k === "e" ? (a.ents || []).includes(name) : (a.cats || []).includes(name));
    const el = $("#net-detail"); el.hidden = false;
    el.innerHTML = `<div class="sec-head"><h2>${esc(n.name)} <span class="pill">${esc(n.t)}</span> 관련 기사 ${L.length}건</h2></div><div class="cards">${L.slice(0, 20).map(a => card(a, { compact: true })).join("")}</div>`;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // ---------- PROJECT ----------
  let pjAxis = "ram";
  function rProject() {
    const ms = TR.months.slice(-12);
    $("#pj-cards").innerHTML = TAX.axes.map(a => {
      const L = ARTS.filter(x => (x.axes || []).includes(a.id));
      const last = L[0];
      return `<div class="axc ${pjAxis === a.id ? "on" : ""}" data-a="${a.id}" role="button" tabindex="0"><div class="cap-k">AXIS · ${a.id.toUpperCase()}</div><h3>${esc(a.name)}</h3><div class="v">${fmt(L.length)}<span class="note"> 건</span></div><div class="note">최근: ${last ? esc(last.date) + " · " + esc(last.source) : "—"}</div><div class="spark" id="sp-${a.id}"></div></div>`;
    }).join("");
    $("#pj-cards").onclick = e => { const c = e.target.closest(".axc"); if (c) { pjAxis = c.dataset.a; rProject(); } };
    const pal = { ram: "#059669", parts: "#d97706", manpower: "#dc2626" };
    TAX.axes.forEach(a => chart("sp-" + a.id, { grid: { left: 0, right: 0, top: 4, bottom: 0 }, legend: { show: false }, tooltip: { show: false }, xAxis: { type: "category", show: false, data: ms }, yAxis: { type: "value", show: false }, series: [{ type: "bar", data: TR.m_axes[a.id].slice(-12), itemStyle: { color: pal[a.id] || accent(), opacity: .8 }, barWidth: "60%" }] }));
    chart("c-pj-trend", { xAxis: { type: "category", data: TR.months.map(m => m.slice(2).replace("-", ".")) }, yAxis: { type: "value", minInterval: 1 },
      series: TAX.axes.map(a => ({ name: a.name, type: "line", smooth: true, data: TR.m_axes[a.id], itemStyle: { color: pal[a.id] }, symbolSize: 5 })) });
    const ax = AX[pjAxis];
    $("#pj-tabs").innerHTML = TAX.axes.map(a => `<button class="chip ${pjAxis === a.id ? "on" : ""}" data-a="${a.id}">${esc(a.name)}</button>`).join("");
    $("#pj-tabs").onclick = e => { const b = e.target.closest(".chip"); if (b) { pjAxis = b.dataset.a; rProject(); } };
    const L = ARTS.filter(x => (x.axes || []).includes(pjAxis));
    const kc = {}, ec = {};
    L.forEach(a => { (a.kw || []).forEach(k => (kc[k] = (kc[k] || 0) + 1)); (a.ents || []).forEach(k => (ec[k] = (ec[k] || 0) + 1)); });
    const kp = Object.entries(kc).sort((a, b) => b[1] - a[1]);
    $("#pj-kw-h").textContent = `‘${ax.name}’ 기사에 함께 나온 키워드`;
    hbar("c-pj-kw", kp.slice(0, 12), pal[pjAxis]);
    const ko = L.filter(a => a.lang === "ko").length, en = L.length - ko;
    const ep = Object.entries(ec).sort((a, b) => b[1] - a[1]).slice(0, 4).map(e => e[0]);
    const recent = L.filter(a => a.date >= new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10)).length;
    const ins = [];
    ins.push(`누적 <b>${L.length}건</b>(국내 ${ko} · 해외 ${en}), 최근 90일 <b>${recent}건</b>.`);
    if (kp.length) ins.push(`가장 자주 함께 나온 키워드는 <b>${kp.slice(0, 3).map(k => esc(k[0])).join(", ")}</b>입니다. 과제의 입력 데이터·방법론 키워드로 참고할 만합니다.`);
    if (ep.length) ins.push(`주로 언급된 기관·기업: ${ep.map(esc).join(", ")}.`);
    if (en > ko) ins.push(`해외 기사가 더 많습니다. 국내 적용 사례가 아직 적다는 신호일 수 있어, 해외 사례(DLA, 미 육군 등)를 비교 기준으로 쓰기 좋습니다.`);
    else if (ko) ins.push(`국내 기사 비중이 높아 국내 정책·사업 흐름과 직접 연결해 설명하기 좋습니다.`);
    if (pjAxis === "manpower") ins.push(`병력 감소 관련 기사는 정비소요인력 예측의 필요성을 설명하는 근거로 쓸 수 있습니다.`);
    if (pjAxis === "parts") ins.push(`수리부속 상호융통·재고·공급망 기사는 수요예측 결과를 어디에 쓰는지(활용 시나리오) 보여 주는 근거가 됩니다.`);
    if (pjAxis === "ram") ins.push(`가동률·예지정비 기사는 RAM 지표(신뢰도·가용도)를 예측 모델의 목표 변수로 잡는 근거가 됩니다.`);
    $("#pj-ins").innerHTML = ins.map(x => `<li>${x}</li>`).join("");
    $("#pj-list-h").textContent = `‘${ax.name}’ 관련 기사 ${L.length}건`;
    $("#pj-list").innerHTML = L.slice(0, 40).map(a => card(a)).join("") || '<div class="empty">관련 기사가 없습니다.</div>';
  }

  // ---------- SYSTEM ----------
  function rSystem() {
    if (rendered.system && $("#sysmap").innerHTML) return;
    const legacy = ["국방군수지휘", "국방탄약", "국방물자", "육군 장비정비", "해군 장비정비", "공군 장비정비"];
    const fn = ["재고·거래·단가 데이터 표준화", "탄약·물자 통합 관리", "3군 공통 군수지원", "전시·훈련 체계 별도 운영"];
    const W = 900, rowH = 46;
    let s = `<svg viewBox="0 0 ${W} 330" role="img" aria-label="6개 군수정보체계가 국방군수통합정보체계로 통합되는 구조">`;
    legacy.forEach((t, i) => {
      const y = 22 + i * rowH;
      s += `<rect x="10" y="${y}" width="190" height="34" rx="6" fill="var(--surface-2)" stroke="var(--line)"/><text x="105" y="${y + 22}" text-anchor="middle" font-size="14" fill="var(--ink)">${t}</text>`;
      s += `<path d="M200 ${y + 17} C 290 ${y + 17}, 290 165, 352 165" fill="none" stroke="var(--accent)" stroke-opacity=".5" stroke-width="1.5"/>`;
      s += `<circle r="3" fill="var(--teal)"><animateMotion dur="${2.2 + i * .25}s" repeatCount="indefinite" path="M200 ${y + 17} C 290 ${y + 17}, 290 165, 352 165"/></circle>`;
    });
    s += `<rect x="352" y="96" width="210" height="138" rx="10" fill="var(--accent)" opacity=".1"/><rect x="352" y="96" width="210" height="138" rx="10" fill="none" stroke="var(--accent)" stroke-width="1.6"/>`;
    s += `<text x="457" y="150" text-anchor="middle" font-size="17" font-weight="700" fill="var(--accent)">국방군수통합</text><text x="457" y="174" text-anchor="middle" font-size="17" font-weight="700" fill="var(--accent)">정보체계</text><text x="457" y="200" text-anchor="middle" font-size="12" fill="var(--muted)">웹 기반 단일체계 · 2020.7</text>`;
    fn.forEach((t, i) => {
      const y = 50 + i * 62;
      s += `<path d="M562 165 C 620 165, 620 ${y + 17}, 680 ${y + 17}" fill="none" stroke="var(--teal)" stroke-opacity=".6" stroke-width="1.5"/>`;
      s += `<rect x="680" y="${y}" width="210" height="34" rx="6" fill="var(--surface)" stroke="var(--teal)"/><text x="785" y="${y + 22}" text-anchor="middle" font-size="13" fill="var(--ink)">${t}</text>`;
    });
    s += `<text x="105" y="318" text-anchor="middle" font-size="12" fill="var(--muted)">통합 이전: 기능·군별 6개 체계</text><text x="785" y="318" text-anchor="middle" font-size="12" fill="var(--muted)">통합 효과(보도 기준)</text></svg>`;
    $("#sysmap").innerHTML = s;
    const tl = [
      ["2014.11", "국방부, 296억원을 들여 흩어진 군수정보시스템을 웹 기반으로 통합하는 사업 추진 보도", "https://www.etnews.com/20141125000273", "전자신문"],
      ["2020.07", "국방군수지휘·탄약·물자·육해공군 장비정비 6개 체계를 단일체계로 통합해 전력화 발표", "https://www.ajunews.com/view/20200727100247802", "아주경제"],
      ["2020.08", "구축 사업자 KCC정보통신, 정당한 사업 대가 지급 요구 보도", "https://zdnet.co.kr/view/?no=20200803180927", "지디넷코리아"],
      ["2025.12", "2026년 국방AI 예산 1,244억원(2025년 283억원)으로 확대", "https://www.korea.kr/news/policyNewsView.do?newsId=148956958", "정책브리핑"],
      ["2026.04", "국방부 ‘AX 스프린트’: 2027년까지 400억원·20개 과제, 장비 수명 예측 등 포함", "https://www.hankyung.com/article/202604309027i", "한국경제"],
      ["2026.09", "국방 AI 아이디어 경연에서 ‘수리부속 상호융통 중개 AI’ 우수상", "https://www.fnnews.com/news/202609091101324398", "파이낸셜뉴스"],
    ];
    $("#sys-cases").innerHTML = CASES.map(caseHTML).join("");
    $("#sys-tl").innerHTML = tl.map(([w, t, u, src]) => `<li><div class="when">${w}</div><p>${esc(t)} <a href="${u}" target="_blank" rel="noopener">${esc(src)}</a></p></li>`).join("");
    $("#sys-kpi").innerHTML = [["13,000+", "재고번호 품목"], ["8,500+", "거래단위 품목"], ["273,000+", "단가 품목"]].map(([v, l]) => `<div class="kpi"><div class="v" style="font-size:22px">${v}</div><div class="l">${l}</div></div>`).join("");
    $("#sys-global").innerHTML = [
      ["미 F-35", "노후·사이버 취약점이 있는 ALIS를 클라우드 기반 ODIN으로 전환(4,760만 달러 발주, 2026.2)", "https://militaryaerospace.com/computers/article/55357534/lockheed-martin-lockheed-martin-to-handle-logistics-and-mission-planning-software-for-f-35-jet-fighter-bomber"],
      ["미 육군", "AI 정비 지원 도구 AIAM을 Vantage 데이터 플랫폼으로 이전·정식 가동(2026.3)", "https://www.army.mil/article/290606/artificial_intelligence_assisted_maintenance_making_strides_in_fy26"],
      ["미 DLA", "4개 공급망 디지털화, 2026년 9월까지 계획 지원 정확도 85% 목표(2026.4)", "https://www.dla.mil/About-DLA/News/News-Article-View/Article/4459715/dla-troop-support-begins-journey-to-predictive-data-with-ai-integration/"],
      ["미 국방부", "DIU 통해 합동 군수지속 결정 도구(JDST)로 공급망 취약점 예측(2026)", "https://federalnewsnetwork.com/army/2026/08/dod-building-ai-tools-to-predict-mitigate-risks-to-sustainment-supply-chain/"],
    ].map(([k, t, u]) => `<li><b>${k}</b> — ${esc(t)} <a href="${u}" target="_blank" rel="noopener">원문</a></li>`).join("");
    const ext = [
      ["무기체계 신뢰도(RAM)", ["정비 이력·고장 데이터로 MTBF·가용도 산출", "예지정비(PHM)·상태기반정비로 정비 시점 예측", "디지털 트윈 기반 정비 훈련"], "근거 기사: 육군 MRO 세미나(2026.6), DX KOREA AI MRO 테마관(2026.3), Armscor(2026.10)"],
      ["수리부속 수요예측", ["재고번호·거래 데이터 기반 소모 패턴 학습", "부대 간 상호융통 추천", "공급망 병목 사전 예측·대체 공급원 추천"], "근거 기사: 수리부속 상호융통 AI(2026.9), 국방 AI 리더스 포럼(2026.4), DLA(2026.4)"],
      ["정비소요인력 예측", ["병력 감소(2040년 35만 명 예상) 반영", "정비 수요 예측값 → 직종·숙련도별 인력 산정", "AI 에이전트로 반복 행정 자동화"], "근거 기사: AX 스프린트(2026.4), 스마트 정예강군(2026.9), 장병 AI 비서(2026.10)"],
    ];
    $("#sys-ext").innerHTML = ext.map(([h, li, ev]) => `<div><h3>${h}</h3><ul>${li.map(x => `<li>${esc(x)}</li>`).join("")}</ul><div class="ev">${esc(ev)}</div></div>`).join("");
  }

  // ---------- SEARCH ----------
  let sPage = 0;
  function rSearch() {
    if (!$("#s-cat").options.length) {
      $("#s-cat").innerHTML = `<option value="">전체</option>` + TAX.cats.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join("");
      $("#s-axis").innerHTML = `<option value="">전체</option>` + TAX.axes.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join("");
      $("#s-region").innerHTML = `<option value="">전체</option>` + REGION_IDS.map(r => `<option value="${r}">${esc(RG[r].name)}</option>`).join("");
      $("#s-dom").innerHTML = `<option value="">전체</option>` + DOM_IDS.map(d => `<option value="${d}">${esc(DM[d].name)}</option>`).join("") + `<option value="none">분야 미분류</option>`;
      $("#s-plat").innerHTML = `<option value="">전체</option>` + PL_IDS.map(p => `<option value="${p}">${esc(PL[p]?.name || p)}</option>`).join("") + `<option value="etc">기타·공통(세부 미분류)</option>`;
      ["s-q", "s-cat", "s-axis", "s-lang", "s-from", "s-to", "s-sort", "s-pin", "s-region", "s-dom", "s-kind", "s-plat"].forEach(id => $("#" + id).addEventListener("input", () => { sPage = 0; drawSearch(); }));
      $("#s-csv").onclick = csv;
    }
    drawSearch();
  }
  function searchRows() {
    const rg = $("#s-region").value, dm = $("#s-dom").value, kd = $("#s-kind").value, pl = $("#s-plat").value;
    const q = $("#s-q").value.trim().toLowerCase(), c = $("#s-cat").value, x = $("#s-axis").value, l = $("#s-lang").value, f = $("#s-from").value, t = $("#s-to").value, pin = $("#s-pin").checked;
    let L = ARTS.filter(a => (!q || `${a.title} ${a.summary} ${a.ai_sum || ""} ${a.source} ${(a.kw || []).join(" ")}`.toLowerCase().includes(q)) && (!c || (a.cats || []).includes(c)) && (!x || (a.axes || []).includes(x)) && (!l || (l === "ko" ? a.lang === "ko" : a.lang !== "ko")) && (!f || a.date >= f) && (!t || a.date <= t) && (!pin || a.pin) && (!rg || a.region === rg) && (!dm || (dm === "none" ? !(a.domains || []).length : (a.domains || []).includes(dm))) && (!kd || (a.kind || "news") === kd) && (!pl || inPlat(a, pl)));
    const s = $("#s-sort").value;
    if (s === "old") L = L.slice().reverse(); else if (s === "score") L = L.slice().sort((a, b) => (b.score || 0) - (a.score || 0));
    return L;
  }
  function drawSearch() {
    const L = searchRows(), per = 30, pages = Math.max(1, Math.ceil(L.length / per));
    sPage = Math.min(sPage, pages - 1);
    $("#s-info").textContent = `${fmt(L.length)}건 / 전체 ${fmt(ARTS.length)}건`;
    $("#s-list").innerHTML = L.slice(sPage * per, sPage * per + per).map(a => card(a)).join("") || '<div class="empty">조건에 맞는 기사가 없습니다.</div>';
    $("#s-pager").innerHTML = pages > 1 ? `<button class="navbtn" ${sPage ? "" : "disabled"} id="sp-p">‹</button><span class="mono">${sPage + 1} / ${pages}</span><button class="navbtn" ${sPage < pages - 1 ? "" : "disabled"} id="sp-n">›</button>` : "";
    $("#sp-p") && ($("#sp-p").onclick = () => { sPage--; drawSearch(); });
    $("#sp-n") && ($("#sp-n").onclick = () => { sPage++; drawSearch(); });
  }
  function csv() {
    const L = searchRows(), q = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [["날짜", "지역", "분야", "유형", "언어", "매체", "제목", "요약", "주제", "과제축", "키워드", "URL"]].concat(L.map(a => [a.date, RG[a.region]?.name || "", (a.domains || []).map(d => DM[d]?.name).join("|"), ({ contract: "사업·계약", policy: "정책·보고서" })[a.kind] || "뉴스", a.lang === "ko" ? "국문" : "영문", a.source, a.title, a.summary, (a.cats || []).map(catName).join("|"), (a.axes || []).map(x => AX[x]?.name).join("|"), (a.kw || []).join("|"), a.url]));
    const blob = new Blob(["﻿" + rows.map(r => r.map(q).join(",")).join("\n")], { type: "text/csv" });
    const u = URL.createObjectURL(blob), el = document.createElement("a"); el.href = u; el.download = `군수뉴스_${today()}.csv`; el.click(); setTimeout(() => URL.revokeObjectURL(u), 1000);
  }

  // ---------- DB ----------
  let dbTab = "pinned";
  const GH_DEF = { owner: "JaewoonAhn-HRnews", repo: "Logistics-Information-System", branch: "main" };
  function ghCfg() { const c = Object.assign({}, GH_DEF, store.get("lis-gh", {})); c.token = store.get("lis-gh-token", "") || sessionStorage.getItem("lis-gh-token") || ""; return c; }
  function rDB() {
    const c = ghCfg();
    ["owner", "repo", "branch"].forEach(k => ($("#gh-" + k).value = c[k]));
    $("#gh-token").value = c.token; $("#gh-remember").checked = !!store.get("lis-gh-token", "");
    if (!rDB._bound) {
      rDB._bound = true;
      const saveCfg = () => { store.set("lis-gh", { owner: $("#gh-owner").value.trim(), repo: $("#gh-repo").value.trim(), branch: $("#gh-branch").value.trim() || "main" }); const t = $("#gh-token").value.trim(); if ($("#gh-remember").checked) store.set("lis-gh-token", t); else { store.del("lis-gh-token"); try { sessionStorage.setItem("lis-gh-token", t); } catch { /* */ } } };
      ["gh-owner", "gh-repo", "gh-branch", "gh-token", "gh-remember"].forEach(id => $("#" + id).addEventListener("change", saveCfg));
      $("#gh-test").onclick = async () => { saveCfg(); const r = await gh("GET", ""); $("#gh-msg").textContent = r.ok ? "연결됨: " + r.data.full_name : "연결 실패: " + r.msg; };
      $("#gh-save").onclick = async () => { saveCfg(); await saveGH(); };
      $("#gh-run").onclick = async () => { saveCfg(); const r = await gh("POST", "/actions/workflows/update-news.yml/dispatches", { ref: ghCfg().branch, inputs: { days: "3" } }); $("#gh-msg").textContent = r.ok ? "수집을 시작했습니다. 3~5분 뒤 새로고침하세요." : "실행 실패: " + r.msg; };
      $("#db-export").onclick = () => { const b = new Blob([JSON.stringify(db(), null, 1)], { type: "application/json" }); const u = URL.createObjectURL(b), a = document.createElement("a"); a.href = u; a.download = `lis-db_${today()}.json`; a.click(); };
      $("#db-import").onchange = async e => { const f = e.target.files[0]; if (!f) return; try { const d = JSON.parse(await f.text()); if (!d.overrides || !d.added) throw 0; DBW = Object.assign({ changelog: { log: [] } }, d); DBW._pending = (DBW._pending || 0) + 1; store.set("lis-db-work", DBW); applyDB(); rDB(); toast("가져왔습니다(로컬)."); } catch { toast("올바른 DB 파일이 아닙니다."); } };
      $("#db-discard").onclick = () => { if (!DBW) return; DBW = null; store.del("lis-db-work"); applyDB(); rDB(); toast("로컬 변경을 취소했습니다."); };
      $("#f-date").value = today();
      const auto = () => { const c2 = classify(`${$("#f-title").value} ${$("#f-summary").value}`); $("#f-auto").textContent = c2.cats.length ? `자동 분류: ${c2.cats.map(catName).join(", ")}${c2.axes.length ? " · 과제축: " + c2.axes.map(x => AX[x].name).join(", ") : ""}` : "요약을 입력하면 주제·키워드가 자동으로 붙습니다."; };
      $("#f-title").addEventListener("input", auto); $("#f-summary").addEventListener("input", auto);
      $("#add-form").onsubmit = e => {
        e.preventDefault();
        const a = { title: $("#f-title").value.trim(), url: $("#f-url").value.trim(), date: $("#f-date").value, source: $("#f-source").value.trim() || new URL($("#f-url").value).hostname, lang: $("#f-lang").value, summary: $("#f-summary").value.trim() };
        a.id = "m" + Math.abs([...a.title].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7)).toString(36);
        a.ts = a.date + "T09:00"; Object.assign(a, classify(`${a.title} ${a.summary}`)); if ($("#f-region").value) { a.region = $("#f-region").value; a.hint = a.region; } a.origin = "manual"; a.also = []; a.score = 5;
        if (BYID[a.id]) { toast("이미 있는 기사입니다."); return; }
        mutate(w => w.added.articles.unshift(a), "추가", a.id, a.title);
        e.target.reset(); $("#f-date").value = today(); toast("추가했습니다(로컬). GitHub에 저장하면 모두에게 반영됩니다.");
      };
      $("#db-tabs").onclick = e => { const b = e.target.closest(".chip"); if (b) { dbTab = b.dataset.t; drawDBList(); } };
      $("#db-list").addEventListener("click", e => { const b = e.target.closest("[data-unhide]"); if (b) { const id = b.dataset.unhide; mutate(w => { w.overrides.hidden = w.overrides.hidden.filter(x => x !== id); }, "숨김 해제", id, BYID[id]?.title); } });
    }
    const n = pendingCount();
    $("#db-status").innerHTML = n ? `<b style="color:var(--warn)">저장 안 된 변경 ${n}건</b> <span class="note">이 브라우저에만 있습니다</span>` : `<span class="note">저장소와 같습니다</span>`;
    const log = db().changelog.log || [];
    $("#db-log").innerHTML = `<tr><th>일시</th><th>작업</th><th>대상</th></tr>` + (log.slice(0, 60).map(l => `<tr><td class="mono">${esc(l.at)}</td><td>${esc(l.act)}</td><td>${esc(l.title || l.id)}</td></tr>`).join("") || `<tr><td colspan="3" class="note">이력 없음</td></tr>`);
    drawDBList();
  }
  function drawDBList() {
    const ov = db().overrides;
    const tabs = [["pinned", "중요 표시", ov.pinned.length], ["notes", "메모", Object.keys(ov.notes).length], ["added", "직접 추가", db().added.articles.length], ["hidden", "숨김", ov.hidden.length]];
    $("#db-tabs").innerHTML = tabs.map(([k, l, n]) => `<button class="chip ${dbTab === k ? "on" : ""}" data-t="${k}">${l}<span class="n">${n}</span></button>`).join("");
    let html = "";
    if (dbTab === "pinned") html = ov.pinned.map(id => card(BYID[id])).join("");
    if (dbTab === "notes") html = Object.keys(ov.notes).map(id => card(BYID[id])).join("");
    if (dbTab === "added") html = db().added.articles.map(a => card(BYID[a.id] || a)).join("");
    if (dbTab === "hidden") html = ov.hidden.map(id => { const a = BYID[id]; return a ? `<div class="card compact"><div class="card-top"><span class="src">${esc(a.source)}</span><span class="mono">${esc(a.date)}</span></div><div class="card-title">${esc(a.title)}</div><div><button class="btn ghost" data-unhide="${id}">숨김 해제</button></div></div>` : ""; }).join("");
    $("#db-list").innerHTML = html || '<div class="empty">항목이 없습니다.</div>';
  }
  async function gh(method, path, body) {
    const c = ghCfg(); if (!c.token) return { ok: false, msg: "토큰을 입력하세요" };
    try {
      const r = await fetch(`https://api.github.com/repos/${c.owner}/${c.repo}${path}`, { method, headers: { Authorization: `Bearer ${c.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      const data = r.status === 204 ? {} : await r.json().catch(() => ({}));
      return r.ok ? { ok: true, data } : { ok: false, msg: `${r.status} ${data.message || ""}`, status: r.status };
    } catch (e) { return { ok: false, msg: String(e) }; }
  }
  const b64 = s => btoa(unescape(encodeURIComponent(s)));
  async function saveGH() {
    if (!DBW) { $("#gh-msg").textContent = "저장할 변경이 없습니다."; return; }
    const c = ghCfg(); $("#gh-save").disabled = true; $("#gh-msg").textContent = "저장 중…";
    const w = JSON.parse(JSON.stringify(DBW)); delete w._pending;
    const files = { "data/db/added.json": w.added, "data/db/overrides.json": w.overrides, "data/db/changelog.json": { log: (w.changelog.log || []).slice(0, 500) } };
    for (const [p, obj] of Object.entries(files)) {
      const g = await gh("GET", `/contents/${p}?ref=${c.branch}`);
      const r = await gh("PUT", `/contents/${p}`, { message: `데이터 관리: ${p.split("/").pop()} 갱신`, content: b64(JSON.stringify(obj, null, 1) + "\n"), branch: c.branch, sha: g.ok ? g.data.sha : undefined });
      if (!r.ok) { $("#gh-msg").textContent = `저장 실패(${p}): ${r.msg}`; $("#gh-save").disabled = false; return; }
    }
    DBS = w; DBW = null; store.del("lis-db-work"); applyDB(); rDB();
    $("#gh-save").disabled = false; $("#gh-msg").textContent = "저장했습니다. 1~3분 뒤 정리 작업이 끝나면 집계에도 반영됩니다.";
  }

  // ---------- ABOUT ----------
  function rAbout() {
    $("#ab-q").innerHTML = `<h3>국문</h3><div class="chips small" style="margin:6px 0 10px">${TAX.queries.ko.map(q => `<span class="chip">${esc(q)}</span>`).join("")}</div><h3>영문</h3><div class="chips small" style="margin-top:6px">${TAX.queries.en.map(q => `<span class="chip">${esc(q)}</span>`).join("")}</div>`;
    $("#ab-cats").innerHTML = `<div class="chips small" style="margin-top:6px">${TAX.cats.map(c => `<span class="chip"><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${c.color};margin-right:6px"></i>${esc(c.name)}</span>`).join("")}</div>`;
  }

  // ---------- boot ----------
  load().then(ok => {
    if (!ok) return;
    $("#boot").hidden = true;
    $("#upd").textContent = "갱신 " + IDX.updated;
    route();
  });
})();
