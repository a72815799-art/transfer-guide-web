/* AI 회의방 정기 회의 — 화면 (브라우저 전용). 서버 요청은 AIM_RPC.rg(op, args) */
(function () {
  "use strict";
  const G = window.AIM_REG, R = window.AIM_RPC, esc = G.esc;
  const view = document.getElementById("view");
  const PROVIDERS = ["claude", "gpt", "gemini"];
  let busy = false;

  /* ---------- 공통 ---------- */
  function toast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg; t.style.display = "block";
    clearTimeout(toast._t); toast._t = setTimeout(() => { t.style.display = "none"; }, 3500);
  }
  function setTitle(t) { document.getElementById("title").textContent = t; document.title = t + " · AI 회의방"; }
  function showError(e, where) {
    const box = document.createElement("div");
    box.className = "card err";
    box.textContent = "⚠️ " + (e && e.message ? e.message : String(e));
    (where || view).prepend(box);
    box.scrollIntoView({ block: "nearest" });
  }
  async function call(op, args, opt) {
    return R.rg(op, args, opt);
  }
  function download(name, text, type) {
    const blob = new Blob([text], { type: type || "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function guard(fn) { // 버튼 두 번 누름 방지
    return async function (ev) {
      if (busy) return;
      busy = true;
      const btn = ev && ev.currentTarget;
      if (btn) btn.disabled = true;
      try { await fn.apply(this, arguments); } catch (e) { if (e.name !== "AbortError") showError(e); }
      finally { busy = false; if (btn && btn.isConnected) btn.disabled = false; }
    };
  }
  function h(html) { const d = document.createElement("div"); d.innerHTML = html; return d; }

  /* ---------- 라우팅 (#/home, #/series/ID, #/meeting/ID) ---------- */
  let navSeq = 0;
  async function route() {
    const my = ++navSeq; // 화면에 들어올 때마다 번호 — 옛 요청의 성공·실패가 새 화면을 건드리지 않게
    view.onclick = null;
    clearTimeout(poll);
    const p = (location.hash || "#/home").slice(2).split("/");
    try {
      if (!R.cfg) { view.innerHTML = '<div class="card">서버 연결 설정이 필요해요. <a href="index.html">음성 회의 화면</a>에서 받은 링크로 먼저 들어와 주세요.</div>'; return; }
      if (p[0] === "design") await showDesign();
      else if (p[0] === "series" && p[1]) await showSeries(p[1]);
      else if (p[0] === "meeting" && p[1]) await showMeeting(p[1]);
      else await showHome();
    } catch (e) { if (my === navSeq) { view.innerHTML = ""; showError(e); } }
    if (my === navSeq) window.scrollTo(0, 0);
  }
  window.addEventListener("hashchange", route);

  /* ======================= 첫 화면 ======================= */
  const ticket = () => { const my = navSeq; return () => my === navSeq; }; // 조회 시작 때의 화면이 아직 그대로인지
  const here = path => (location.hash || "#/home") === path || (path === "#/home" && !/^#\/(series|meeting)\//.test(location.hash));

  async function showHome() {
    const still = ticket();
    const [hm, tp] = await Promise.all([call("home"), call("templates")]);
    if (!still() || !here("#/home")) return; // 그 사이 다른 화면으로 갔음
    setTitle("📅 정기 회의");
    const item = x => `<li><a href="#/series/${esc(x.series_id || x.id)}"><b>${esc(x.title)}</b></a>
      <span class="pill">${esc(x.cadence)}</span> <span class="muted">${esc(x.next_date || "")} (${esc(G.dueText(x.next_date, hm.today))})</span>
      ${x.live_meeting ? `<a class="pill warn" href="#/meeting/${esc(x.live_meeting)}">진행 중인 회의 이어서</a>` : ""}</li>`;
    const pct = hm.cap_krw ? Math.min(100, Math.round(hm.month_spent_krw / hm.cap_krw * 100)) : 100;
    view.innerHTML = `
      <div class="grid">
        <div class="card"><h2>오늘 할 회의</h2>${hm.today_meetings.length ? `<ul class="list">${hm.today_meetings.map(item).join("")}</ul>` : '<p class="muted">오늘 예정된 회의가 없어요.</p>'}</div>
        <div class="card"><h2>밀린 회의</h2>${hm.overdue.length ? `<ul class="list">${hm.overdue.map(item).join("")}</ul>` : '<p class="muted">밀린 회의가 없어요.</p>'}</div>
        <div class="card"><h2>확인할 실험</h2>${hm.experiments_to_check.length ? `<ul class="list">${hm.experiments_to_check.map(x => `<li><a href="#/series/${esc(x.series_id)}">${esc(x.series_title)}</a> · ${esc(x.what)} <span class="pill warn">확인일 ${esc(x.check_date)}</span></li>`).join("")}</ul>` : '<p class="muted">확인 날짜가 된 실험이 없어요.</p>'}</div>
        <div class="card"><h2>이번 달 비용 (${esc(hm.month)})</h2>
          <div class="big">${G.won(hm.month_spent_krw)} <span class="muted">/ 상한 ${G.won(hm.cap_krw)}</span></div>
          ${hm.chat_month_krw !== undefined ? `<p class="muted">그중 채팅 회의 ${G.won(hm.chat_month_krw)} (가격표로 계산한 추정)</p>` : ""}
          <div style="height:8px;background:var(--line);border-radius:4px;margin:8px 0"><div style="height:8px;width:${pct}%;background:${pct >= 90 ? "var(--bad)" : "var(--accent)"};border-radius:4px"></div></div>
          <label for="cap">월 상한 바꾸기(원)</label>
          <div class="row"><input id="cap" type="number" min="0" step="1000" value="${esc(hm.cap_krw)}" style="max-width:160px"><button id="capSave">바꾸기</button></div>
          ${hm.cap_history.length ? `<details><summary class="muted">바꾼 기록</summary><ul class="list">${hm.cap_history.slice().reverse().map(c => `<li class="muted">${esc(c.at)} · ${G.won(c.old)} → ${G.won(c.new)}</li>`).join("")}</ul></details>` : ""}
        </div>
      </div>
      <div class="card"><div class="row"><a class="hb" href="#/design" style="text-decoration:none;font-weight:700">📋 설계서로 회의 시작</a>
        <span class="muted">AI 회의실이 준 설계서를 한 번 붙여 넣으면 바로 회의가 시작돼요.</span></div></div>
      <div class="card"><h2>회의 시리즈</h2>
        <ul class="list">${hm.series.map(s => `<li><a href="#/series/${esc(s.id)}"><b>${esc(s.title)}</b></a> <span class="pill">${esc(s.cadence)}</span>
          <span class="muted">다음 ${esc(s.next_date || "-")} · 지난 회의 ${esc(s.meeting_count)}번</span></li>`).join("") || '<li class="muted">시리즈가 없어요.</li>'}</ul>
        ${(hm.once_series || []).length ? `<h3>한 번 회의</h3><ul class="list">${hm.once_series.map(s => `<li><a href="#/series/${esc(s.id)}"><b>${esc(s.title)}</b></a>
          ${s.live_meeting ? `<a class="pill warn" href="#/meeting/${esc(s.live_meeting)}">진행 중인 회의 이어서</a>` : `<span class="muted">회의 ${esc(s.meeting_count)}번</span>`}</li>`).join("")}</ul>` : ""}
        <h3>새 시리즈 만들기</h3>
        <div class="row">
          <select id="tpl" style="max-width:280px"><option value="">빈 시리즈</option>${tp.templates.map(t => `<option value="${esc(t.key)}">틀: ${esc(t.title)} (${esc(t.cadence)})</option>`).join("")}</select>
          <input id="newTitle" placeholder="제목 (비우면 틀 이름)" style="max-width:260px">
          <button id="mk">만들기</button>
        </div>
      </div>
      <div class="card"><h2>자료 옮기기·백업</h2>
        <p class="muted">다른 컴퓨터나 휴대폰 버전으로 옮길 때 씁니다. 파일에는 회의 내용이 들어 있으니 다른 사람에게 보내지 마세요.</p>
        <div class="row"><button id="exp">내보내기(파일 받기)</button>
          <input id="impFile" type="file" accept=".json,application/json" style="max-width:260px">
          <select id="impMode" style="max-width:200px"><option value="skip">겹치면 건너뛰기</option><option value="overwrite">겹치면 덮어쓰기</option></select>
          <button id="imp">가져오기</button></div>
        <p class="muted" id="bkMsg"></p>
      </div>`;
    document.getElementById("capSave").onclick = guard(async () => {
      await call("settings.set_cap", { krw: document.getElementById("cap").value });
      toast("상한을 바꿨어요."); await showHome();
    });
    document.getElementById("mk").onclick = guard(async () => {
      const r = await call("series.create", { template: document.getElementById("tpl").value, title: document.getElementById("newTitle").value.trim() || undefined });
      location.hash = "#/series/" + r.series.id;
    });
    const bkMsg = t => { const el = document.getElementById("bkMsg"); if (el) el.textContent = t; };
    // 내보내기: 한 시점의 스냅샷을 조각으로 받아 파일 하나로 (C-5 — 크기 한도 없음)
    document.getElementById("exp").onclick = guard(async () => {
      const b = await call("backup.export_begin");
      const parts = [];
      for (let n = 0; n < b.parts; n++) {
        bkMsg(`받는 중… ${n + 1}/${b.parts}`);
        const p = await call("backup.export_part", { id: b.id, n });
        if ((await sha256Hex(p.data)) !== b.hashes[n]) throw new Error((n + 1) + "번째 조각이 손상됐어요. 다시 받아 주세요.");
        parts.push(p.data);
      }
      bkMsg("");
      download("ai-meeting-backup-" + hm.today + ".json", parts.join(""), "application/json");
    });
    // 가져오기: 1MB 이하는 한 번에, 크면 조각으로(끊기면 같은 파일로 다시 누르면 빠진 조각만)
    document.getElementById("imp").onclick = guard(async () => {
      const f = document.getElementById("impFile").files[0];
      if (!f) { toast("가져올 파일을 먼저 골라 주세요."); return; }
      const text = await f.text();
      const mode = document.getElementById("impMode").value;
      const bytes = new TextEncoder().encode(text).length;
      // 웹 서버는 5MB 넘는 백업을 적용하지 않음(2026-12-01 결정) → 올리기 전에 바로 안내 (Codex 적용 검토 #2)
      if (!R.isPC && bytes > 5000000) throw new Error("백업이 " + (bytes / 1e6).toFixed(1) + "MB라 웹에서는 적용하지 않아요(5MB까지). 웹은 새로 시작하고, PC 자료는 PC에서 볼 수 있어요.");
      let bundle = null;
      try { bundle = JSON.parse(text); } catch (e) { throw new Error("JSON 파일이 아니에요."); }
      // 실제로 보낼 요청 크기로 한 번에 보낼지 고름(숫자 모양이 바뀌어 커질 수 있음) (Codex 적용 검토 #3)
      const single = new TextEncoder().encode(JSON.stringify({ action: "rg", op: "import", args: { bundle, mode } })).length <= 1000000;
      let r;
      if (single) {
        r = await call("import", { bundle, mode });
      } else {
        const parts = G.splitText(text);
        const hashes = [];
        for (const p of parts) hashes.push(await sha256Hex(p));
        const whole = await sha256Hex(hashes.join(NL));
        const saved = R.store.get("backup_upload", null);
        const up = await call("backup.import_begin", { id: saved && saved.whole === whole ? saved.id : undefined, parts: parts.length, hashes, whole });
        R.store.set("backup_upload", { id: up.id, whole });
        const have = new Set(up.received || []);
        for (let n = 0; n < parts.length; n++) {
          if (have.has(n)) continue;
          bkMsg(`올리는 중… ${n + 1}/${parts.length}`);
          await call("backup.import_part", { id: up.id, n, data: parts[n] });
        }
        bkMsg("검사하는 중…");
        let chk = await call("backup.import_check", { id: up.id });
        if (!chk.ok && (chk.missing || []).length) { // 빠지거나 손상된 조각만 한 번 더 보냄 (Codex M2 1회 #6)
          for (const n of chk.missing) { bkMsg(`다시 보내는 중… ${n + 1}/${parts.length}`); await call("backup.import_part", { id: up.id, n, data: parts[n] }); }
          chk = await call("backup.import_check", { id: up.id });
        }
        if (!chk.ok) { bkMsg(""); throw new Error("가져올 파일에 문제가 있어요: " + (chk.problems || []).join("; ")); }
        if (!chk.apply_ready) { bkMsg("검사 통과: 시리즈 " + chk.counts.series + "개, 회의 " + chk.counts.meetings + "개. " + (chk.note || "")); return; }
        r = await call("backup.import_apply", { id: up.id, mode });
        R.store.set("backup_upload", null);
        bkMsg("");
      }
      const x = r.report;
      toast(`가져오기 끝: 추가 ${x.added}, 같음 ${x.same}, 건너뜀 ${x.skipped}, 덮어씀 ${x.overwritten}`);
      await showHome();
    });
  }

  const NL = String.fromCharCode(10); // 조각 확인값을 잇는 줄바꿈(서버와 같음)
  async function sha256Hex(text) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
  }

  /* ======================= 시리즈 화면 ======================= */
  async function showSeries(id) {
    const still = ticket();
    const [r, md] = await Promise.all([call("series.get", { id }), call("models")]);
    if (!still() || !here("#/series/" + id)) return;
    const s = r.series;
    setTitle(s.title);
    const models = md.models;
    const modelOpts = (prov, cur) => Object.keys(models).filter(k => models[k].provider === prov)
      .map(k => `<option ${k === cur ? "selected" : ""}>${esc(k)}</option>`).join("");
    const exps = r.experiments.items || [];
    const rows = (r.metrics.rows || []).slice(-12);
    view.innerHTML = `
      <div class="card"><div class="row"><button class="primary" id="start">${r.meetings.some(m => !["done", "stopped"].includes(m.status)) ? "진행 중인 회의 이어서" : "회의 시작"}</button>
        <span class="muted">다음 회의: ${esc(s.next_date)} · ${esc({ weekly: "매주", monthly: "매월", quarterly: "분기" }[s.cadence])}</span>
        ${s.once ? '<span class="pill">한 번 회의</span>' : '<button id="ics">달력 파일(.ics) 받기</button>'}</div></div>
      <div class="card"><h2>실험</h2>
        ${exps.length ? `<ul class="list">${exps.slice().reverse().map(x => `<li data-eid="${esc(x.id)}">
          <div style="flex:1 1 280px"><b>${esc(x.what)}</b><div class="muted">기간 ${esc(x.duration)} · 측정 ${esc(x.measure)} · 확인 ${esc(x.check_date)}</div></div>
          <select class="es" style="max-width:150px">${G.EXP_STATUSES.map(st => `<option ${st === x.status ? "selected" : ""}>${esc(st)}</option>`).join("")}</select>
          <input class="er" placeholder="결과(숫자나 한 줄)" value="${esc(x.result || "")}" style="max-width:240px">
          <button class="esave">저장</button></li>`).join("")}</ul>` : '<p class="muted">아직 실험이 없어요. 회의를 마치면 회의록의 실험이 여기에 들어와요.</p>'}
      </div>
      <div class="card"><h2>숫자 추이</h2>
        ${(s.metric_fields || []).length ? `<div class="scroll"><table><tr><th>날짜</th>${s.metric_fields.map(f => `<th>${esc(f)}</th>`).join("")}</tr>
          ${rows.map(x => `<tr><td>${esc(x.date)}</td>${s.metric_fields.map(f => `<td>${esc(x.values[f] != null ? x.values[f] : "")}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="${s.metric_fields.length + 1}" class="muted">회의 때 숫자를 입력하면 쌓여요.</td></tr>`}</table></div>` : '<p class="muted">기록용 숫자 칸이 없어요. 아래 틀 편집에서 추가할 수 있어요.</p>'}
      </div>
      <div class="card"><h2>지난 회의록</h2>
        <ul class="list">${r.meetings.slice().reverse().map(m => `<li><a href="#/meeting/${esc(m.id)}">${esc(m.date)}</a>
          <span class="pill">${esc(G.STATUS[m.status] || m.status)}</span> ${m.cost_krw != null ? `<span class="muted">${G.won(m.cost_krw)}</span>` : ""}
          <span class="muted" style="flex:1 1 100%">${esc((m.summary || "").split("\n")[0])}</span></li>`).join("") || '<li class="muted">아직 회의가 없어요.</li>'}</ul>
      </div>
      <div class="card"><h2>틀 편집</h2>
        <label>제목</label><input id="f_title" value="${esc(s.title)}">
        <label>배경 설명</label><textarea id="f_background" rows="4">${esc(s.background)}</textarea>
        <label>안건</label><textarea id="f_agenda" rows="2">${esc(s.agenda)}</textarea>
        <div class="grid">
          <div><label>모델 등급</label><select id="f_tier"><option value="premium" ${s.tier === "premium" ? "selected" : ""}>고급 (깊이 있는 회의)</option><option value="light" ${s.tier === "light" ? "selected" : ""}>가벼움 (싸고 빠름)</option>${s.tier === "custom" ? '<option value="custom" selected>설계서(모델 직접 지정)</option>' : ""}</select></div>
          <div><label>라운드 수 (2~5)</label><input id="f_rounds" type="number" min="2" max="5" value="${esc(s.rounds)}"></div>
          <div><label>답 최대 길이(자)</label><input id="f_max_chars" type="number" min="200" max="3000" step="100" value="${esc(s.max_chars)}"></div>
          <div ${s.once ? 'style="display:none"' : ""}><label>주기</label><select id="f_cadence">${[["weekly", "매주"], ["monthly", "매월"], ["quarterly", "분기"]].map(([k, v]) => `<option value="${k}" ${s.cadence === k ? "selected" : ""}>${v}</option>`).join("")}</select></div>
          <div ${s.once ? 'style="display:none"' : ""}><label>다음 회의일</label><input id="f_next_date" type="date" value="${esc(s.next_date || "")}"></div>
          <div><label>의장</label><select id="f_chair_mode"><option value="fixed" ${s.chair.mode === "fixed" ? "selected" : ""}>고정</option><option value="rotate" ${s.chair.mode === "rotate" ? "selected" : ""}>회의마다 돌아가며</option></select>
            <select id="f_chair_provider">${PROVIDERS.map(p => `<option value="${p}" ${s.chair.provider === p ? "selected" : ""}>${G.LABEL[p]}</option>`).join("")}</select></div>
          <div><label>반대자 고정</label><select id="f_contrarian"><option value="">없음</option>${PROVIDERS.map(p => `<option value="${p}" ${s.contrarian === p ? "selected" : ""}>${G.LABEL[p]}</option>`).join("")}</select></div>
          <div><label><input id="f_rotate_roles" type="checkbox" ${s.rotate_roles ? "checked" : ""}> 회의마다 역할 돌리기</label>
            <label><input id="f_search" type="checkbox" ${s.search ? "checked" : ""}> 웹 검색 허용 (비용 조금 더)</label></div>
        </div>
        <h3>참여 AI와 역할</h3>
        ${s.participants.map(p => `<div class="row" data-prov="${p.provider}" style="margin:6px 0"><b class="${p.provider}" style="color:var(--c);width:70px">${G.LABEL[p.provider]}</b>
          <select class="pm" style="max-width:220px">${modelOpts(p.provider, p.model)}</select>
          <input class="pr" value="${esc(p.role)}" style="flex:1 1 220px"></div>`).join("")}
        <label>결과 표 열 (쉼표로 구분)</label><input id="f_columns" value="${esc(s.columns.join(", "))}">
        <label>기록용 숫자 칸 (쉼표로 구분)</label><input id="f_metric_fields" value="${esc((s.metric_fields || []).join(", "))}">
        <label>규칙 (한 줄에 하나)</label><textarea id="f_rules" rows="5">${esc((s.rules || []).join("\n"))}</textarea>
        <h3>라운드별 지시 (선택 — 비우면 기본 진행)</h3>
        ${[1, 2, 3, 4, 5].map(r => `<label>${r}라운드</label><textarea class="ri" data-r="${r}" rows="2">${esc((s.round_instructions || {})[r] || "")}</textarea>`).join("")}
        <div class="row" style="margin-top:10px"><button class="primary" id="saveS">틀 저장</button><span class="muted">고칠 때마다 기록이 남아요.</span></div>
        ${(s.history || []).length ? `<details style="margin-top:10px"><summary class="muted">고친 기록 ${s.history.length}개</summary><ul class="list">${s.history.slice().reverse().map(x => `<li class="muted">${esc(x.at)} · ${x.note ? `<b>${esc(x.note)}</b> · ` : ""}${esc(Object.keys(x.changes || {}).join(", "))}</li>`).join("")}</ul></details>` : ""}
      </div>`;
    document.getElementById("start").onclick = guard(async () => {
      const m = await call("meeting.create", { series_id: s.id });
      location.hash = "#/meeting/" + m.meeting.id;
    });
    const icsBtn = document.getElementById("ics");
    if (icsBtn) icsBtn.onclick = guard(async () => {
      const x = await call("series.ics", { id: s.id });
      download("ai-meeting-" + s.id + ".ics", x.ics, "text/calendar;charset=utf-8");
      toast("달력 파일을 받았어요. 휴대폰 달력 앱에서 '가져오기'로 넣어 주세요.");
    });
    view.querySelectorAll("li[data-eid] .esave").forEach(b => b.onclick = guard(async ev => {
      const li = ev.currentTarget.closest("li");
      await call("experiment.set", { series_id: s.id, id: li.dataset.eid, status: li.querySelector(".es").value, result: li.querySelector(".er").value });
      toast("실험을 저장했어요.");
    }));
    document.getElementById("saveS").onclick = guard(async () => {
      const v = id => document.getElementById(id).value;
      const tierChanged = v("f_tier") !== s.tier;
      const changes = {
        title: v("f_title"), background: v("f_background"), agenda: v("f_agenda"), tier: v("f_tier"),
        rounds: Number(v("f_rounds")), max_chars: Number(v("f_max_chars")), cadence: v("f_cadence"), next_date: v("f_next_date"),
        chair: { mode: v("f_chair_mode"), provider: v("f_chair_provider") }, contrarian: v("f_contrarian") || null,
        rotate_roles: document.getElementById("f_rotate_roles").checked, search: document.getElementById("f_search").checked,
        columns: G.splitList(v("f_columns")), metric_fields: G.splitList(v("f_metric_fields")),
        rules: v("f_rules").split("\n").map(x => x.trim()).filter(Boolean),
        round_instructions: Object.fromEntries(Array.from(view.querySelectorAll(".ri")).map(t => [t.dataset.r, t.value.trim()]).filter(([, x]) => x)),
      };
      if (s.once) { delete changes.cadence; delete changes.next_date; }
      if (!tierChanged) {
        changes.participants = Array.from(view.querySelectorAll("[data-prov]")).map(row => ({
          provider: row.dataset.prov, model: row.querySelector(".pm").value, role: row.querySelector(".pr").value }));
      }
      try {
        await call("series.update", { id: s.id, changes, version: s.version });
      } catch (e) {
        if (e.kind === "conflict") { toast("다른 곳에서 먼저 바뀌었어요. 다시 불러올게요."); await showSeries(id); return; }
        throw e;
      }
      toast(tierChanged ? "저장했어요. 등급에 맞게 모델이 바뀌었어요." : "틀을 저장했어요."); await showSeries(id);
    });
  }

  /* ======================= 회의 화면 ======================= */
  let poll = null;
  const pendingRound = {}; // 회의 ID → 이 탭에서 보낸 라운드 번호 (응답을 받기 전까지)
  async function showMeeting(id) {
    clearTimeout(poll);
    const still = ticket();
    const { meeting: m } = await call("meeting.get", { id });
    if (!still() || !here("#/meeting/" + id)) return; // 응답이 늦게 와도 지금 보는 화면을 덮지 않음
    setTitle(m.series_title + " · " + m.date);
    if (m.status === "prep" || m.status === "ready") return renderPrep(m);
    if (m.status === "running" || m.status === "need_decision") return renderRunning(m);
    if (m.status === "minutes") return renderMinutesForm(m);
    return renderDone(m);
  }

  function head(m) {
    return `<div class="card"><div class="row"><a href="#/series/${esc(m.series_id)}">← ${esc(m.series_title)}</a>
      <span class="pill">${esc(G.STATUS[m.status] || m.status)}</span>
      <span class="muted">참여: ${m.participants.map(p => `${esc(G.LABEL[p.provider] || p.provider)}(${esc(p.role)})`).join(", ")} · 의장 ${esc(G.LABEL[m.chair] || m.chair)} · ${esc(m.rounds_total)}라운드${m.search ? " · 검색 켜짐" : ""}</span>
      ${(m.fallback_lines || []).map(x => `<span class="pill warn">${esc(x)}</span>`).join("")}
      <span class="muted">지금까지 ${G.won(m.ledger ? m.ledger.total_krw : G.meetingCost(m))}${m.ledger && m.ledger.unknown_krw ? ` (그중 ${G.won(m.ledger.unknown_krw)}은 사용량을 못 받아 최대치로 잡음)` : ""}</span></div></div>`;
  }

  async function renderPrep(m) {
    const still = ticket();
    const sr = await call("series.get", { id: m.series_id });
    if (!still() || !here("#/meeting/" + m.id)) return;
    const s = sr.series;
    const open = (sr.experiments.items || []).filter(x => x.status === "진행 중" || x.status === "결과 확인 대기");
    const upd = {}; (m.experiment_updates || []).forEach(u => { upd[u.id] = u; });
    view.innerHTML = head(m) + `
      <div class="card"><h2>① 지난 실험 결과</h2>
        ${open.length ? open.map(x => { const u = upd[x.id] || {}; return `<div class="row" data-eid="${esc(x.id)}" style="border-bottom:1px solid var(--line);padding:8px 0">
          <div style="flex:1 1 260px"><b>${esc(x.what)}</b><div class="muted">측정 ${esc(x.measure)} · 확인 ${esc(x.check_date)}</div></div>
          <select class="ed" style="max-width:120px"><option value="">선택</option><option ${u.done === "해 봄" ? "selected" : ""}>해 봄</option><option ${u.done === "못 함" ? "selected" : ""}>못 함</option></select>
          <input class="er" placeholder="결과(숫자나 한 줄)" value="${esc(u.result || "")}" style="max-width:240px">
          <select class="es" style="max-width:150px"><option value="">상태 자동</option>${G.EXP_STATUSES.map(st => `<option ${u.status === st ? "selected" : ""}>${st}</option>`).join("")}</select></div>`; }).join("")
          : '<p class="muted">확인할 지난 실험이 없어요.</p>'}
      </div>
      <div class="card"><h2>② 이번 숫자와 자료</h2>
        ${(s.metric_fields || []).length ? `<div class="grid">${s.metric_fields.map(f => `<div><label>${esc(f)}</label><input class="mv" data-f="${esc(f)}" inputmode="decimal" value="${esc((m.metrics || {})[f] != null ? m.metrics[f] : "")}"></div>`).join("")}</div>` : '<p class="muted">기록용 숫자 칸이 없어요.</p>'}
        <label>짧은 글 첨부</label><textarea id="attText" placeholder="회의에 참고할 글">${esc(((m.attachments || []).find(a => a.kind === "text") || {}).text || "")}</textarea>
        <label>표 붙여넣기 (엑셀에서 복사하거나 CSV)</label><textarea id="attTable" placeholder="열1,열2&#10;값,값"></textarea>
        <label>파일 첨부 (엑셀·워드·파워포인트·hwpx·csv·txt·md·json — 글로 바꿔 넣어요. 그림·PDF는 채팅 회의에서)</label><input id="attFile" type="file" accept=".txt,.md,.csv,.json,.xlsx,.docx,.pptx,.hwpx,.hwp,.xls,.doc,.ppt,.pdf,image/*" multiple>
        <div id="attList">${attListHtml(m.attachments)}</div>
        <label>첫마디 (선택)</label><textarea id="opening" placeholder="이번 회의에서 특히 다뤘으면 하는 것">${esc(m.opening || "")}</textarea>
        <div class="row" style="margin-top:10px"><button class="primary" id="savePrep">저장하고 예상 비용 보기</button></div>
      </div>
      <div class="card" id="est"></div>`;
    document.getElementById("savePrep").onclick = guard(async () => {
      const ups = Array.from(view.querySelectorAll("[data-eid]")).map(r => ({
        id: r.dataset.eid, done: r.querySelector(".ed").value, result: r.querySelector(".er").value, status: r.querySelector(".es").value || null }));
      const metrics = {}; view.querySelectorAll(".mv").forEach(i => { if (i.value.trim()) metrics[i.dataset.f] = i.value.trim(); });
      const atts = [];
      const t = document.getElementById("attText").value.trim(); if (t) atts.push({ kind: "text", name: "짧은 글", text: t });
      const tb = document.getElementById("attTable").value.trim(); if (tb) atts.push({ kind: "table", name: "표", text: tb });
      const sentFiles = Array.from(document.getElementById("attFile").files);
      const FL = window.AIM_FILES; // 채팅 첨부와 같은 글 뽑기(M2.5) — 정기 회의는 글로 바꿀 수 있는 것만(질문함 1201-06)
      for (const f of sentFiles) {
        const k = FL.kindOf(f.name, f.type);
        if (k === "image" || k === "pdf") throw new Error(f.name + " — 그림·PDF는 정기 회의에 넣지 않아요(라운드마다 다시 보내 비용이 커져요). 채팅 회의에서 올려 주세요.");
        const c = FL.check([{ name: f.name, type: f.type, size: f.size }], []);
        if (c.errors.length) throw new Error(c.errors[0]);
        let t;
        try { t = await FL.toText(k, f.name, new Uint8Array(await f.arrayBuffer())); } catch (e) { throw new Error(f.name + " — 글을 읽지 못했어요: " + ((e && e.message) || e)); }
        atts.push({ kind: k === "sheet" ? "table" : "file", name: f.name, text: t.text });
      }
      // 이미 올린 파일·표는 '빼기'를 누르지 않았고 새로 넣지 않았으면 그대로 둠 (짧은 글은 위 칸에 미리 채워져 있으므로 제외)
      const removed = new Set(Array.from(view.querySelectorAll("[data-att-rm]:checked")).map(x => x.dataset.attRm));
      (m.attachments || []).forEach(a => { if (a.kind !== "text" && !removed.has(a.name) && !atts.some(x => x.name === a.name)) atts.push(a); });
      let r;
      try { r = await call("meeting.prep", { id: m.id, version: m.version, experiment_updates: ups, metrics, attachments: atts, opening: document.getElementById("opening").value }); }
      catch (e) { if (e.kind === "conflict") { toast("다른 곳에서 바뀌었어요. 다시 불러올게요."); return showMeeting(m.id); } throw e; }
      m = r.meeting;
      document.getElementById("attList").innerHTML = attListHtml(m.attachments);
      // 저장된 표·파일은 위 목록으로 옮겨졌으니 입력란을 비움 → '빼기'가 그대로 적용되게 (6회 #1)
      // 단, 저장을 누른 뒤 새로 넣은 것은 지우지 않음 (7회 C-1)
      const tbox = document.getElementById("attTable"), fbox = document.getElementById("attFile");
      if (tbox && tbox.value.trim() === tb) tbox.value = "";
      if (fbox && Array.from(fbox.files).length === sentFiles.length && Array.from(fbox.files).every((f, i) => f === sentFiles[i])) fbox.value = "";
      await renderEstimate(m);
    });
    if (m.status === "ready") await renderEstimate(m);
  }

  function attListHtml(atts) {
    const list = (atts || []).filter(a => a.kind !== "text");
    if (!list.length) return "";
    return '<div class="muted">저장된 첨부 (빼려면 체크 후 다시 저장):</div>' + list.map(a =>
      `<label style="display:inline-flex;gap:4px;align-items:center;margin-right:12px;color:var(--ink)"><input type="checkbox" data-att-rm="${esc(a.name)}"> 📎 ${esc(a.name)} <span class="muted">(${esc((a.text || "").length.toLocaleString("ko-KR"))}자) 빼기</span></label>`).join("");
  }

  async function renderEstimate(m) {
    const still = ticket();
    const { estimate: e } = await call("meeting.estimate", { id: m.id });
    const box = document.getElementById("est");
    if (!still() || !box || !here("#/meeting/" + m.id)) return; // 그 사이 다른 화면으로 갔음(돌아왔어도 옛 응답은 버림)
    box.innerHTML = `<h2>③ 예상 비용</h2>
      <div class="big">${G.won(e.low_krw)} ~ ${G.won(e.high_krw)}</div>${e.sub_api_max_krw ? `<div class="m">구독 도구로 부르는 차례는 0원으로 셈 — 도구가 안 돼 API로 넘어가면 최대 ${G.won(e.sub_api_max_krw)} 더(차례마다 상한 확인)</div>` : ""}
      <p class="muted">AI가 멈춰 대체 모델까지 부르는 가장 나쁜 경우: 약 ${G.won(e.worst_krw)} — 이번 달 상한을 넘으면 회의 중간에 멈추고, 상한을 올린 뒤 이어서 할 수 있어요.</p>
      ${e.context_dropped ? `<p class="err">배경 자료가 많아 다음 ${esc(e.context_dropped)}개는 AI에게 보내지 않아요: ${(e.context_dropped_titles || []).map(esc).join(", ")}</p>` : ""}
      <p class="muted">AI 호출 약 ${esc(e.calls)}번 (재시도·추가 반론 최대치 포함) · 이번 달 지금까지 ${G.won(e.month_spent_krw)} / 상한 ${G.won(e.cap_krw)}</p>
      ${e.price_estimated ? '<p class="muted">※ 가격표는 공식 가격 확인 전 추정값이라 실제 청구액과 조금 다를 수 있어요.</p>' : ""}
      <p class="muted">이 회의 자료를 받는 곳: ${e.recipients.map(esc).join(", ")} · 웹 검색 ${e.search ? "켜짐" : "꺼짐"}</p>
      ${e.allowed ? "" : `<p class="err">이번 회의 최대 비용을 더하면 이번 달 상한을 넘어요. <a href="#/home">첫 화면에서 상한 바꾸기</a> 또는 라운드·첨부를 줄여 주세요.</p>`}
      <div class="row"><button class="primary" id="go" ${e.allowed ? "" : "disabled"}>회의 시작</button></div>`;
    document.getElementById("go").onclick = guard(async () => {
      await call("meeting.start", { id: m.id });
      await showMeeting(m.id);
    });
  }

  function seatWarn(m) { // 의장·반대자 자리를 대체 모델이 맡았으면 결과 위에 한 번 더
    return (m.seat_warnings || []).length ? `<div class="card" style="border-color:var(--warn)">${m.seat_warnings.map(w => `<p class="flag">⚠️ ${esc(w)}</p>`).join("")}</div>` : "";
  }

  /* ======================= 설계서로 회의 시작 (M1.1) ======================= */
  let designText = "";
  async function showDesign() {
    setTitle("📋 설계서로 회의 시작");
    view.innerHTML = `
      <div class="card"><h2>① 설계서 붙여 넣기</h2>
        <p class="muted">AI 회의실이 준 설계서 블록을 통째로 붙여 넣으세요. 앞뒤 설명 글이 섞여도 괜찮아요.</p>
        <textarea id="dText" rows="14" style="font-family:ui-monospace,Consolas,monospace;font-size:13px" placeholder='{"format": "ai-meeting-design/1", …}'>${esc(designText)}</textarea>
        <div class="row" style="margin-top:8px"><button id="dPaste">📋 붙여넣기</button><button class="primary" id="dCheck">확인</button>
          <span class="muted">붙여넣기 버튼이 안 되면 글 상자를 길게 눌러(또는 Ctrl+V) 붙여 넣으세요.</span></div>
      </div>
      <div id="dResult"></div>`;
    const box = document.getElementById("dText");
    document.getElementById("dPaste").onclick = async () => {
      try { box.value = await navigator.clipboard.readText(); document.getElementById("dResult").innerHTML = ""; toast("붙여 넣었어요."); }
      catch (e) { toast("이 브라우저는 붙여넣기 버튼을 막았어요. 글 상자를 길게 눌러 붙여 넣으세요."); box.focus(); }
    };
    box.addEventListener("input", () => { document.getElementById("dResult").innerHTML = ""; }); // 글이 바뀌면 옛 확인은 무효
    const draft = R.store.get("design_draft", null); // 채팅의 ⭐ 카드로 만든 설계서(M2.3) → 붙여 넣기 없이 바로 확인
    if (draft && draft.text) {
      R.store.set("design_draft", null);
      R.store.set("design_link_pending", { text: draft.text, chat_id: draft.chat_id, cards: draft.cards || [] });
      box.value = draft.text;
      setTimeout(() => { const b = document.getElementById("dCheck"); if (b && box.value === draft.text) b.click(); }, 0);
    }
    const pending = R.store.get("design_pending", null); // 시작을 누른 뒤 끊겼던 설계서 → 같은 요청 번호로 이어 감
    if (pending && pending.text && !box.value) {
      box.value = pending.text;
      document.getElementById("dResult").innerHTML = '<div class="card"><p class="flag">⚠️ 지난번에 시작하던 설계서예요. 확인을 누른 뒤 회의 시작을 누르면 만들어 둔 회의로 이어 가요.</p></div>';
    }
    document.getElementById("dCheck").onclick = guard(async () => {
      const text = box.value;
      document.getElementById("dResult").innerHTML = "";
      const still = ticket();
      const pend = R.store.get("design_pending", null); // 끊긴 시작이면 그 요청 번호로 확인 (Codex M1.1 2회 B-1)
      const r = await call("design.check", pend && pend.text === text ? { text, request_id: pend.id } : { text });
      if (!still() || box.value !== text) return; // 확인하는 동안 글이 바뀌었으면 옛 결과를 버림 (B-4)
      designText = text;
      renderDesignResult(r, text);
    });
  }

  function renderDesignResult(r, checkedText) {
    const out = document.getElementById("dResult");
    if (r.ok && r.resume) { // 끊긴 시작이 이미 회의를 만듦 → 새 회의 검사 없이 그 회의로 (Codex M1.1 3회 #1·#2)
      out.innerHTML = `<div class="card"><h2>② 이미 만든 회의가 있어요 — ${esc(r.resume.title)}</h2>
        <p class="muted">지난번 시작이 끊기기 전에 회의를 만들어 두었어요. 새로 만들지 않고 그 회의로 이어 가요.</p>
        <div class="row"><button class="primary" id="dStart">회의로 이어 가기</button><span class="muted" id="dMsg"></span></div></div>`;
    } else {
      renderDesignCheck(out, r);
      if (!r.ok) return;
    }
    bindDesignStart(r, checkedText);
    if (out.scrollIntoView) out.scrollIntoView({ block: "start", behavior: "smooth" }); // 휴대폰: 확인 결과로 바로 이동
  }

  function renderDesignCheck(out, r) {
    if (!r.ok) {
      out.innerHTML = `<div class="card err"><h2>설계서에 문제가 있어요</h2><ul>${r.problems.map(p => `<li>${esc(p)}</li>`).join("")}</ul>
        ${(r.unknown || []).length ? `<p class="muted">읽지 않은 칸: ${r.unknown.map(esc).join(", ")}</p>` : ""}</div>`;
      return;
    }
    const d = r.design, e = r.estimate;
    const chair = (d.chair || {}).provider;
    out.innerHTML = `
      <div class="card"><h2>② 확인 — ${esc(d.title)}${d.once ? ' <span class="pill">한 번 회의</span>' : ""}</h2>
        ${r.target ? `<p class="flag">⚠️ 시리즈 '${esc(r.target.title)}'의 틀을 이 설계서로 바꾸고 새 회의를 열어요.</p>` : ""}
        ${(r.warnings || []).map(w => `<p class="flag">⚠️ ${esc(w)}</p>`).join("")}
        ${(r.unknown || []).length ? `<p class="muted">읽지 않은 칸: ${r.unknown.map(esc).join(", ")}</p>` : ""}
        <h3>질문(안건)</h3><p style="white-space:pre-wrap">${esc(d.agenda || "")}</p>
        <h3>참여 AI</h3><ul>${d.participants.map(p => `<li><b class="${esc(p.provider)}" style="color:var(--c)">${esc(G.LABEL[p.provider] || p.provider)}</b> ${esc(p.model)} — ${esc(p.role)}
          ${p.provider === d.contrarian ? '<span class="pill">반대자</span>' : ""}${p.provider === chair ? '<span class="pill">의장</span>' : ""}</li>`).join("")}</ul>
        <p class="muted">${esc(d.rounds)}라운드 · 답 ${esc(d.max_chars)}자 · 웹 검색 ${d.search ? "켜짐" : "꺼짐"}</p>
        <h3>결과 표 열</h3><p class="muted">${d.columns.map(esc).join(" · ")}</p>
        ${(d.rules || []).length ? `<h3>규칙</h3><ul>${d.rules.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
        ${Object.keys(d.round_instructions || {}).length ? `<h3>라운드별 지시</h3><ul>${Object.keys(d.round_instructions).sort().map(k => `<li>${esc(k)}라운드: ${esc(d.round_instructions[k])}</li>`).join("")}</ul>` : ""}
        <details><summary class="muted">배경 보기</summary><p style="white-space:pre-wrap">${esc(d.background || "")}</p></details>
        <h3>예상 비용</h3><div class="big">${G.won(e.low_krw)} ~ ${G.won(e.high_krw)}</div>${e.sub_api_max_krw ? `<div class="m">구독 도구로 부르는 차례는 0원으로 셈 — 도구가 안 돼 API로 넘어가면 최대 ${G.won(e.sub_api_max_krw)} 더(차례마다 상한 확인)</div>` : ""}
        <p class="muted">가장 나쁜 경우 약 ${G.won(e.worst_krw)} · 이번 달 남은 상한 ${G.won(r.cap_left_krw)}${e.price_estimated ? " · 가격표는 추정값" : ""}</p>
        <p class="muted">이 회의 자료를 받는 곳: ${e.recipients.map(esc).join(", ")}</p>
        ${e.allowed ? "" : `<p class="err">이번 회의 최대 비용을 더하면 이번 달 상한을 넘어요. <a href="#/home">첫 화면에서 상한 바꾸기</a></p>`}
        <div class="row"><button class="primary" id="dStart" ${e.allowed ? "" : "disabled"}>회의 시작</button>
          <span class="muted" id="dMsg"></span></div>
      </div>`;
  }

  function bindDesignStart(r, checkedText) {
    const old = R.store.get("design_pending", null);
    const reqId = old && old.text === checkedText ? old.id : (G.uid() + G.uid()); // 같은 설계서면 끊긴 요청 번호를 이어 씀
    document.getElementById("dStart").onclick = guard(async () => {
      if (document.getElementById("dText").value !== checkedText) { toast("확인한 뒤에 글이 바뀌었어요. 다시 확인해 주세요."); return; }
      R.store.set("design_pending", { id: reqId, text: checkedText });
      document.getElementById("dMsg").innerHTML = '<span class="spin"></span> 회의를 만들고 1라운드를 진행하는 중이에요 (1~3분)';
      const still = ticket(); // 기다리는 동안 다른 화면으로 갔으면 늦은 응답이 화면을 바꾸지 않게 (Codex M1.1 5회 #1)
      try {
        const res = await call("design.start", { text: checkedText, request_id: reqId, target_version: r.target && !r.resume ? r.target.version : undefined });
        R.store.set("design_pending", null);
        designText = "";
        const lp = R.store.get("design_link_pending", null); // 채팅 카드에 이 회의를 연결(결과가 나오면 카드에 '회의함: 결론 한 줄')
        if (lp && lp.text === checkedText && res.meeting && res.meeting.id) {
          R.store.set("design_links", R.store.get("design_links", []).concat([{ chat_id: lp.chat_id, cards: lp.cards, meeting_id: res.meeting.id }]).slice(-50));
          R.store.set("design_link_pending", null);
        }
        if (!still()) { toast("설계서 회의를 만들었어요. 첫 화면의 회의 목록에서 열 수 있어요."); return; }
        if (res.budget_blocked) toast(res.budget_blocked + " — 회의는 만들어 두었어요. 상한을 바꾼 뒤 회의 화면에서 시작하세요."); // (Codex M1.1 4회 #1)
        location.hash = "#/meeting/" + res.meeting.id;
      } catch (err) {
        if (!still()) return;
        document.getElementById("dMsg").textContent = "";
        throw err;
      }
    });
  }

  function turnCard(t) {
    const cites = (t.citations || []).map(c => G.safeUrl(c.url) ? `<a href="${esc(G.safeUrl(c.url))}" target="_blank" rel="noopener noreferrer">${esc(c.title || c.url)}</a>` : "").filter(Boolean);
    return `<div class="turn ${esc(t.provider)} ${t.ok ? "" : "fail"}">
      <div class="who">${esc(G.LABEL[t.provider] || t.provider)} <span class="muted">· ${esc(t.role)} · ${esc(G.KIND[t.kind] || t.kind)}</span></div>
      ${t.ok && t.via === "sub" ? `<span class="pill">구독</span>` : ""}${t.ok && t.sub_notice ? `<div class="flag">ℹ️ ${esc(t.sub_notice)}</div>` : ""}
      ${t.ok && t.fallback ? `<div class="flag">⚠️ ${esc(t.fallback.wanted)}을(를) 못 써서 ${esc(t.fallback.used)}로 대신 답함 — 이유: ${esc(t.fallback.reason_text || "")}</div>` : ""}
      <div class="muted">${t.ok ? `${esc(t.model || "")} · ${t.cost_krw != null ? G.won(t.cost_krw) : "비용 미확정"}${t.verdict ? " · 판단: " + esc(t.verdict) : ""}${t.search_failed ? " · 검색 실패(검색 없이 답함)" : ""}${t.complete === false ? " · ⚠️ 길이 한도에서 잘림" : ""}` : ""}</div>
      <div class="txt">${t.ok ? G.linkify(t.text) : '<span class="err">' + esc(t.error || "실패") + "</span>"}</div>
      ${cites.length ? `<div class="muted">출처: ${cites.join(" · ")}</div>` : ""}</div>`;
  }

  function renderRunning(m) {
    const by = G.turnsByRound(m);
    const nr = G.nextRound(m);
    let html = head(m);
    for (let r = 1; r <= m.rounds_total; r++) {
      if (!by[r]) continue;
      html += `<div class="card"><h2>${esc(G.roundTitle(r, m.rounds_total))}</h2>
        ${(m.interjections || {})[r] ? `<p class="muted">${esc(R.store.get("user", "나"))}의 말: ${esc(m.interjections[r])}</p>` : ""}
        <div class="turns">${by[r].map(turnCard).join("")}</div></div>`;
    }
    if (m.status === "need_decision") {
      html += m.decision_reason === "budget"
        ? `<div class="card"><h2>${esc(m.decision_round)}라운드: 이번 달 비용 상한 때문에 멈췄어요</h2>
        <p class="muted"><a href="#/home">첫 화면에서 월 상한을 올린 뒤</a> '다시 시도'를 누르면 이 라운드부터 이어서 해요.
        ${m.pending_counter ? "('이 답들로 진행'은 추가 반론 없이 다음 라운드로 가요.)" : G.roundKind(m.decision_round, m.rounds_total) === "chair" ? "('이 답들로 진행'은 정리를 AI 없이 직접 써요.)" : ""}</p>`
        : `<div class="card"><h2>${esc(m.decision_round)}라운드: 답한 AI가 너무 적어요</h2>
        <p class="muted">실패 이유는 위 카드에 있어요. 어떻게 할까요?</p>`;
      html += `
        <div class="row"><button class="primary" data-c="retry">다시 시도</button><button data-c="proceed">이 답들로 진행</button><button class="danger" data-c="stop">회의 중단</button></div></div>`;
    } else if (nr) {
      const running = m.running && m.running.round === nr && m.running_active; // 이 서버에서 진짜 진행 중일 때만
      const leftover = m.running && m.running.round === nr && !m.running_active; // 서버가 다시 켜져서 멈춘 라운드
      html += `<div class="card" id="next"><h2>${esc(G.roundTitle(nr, m.rounds_total))}</h2>
        ${nr === 1 ? '<p class="muted">모든 AI에게 동시에 묻고, 서로의 답을 보지 못하게 해요. 모두 끝나면 한꺼번에 보여 줘요.</p>' : ""}
        <label>끼어들기 (선택) — 질문하거나 방향을 바꿔 주세요</label>
        <textarea id="inter">${esc((m.interjections || {})[nr] || "")}</textarea>
        <div class="row" style="margin-top:8px"><button class="primary" id="runR" ${running ? "disabled" : ""}>${running ? "진행 중…" : nr + "라운드 진행"}</button>
          <button class="danger" id="stopM">회의 중단</button>
          <span class="muted" id="runMsg">${running ? '<span class="spin"></span> AI들이 답하는 중이에요 (1~3분)' : leftover ? "서버가 다시 켜지면서 멈춘 라운드예요. 진행 버튼을 다시 눌러 주세요." : ""}</span></div></div>`;
    }
    view.innerHTML = html;
    view.querySelectorAll("[data-c]").forEach(b => b.onclick = guard(async ev => {
      const c = ev.currentTarget.dataset.c;
      if (c === "stop" && !confirm("회의를 중단할까요? 지금까지 쓴 비용은 그대로 기록돼요.")) return;
      await call("meeting.decide", { id: m.id, choice: c });
      await showMeeting(m.id);
    }));
    const stopBtn = document.getElementById("stopM");
    if (stopBtn) stopBtn.onclick = guard(async () => {
      if (!confirm("회의를 중단할까요? 지금까지 쓴 비용은 그대로 기록돼요.")) return;
      await call("meeting.stop", { id: m.id }); await showMeeting(m.id);
    });
    const run = document.getElementById("runR");
    if (run) run.onclick = guard(async () => {
      const still = ticket(); // 누른 시점의 화면 — 떠났다 돌아온 뒤 옛 응답이 새 입력을 지우지 않게
      const text = document.getElementById("inter").value.trim();
      pendingRound[m.id] = nr;
      try {
        if (text !== ((m.interjections || {})[nr] || "")) await call("meeting.interject", { id: m.id, round: nr, text });
        const msg = document.getElementById("runMsg");
        if (still() && msg) msg.innerHTML = '<span class="spin"></span> AI들이 답하는 중이에요 (1~3분). 화면을 닫아도 서버에서 계속돼요.';
        const r = await call("meeting.round", { id: m.id, round: nr, attempt: G.uid() }); // 누른 라운드는 화면을 떠나도 시작
        if (!still()) { // 떠났다가 같은 회의로 돌아와 있으면 결과를 새로 그림 (7회 C-2)
          if (location.hash === "#/meeting/" + m.id) { delete pendingRound[m.id]; showMeeting(m.id); }
          return;
        }
        if (r.busy) return waitRound(m.id, nr);
        await showMeeting(m.id);
      } catch (e) {
        if (still()) throw e; // 다른 화면으로 간 뒤의 실패는 지금 화면에 띄우지 않음
      } finally {
        if (pendingRound[m.id] === nr) delete pendingRound[m.id];
      }
    });
    if (m.running && m.running.round === nr && m.running_active) waitRound(m.id, nr);
    else if (pendingRound[m.id] === nr) { // 이 탭에서 보낸 진행 요청이 아직 처리 중 → 끝날 때까지 확인
      const b = document.getElementById("runR"); if (b) b.disabled = true;
      const msg = document.getElementById("runMsg"); if (msg) msg.innerHTML = '<span class="spin"></span> 진행 요청을 처리하는 중이에요';
      waitRound(m.id, nr);
    }
  }

  let waiting = null; // 지금 상태를 기다리는 회의 {id, nr, still}
  if (document.addEventListener) document.addEventListener("visibilitychange", () => { // 다시 보이면 기다리던 회의를 바로 한 번 조회
    if (!document.hidden && waiting && waiting.still()) waitRound(waiting.id, waiting.nr, 0);
  });
  function waitRound(id, nr, delay) { // 다른 창에서 진행 중이거나 새로고침한 경우: 끝날 때까지 상태 확인
    clearTimeout(poll);
    const still = ticket();
    waiting = { id, nr, still };
    poll = setTimeout(async () => {
      if (!still()) return;
      if (document.hidden) return; // 화면이 꺼졌거나 다른 앱 → 조회를 멈춤(다시 보이면 위에서 바로 한 번) — 휴대폰 배터리·호출 수
      try {
        const { meeting } = await call("meeting.get", { id });
        if (!still()) return; // 그 사이 다른 화면으로 갔음
        if ((meeting.running && meeting.running.round === nr && meeting.running_active)
            || (pendingRound[id] === nr && !(meeting.round_state || {})[nr])) return waitRound(id, nr);
        if (location.hash === "#/meeting/" + id) showMeeting(id);
      } catch (e) {
        if (!still()) return;
        showError(e);
        waitRound(id, nr); // 잠깐의 연결 오류여도 계속 확인 (7회 C-2)
      }
    }, delay === undefined ? 5000 : delay);
  }

  /* ---------- 회의록 확인·수정 ---------- */
  function renderMinutesForm(m) {
    const d = m.minutes_draft || G.emptyMinutes();
    const cols = m.columns;
    const fm = G.flagMap(d);
    const listBlock = (key, label, fields) => `<h3>${label}</h3><div data-list="${key}">${(d[key] || []).map(it => itemRow(fields, it)).join("")}</div>
      <button data-add="${key}">+ ${label} 추가</button>`;
    view.innerHTML = head(m) + `
      ${renderRoundsCompact(m)}
      ${seatWarn(m)}
      <div class="card"><h2>결과 표와 회의록 — 확인하고 고쳐 주세요</h2>
        ${d.needs_manual ? `<p class="err">의장 AI가 정리 형식을 맞추지 못했어요. 아래 원문을 보고 직접 채워 주세요.</p><details open><summary>의장 원문</summary><div class="turn"><div class="txt">${G.linkify(m.chair_raw || "(원문 없음)")}</div></div></details>` : ""}
        <label>요약 (5줄 이내)</label><textarea id="sum" rows="5">${esc(d.summary || "")}</textarea>
        <h3>결과 표</h3>
        <div class="scroll"><table id="tbl"><tr>${cols.map(c => `<th>${esc(c)}</th>`).join("")}<th></th></tr>
          ${(d.table || []).map((row, i) => `<tr>${cols.map(c => `<td><textarea rows="2" data-c="${esc(c)}">${esc(row[c] || "")}</textarea>${G.flagHtml(fm[i + "|" + c])}</td>`).join("")}<td><button class="danger rm">✕</button></td></tr>`).join("")}
        </table></div>
        <button id="addRow">+ 행 추가</button>
        <p class="muted">⚠️ 확인 필요: 통계 숫자에 출처가 같은 칸에 없어요. "(출처: 주소)"를 적거나 "확인 필요"를 남겨 두세요.</p>
        ${listBlock("decisions", "결정", ["what", "why"])}
        ${listBlock("holds", "보류", ["what", "why"])}
        ${listBlock("experiments", "실험", ["what", "duration", "measure", "check_date"])}
        ${listBlock("dropped", "버린 의견", ["what", "why"])}
        ${(d.citations || []).length ? `<h3>출처</h3><ul>${d.citations.map(c => G.safeUrl(c.url) ? `<li><a href="${esc(G.safeUrl(c.url))}" target="_blank" rel="noopener noreferrer">${esc(c.title || c.url)}</a></li>` : "").join("")}</ul>` : ""}
        <div class="row" style="margin-top:12px"><button id="draft">임시 저장</button><button class="primary" id="final">최종 저장</button>
          <button id="listen">🔊 정리 듣기</button><button id="mdDl">마크다운 받기</button></div>
      </div>`;
    const tbl = document.getElementById("tbl");
    document.getElementById("addRow").onclick = () => {
      const tr = document.createElement("tr");
      tr.innerHTML = cols.map(c => `<td><textarea rows="2" data-c="${esc(c)}"></textarea></td>`).join("") + '<td><button class="danger rm">✕</button></td>';
      tbl.appendChild(tr);
    };
    view.onclick = ev => { // (화면을 다시 그릴 때마다 바꿔 끼움 — 겹쳐 쌓이지 않게)
      const t = ev.target;
      if (t.classList.contains("rm")) t.closest("tr, .irow").remove();
      if (t.dataset.add) {
        const fields = t.dataset.add === "experiments" ? ["what", "duration", "measure", "check_date"] : ["what", "why"];
        view.querySelector(`[data-list="${t.dataset.add}"]`).appendChild(h(itemRow(fields, {})).firstElementChild);
      }
    };
    const collect = () => ({
      summary: document.getElementById("sum").value,
      table: Array.from(tbl.querySelectorAll("tr")).slice(1).map(tr => { const o = {}; tr.querySelectorAll("textarea").forEach(x => { o[x.dataset.c] = x.value; }); return o; }),
      decisions: collectList("decisions"), holds: collectList("holds"), experiments: collectList("experiments"), dropped: collectList("dropped"),
    });
    const save = final => guard(async () => {
      if (final && !confirm("최종 저장할까요? 실험이 실험 목록에 등록되고 다음 회의 날짜가 정해져요.")) return;
      try { await call("meeting.save", { id: m.id, minutes: collect(), final, version: m.version, request_id: G.uid() }); }
      catch (e) { if (e.kind === "conflict") { toast("다른 곳에서 바뀌었어요. 다시 불러올게요."); return showMeeting(m.id); } throw e; }
      toast(final ? "회의록을 저장했어요." : "임시 저장했어요.");
      await showMeeting(m.id);
    });
    document.getElementById("draft").onclick = save(false);
    document.getElementById("final").onclick = save(true);
    document.getElementById("listen").onclick = guard(() => listen(m, document.getElementById("sum").value));
    document.getElementById("mdDl").onclick = guard(() => mdDownload(m));
  }

  function itemRow(fields, it) {
    const ph = { what: "무엇", why: "이유", duration: "기간", measure: "측정 기준", check_date: "확인 날짜" };
    return `<div class="row irow" style="margin:4px 0">${fields.map(f => f === "check_date"
      ? `<input type="date" data-f="${f}" value="${esc(it[f] || "")}" style="max-width:170px">`
      : `<input data-f="${f}" placeholder="${ph[f]}" value="${esc(it[f] || "")}" style="flex:1 1 ${f === "what" ? 260 : 160}px">`).join("")}
      <button class="danger rm">✕</button></div>`;
  }
  function collectList(key) {
    return Array.from(view.querySelectorAll(`[data-list="${key}"] .irow`)).map(r => {
      const o = {}; r.querySelectorAll("[data-f]").forEach(i => { o[i.dataset.f] = i.value.trim(); }); return o;
    }).filter(o => o.what);
  }

  function renderRoundsCompact(m) {
    const by = G.turnsByRound(m);
    return `<div class="card"><details><summary><b>라운드별 발언 보기</b></summary>${Object.keys(by).map(r => `<h3>${esc(G.roundTitle(Number(r), m.rounds_total))}</h3><div class="turns">${by[r].map(turnCard).join("")}</div>`).join("")}</details></div>`;
  }

  async function mdDownload(m) {
    const r = await call("meeting.markdown", { id: m.id });
    download((m.series_title + "_" + m.date + "_회의록.md").replace(/[\\/:*?"<>|]/g, "_"), r.markdown, "text/markdown;charset=utf-8");
  }

  async function listen(m, text) {
    if (!text.trim()) { toast("요약이 비어 있어요."); return; }
    const voices = R.store.get("voices", {}) || {};
    const def = { claude: "coral", gpt: "onyx", gemini: "nova" };
    const r = await R.api({ action: "tts", ai: m.chair, text: text.slice(0, 3800), voice: voices[m.chair] || def[m.chair] });
    if (!r.audio) {
      if (window.speechSynthesis) { const u = new SpeechSynthesisUtterance(text); u.lang = "ko-KR"; speechSynthesis.speak(u); toast("AI 목소리를 못 만들어 기본 목소리로 읽어요. (" + (r.error || "") + ")"); }
      else throw new Error(r.error || "읽어 줄 수 없어요");
      return;
    }
    const a = new Audio("data:audio/mpeg;base64," + r.audio);
    await a.play().catch(() => toast("브라우저가 소리 재생을 막았어요. 다시 눌러 주세요."));
  }

  /* ---------- 끝난 회의 ---------- */
  function renderDone(m) {
    const d = m.minutes || {};
    const fm = G.flagMap(d);
    const lst = (key, label) => `<h3>${label}</h3>${(d[key] || []).length ? `<ul>${d[key].map(it => `<li>${esc(it.what)}${key === "experiments" ? ` <span class="muted">(기간 ${esc(it.duration)}, 측정 ${esc(it.measure)}, 확인 ${esc(it.check_date)})</span>` : it.why ? ` <span class="muted">— ${esc(it.why)}</span>` : ""}</li>`).join("")}</ul>` : '<p class="muted">없음</p>'}`;
    view.innerHTML = head(m) + seatWarn(m) + (m.status === "stopped" ? '<div class="card"><p>이 회의는 중단됐어요.</p></div>' + renderRoundsCompact(m) : `
      <div class="card"><h2>회의록</h2>
        <div class="row"><button id="listen">🔊 정리 듣기</button><button id="mdDl">마크다운 받기</button><span class="muted">비용 ${G.won(m.cost_krw)}</span></div>
        <h3>요약</h3><p style="white-space:pre-wrap">${esc(d.summary)}</p>
        <h3>결과 표</h3><div class="scroll"><table><tr>${m.columns.map(c => `<th>${esc(c)}</th>`).join("")}</tr>
          ${(d.table || []).map((row, i) => `<tr>${m.columns.map(c => `<td>${G.linkify(row[c])}${G.flagHtml(fm[i + "|" + c])}</td>`).join("")}</tr>`).join("")}</table></div>
        ${lst("decisions", "결정")}${lst("holds", "보류")}${lst("experiments", "실험")}${lst("dropped", "버린 의견")}
        ${(d.citations || []).length ? `<h3>출처</h3><ul>${d.citations.map(c => G.safeUrl(c.url) ? `<li><a href="${esc(G.safeUrl(c.url))}" target="_blank" rel="noopener noreferrer">${esc(c.title || c.url)}</a></li>` : "").join("")}</ul>` : ""}
      </div>` + renderRoundsCompact(m));
    const l = document.getElementById("listen"); if (l) l.onclick = guard(() => listen(m, d.summary || ""));
    const md = document.getElementById("mdDl"); if (md) md.onclick = guard(() => mdDownload(m));
  }

  route();
})();
