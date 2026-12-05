"""주간 보고서 PPT를 저장소에 남기기(reports/주차.pptx).

사이트의 'PPT 파일로 다운로드'와 같은 코드로 만들도록, 로컬 서버에 사이트를 띄우고 헤드리스 브라우저(Playwright)로
보고서 게시판의 PPT 버튼을 눌러 받은 파일을 저장합니다. 이번 주(진행 중)와 아직 PPT가 없는 확정 주를 최대 4개까지 처리.
"""
import asyncio
import functools
import http.server
import json
import socketserver
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
IDX = ROOT / "data" / "reports" / "index.json"


def serve():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    h.log_message = lambda *a, **k: None
    srv = socketserver.TCPServer(("127.0.0.1", 0), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


async def run(keys, port):
    from playwright.async_api import async_playwright
    done = []
    async with async_playwright() as p:
        b = await p.chromium.launch()
        pg = await b.new_page(viewport={"width": 1500, "height": 1000}, accept_downloads=True)
        for k in keys:
            try:
                await pg.goto(f"http://127.0.0.1:{port}/#reports/{k}")
                await pg.wait_for_selector("#wb-ppt", timeout=30000)
                await pg.wait_for_timeout(1500)
                async with pg.expect_download(timeout=90000) as d:
                    await pg.click("#wb-ppt")
                dl = await d.value
                out = ROOT / "reports" / f"{k}.pptx"
                await dl.save_as(str(out))
                done.append(k)
                print(f"- PPT 저장: reports/{k}.pptx ({out.stat().st_size // 1024} KB)")
            except Exception as e:  # noqa: BLE001
                print(f"  ! PPT 저장 실패({k}): {e}", file=sys.stderr)
        await b.close()
    return done


def main():
    idx = json.loads(IDX.read_text(encoding="utf-8"))
    items = idx.get("items", [])
    keys = [r["key"] for r in items if not r.get("final")][:1]
    keys += [r["key"] for r in items if r.get("final") and not (ROOT / "reports" / f"{r['key']}.pptx").exists()][:3]
    if not keys:
        print("- PPT 저장: 할 일 없음")
        return
    srv = serve()
    done = asyncio.run(run(keys, srv.server_address[1]))
    srv.shutdown()
    for r in items:
        if (ROOT / "reports" / f"{r['key']}.pptx").exists():
            r["ppt"] = f"reports/{r['key']}.pptx"
    IDX.write_text(json.dumps(idx, ensure_ascii=False, indent=1), encoding="utf-8")
    # GitHub 게시판 표에도 PPT 링크
    md = ROOT / "reports" / "README.md"
    if md.exists():
        t = md.read_text(encoding="utf-8")
        for r in items:
            if r.get("ppt"):
                a = f"[{r['week']}]({r['key']}.md)"
                if a in t and f"{r['key']}.pptx" not in t:
                    t = t.replace(a, f"{a} · [PPT]({r['key']}.pptx)")
        md.write_text(t, encoding="utf-8")


if __name__ == "__main__":
    main()
