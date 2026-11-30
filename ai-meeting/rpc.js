/* AI 회의방 — 서버 연결 (음성 회의·정기 회의 공용). 브라우저 전용.
   설정 찾는 순서: PC 서버가 넣어 준 window.AIM_LOCAL → 링크의 #api=…&t=… → 브라우저에 저장된 설정 */
(function (root) {
  "use strict";
  const L = root.AIM_LOGIC;
  const store = {
    get(k, d) { try { const v = localStorage.getItem("aim_" + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem("aim_" + k, JSON.stringify(v)); return true; } catch (e) { return false; } }, // 저장 공간 부족 등
  };
  const originalHref = location.href; // 카카오톡 → 크롬 열기 링크용 (# 설정 포함)
  const isPC = !!root.AIM_LOCAL;
  let cfg = null, setupMsg = "";
  if (isPC) cfg = root.AIM_LOCAL;
  else {
    const fromHash = L.parseHashConfig(location.hash);
    if (fromHash && !fromHash.error) {
      cfg = fromHash;
      if (!store.set("cfg", cfg)) setupMsg = "이 브라우저에 접속 설정을 저장하지 못했어요(저장 공간 부족·시크릿 창). 다음에는 링크로 다시 들어와야 해요.";
    } else if (fromHash && fromHash.error) setupMsg = fromHash.error;
    // 접속 설정(#api=…&t=…)만 주소창에서 지움 — 회의 주소(#/meeting/…)는 남겨 새로고침해도 같은 회의로 (M2 계획 (6)-12 10번)
    // 단, 카카오톡 안에서는 지우지 않음 — 카카오톡 '다른 브라우저로 열기'가 지금 주소를 크롬으로 넘기므로, 지우면 크롬에 코드가 안 감(2026-12-01 실제로 겪음)
    const inKakao = /KAKAOTALK/i.test((root.navigator && root.navigator.userAgent) || "");
    if (fromHash && !inKakao) { try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { /* 무시 */ } }
    if (!cfg) { const c = store.get("cfg", null); if (c && L.validApi(c.api) && c.t) cfg = c; }
  }

  function timeoutFor(body) {
    if (body.action === "rg") return /^meeting\.(round|save)$|^design\.start$|^import$|^export$|^backup\./.test(body.op || "") ? 420000 : 120000;
    return body.action === "diagnose" || body.action === "save" ? 240000 : 100000;
  }

  async function api(body, opt) {
    if (!cfg) throw new Error("서버 연결 설정이 필요해요.");
    const ctrl = new AbortController();
    let timedOut = false;
    const outer = opt && opt.signal;
    if (outer) { if (outer.aborted) ctrl.abort(); else outer.addEventListener("abort", () => ctrl.abort(), { once: true }); }
    const tmo = setTimeout(() => { timedOut = true; ctrl.abort(); }, (opt && opt.timeout) || timeoutFor(body));
    try {
      const r = await fetch(cfg.api, {
        method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(Object.assign({ token: cfg.t }, body)), signal: ctrl.signal,
      });
      let j;
      try { j = await r.json(); } catch (e) {
        if ((e && e.name === "AbortError") || ctrl.signal.aborted) { const ae = new Error("취소됨"); ae.name = "AbortError"; throw ae; }
        throw new Error("서버 응답을 읽을 수 없어요 (HTTP " + r.status + ")");
      }
      return j;
    } catch (e) {
      if (timedOut) throw new Error("서버 응답이 너무 늦어요");
      if (e && e.name === "AbortError") throw e;
      if (e instanceof TypeError) throw new Error(isPC ? "PC 서버에 연결할 수 없어요. 검은 창(실행.bat)이 켜져 있는지 확인해 주세요." : "인터넷 연결을 확인해 주세요.");
      throw e;
    } finally { clearTimeout(tmo); }
  }

  /** 정기 회의 요청: 오류는 throw (err.kind, err.current 포함) */
  async function rg(op, args, opt) {
    const r = await api({ action: "rg", op, args: args || {} }, opt);
    if (r && r.error) { const e = new Error(r.error); e.kind = r.kind; e.current = r.current; throw e; }
    return r;
  }

  root.AIM_RPC = {
    store, api, rg, isPC, originalHref,
    get cfg() { return cfg; }, set cfg(v) { cfg = v; }, get setupMsg() { return setupMsg; },
  };
})(typeof self !== "undefined" ? self : this);
