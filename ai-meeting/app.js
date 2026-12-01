/* AI 회의방 — 화면 연결 (브라우저 전용). 회의 진행 규칙은 meeting.js, 판별 로직은 logic.js */
(function () {
  "use strict";
  const L = window.AIM_LOGIC;
  const $ = id => document.getElementById(id);
  const log = $("log"), input = $("input");
  const R = window.AIM_RPC, store = R.store, api = R.api, isPC = R.isPC, originalHref = R.originalHref;
  let cfg = R.cfg, setupMsg = R.setupMsg;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const VOICES = ["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer", "verse", "marin", "cedar"];
  const DEFAULT_VOICES = { claude: "coral", gpt: "onyx", gemini: "nova" };

  /* ---------- 화면 표시 ---------- */
  let meeting = null;
  let subsInfo = null; // PC 구독 모드 설정(M2.4) — 금액 줄에 "Claude 구독 · …"
  const lastVia = {}; // 회사 → 마지막 답이 실제로 온 길(sub/api)
  const scroll = () => { log.scrollTop = log.scrollHeight; };
  const ui = {
    bubble(h) {
      const d = document.createElement("div");
      d.className = "msg " + h.speaker;
      const name = meeting ? meeting.label(h.speaker) : (L.LABEL[h.speaker] || "나");
      d.innerHTML = '<div class="who">' + esc(name || "") + "<span>" + esc(h.time || "") + "</span></div>";
      const body = document.createElement("div"); body.className = "md";
      renderMd(body, h.view || h.text); // view: 아이디어 카드 답의 화면용 글(M2.3) // M2.2: 굵게·표·목록·링크 — 요소를 직접 만들고 글자는 textContent로만(HTML 끼워 넣기 없음)
      d.appendChild(body);
      if (h.att && h.att.length) renderAtt(d, h.att); // 📎 이름·미리보기(M2.5)
      if ((h.sources && h.sources.length) || h.note) renderSources(d, h.sources || [], h.note);
      log.appendChild(d); scroll(); return d;
    },
    sys(t, err, cls) {
      const d = document.createElement("div");
      d.className = "sys" + (err ? " err" : "") + (cls ? " " + cls : "");
      d.textContent = t; log.appendChild(d); scroll(); return d;
    },
    removeSys(h) { if (h && h.remove) h.remove(); },
    status(phase, a, b, ai) {
      $("st1").textContent = a; $("st2").textContent = b || "";
      const m = $("mic");
      m.className = phase === "idle" ? "" : phase;
      m.style.setProperty("--c", ai ? getComputedStyle(document.documentElement).getPropertyValue("--" + ai) : "");
      const hands = meeting && meeting.state.hands;
      m.textContent = phase === "listen" ? "🎙️" : phase === "speak" || phase === "think" ? "⏭️" : hands ? "⏸️" : "🎤";
      m.setAttribute("aria-label", phase === "speak" || phase === "think" ? "끊고 바로 말하기" : phase === "listen" ? "듣기 멈춤" : "음성 회의 시작");
    },
    order(t) { $("order").textContent = t; },
    via(ai, v, fellBack) { // 실제로 답한 방법을 금액 줄에(처음 쓰는 사람 점검: API로 넘어가도 '구독'으로 보였음)
      if (!isPC) return;
      lastVia[ai] = v === "api" && fellBack ? "fallback" : v; // 검색처럼 원래 API로 가는 답은 '구독 도구가 안 됨'이 아님(Codex M2.4 2회 B4)
      if (v === "sub") refreshSubs(); else if (ui.cost) ui.cost(meeting.state.cost); // 구독이면 오늘 횟수도 바로(Codex M2.4 테스트 U1)
    },
    cost(c) { // 화면 위 금액(M2.3): 이 회의 ○원 / 회의 상한 · 이번 달 ○원 / 월 상한
      const el = $("costLine"); if (!el) return;
      if (!c) { el.textContent = subsInfo ? "💰 " + subsText(subsInfo) : ""; return; }
      const w = n => Math.round(Number(n) || 0).toLocaleString();
      el.textContent = "💰 이 회의 " + w(c.chat_krw) + "원" + (c.chat_cap_krw !== undefined ? " / " + w(c.chat_cap_krw) + "원" : "")
        + " · 이번 달 " + w(c.month_krw) + "원 / " + w(c.cap_krw) + "원 (가격표로 셈한 추정)" // 실제 청구와 조금 다를 수 있음(Codex M2.3 1회 #9)
        + (subsInfo ? " · " + subsText(subsInfo) : "");
    },
    saved(r) {
      const d = ui.sys("");
      if (r.url && /^https:\/\//.test(r.url)) d.innerHTML = '📁 저장 완료 · <a href="' + esc(r.url) + '" target="_blank" rel="noopener">회의록 열기</a> (드라이브 › AI회의방 회의록)';
      else d.textContent = "📁 저장 완료: " + (r.path || "");
      if (r.summaryOk === false) ui.sys("요약이 실패했거나 일부 항목이 빠졌어요. 전체 대화는 저장했어요.", true);
    },
    clear() { log.innerHTML = ""; },
    replyMode(m) { const b = $("replyBtn"); if (b) b.textContent = m === "off" ? "AI 답: 💬 글" : "AI 답: 🔊 음성"; }, // M2.1
    noSound(bubble) { // 소리를 못 낸 답 표시(M2.1)
      if (!bubble || !bubble.appendChild || bubble.querySelector && bubble.querySelector(".nosound")) return;
      const s = document.createElement("div"); s.className = "nosound"; s.textContent = "🔇 소리를 못 냈어요";
      bubble.appendChild(s);
    },
    textMode() { $("typeRow").classList.add("on"); input.focus(); },
    board(b, open) { renderBoard(b, open); },
    designReady(draft) { // 설계서 초안 → 정기 회의 확인 화면(붙여 넣기 없이)
      const d = ui.sys("");
      d.appendChild(document.createTextNode("📋 설계서 초안을 만들었어요. "));
      const a = document.createElement("a"); a.href = "regular.html#/design"; a.textContent = "설계서 확인 화면 열기"; d.appendChild(a);
      if (!(meeting && meeting.state.hands)) setTimeout(() => { location.href = "regular.html#/design"; }, 900); // 음성 회의 중이 아니면 바로 넘어감
    },
    intro() {
      ui.sys("🎤를 한 번 누르고 회의 주제를 말해 보세요.\n평소엔 담당 AI(기본 Claude) 한 명이 답하고, 몇 번마다 다른 두 AI가 반론해요. 셋 다 들으려면 \"다들 어때?\"\n\"제미나이, ~\"처럼 이름을 부르면 그 AI가 이어서 맡아요.\n💡 아이디어를 누르면 세 AI가 3바퀴로 아이디어를 모아 📋 보드에 카드로 붙여요(⭐ → 🔍 파 봐 → 📋 설계서).\n\"회의록 저장\" · \"회의 끝\"도 말로 할 수 있어요. AI가 말할 때 🎤를 누르면 끊고 바로 말할 수 있어요.");
    },
  };

  /* ---------- 아이디어 보드(M2.3 4단계) — 글자는 textContent로만 ---------- */
  const picked = new Set(); // 합치기·설계서용으로 고른 카드
  let boardOpen = false;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const btn = (text, title, fn) => { const b = el("button", "", text); if (title) { b.title = title; b.setAttribute("aria-label", title); } b.onclick = fn; return b; };
  function renderBoard(b, open) {
    const box = $("board"), body = $("bBody");
    if (!box || !b) return;
    if (open) boardOpen = true;
    const live = b.cards.filter(c => !c.dropped), dropped = b.cards.filter(c => c.dropped);
    [...picked].forEach(id => { if (!live.some(c => c.id === id)) picked.delete(id); }); // 고른 카드는 id로(두 창 합침으로 번호가 바뀌어도 — Codex M2.3 1회 #4)
    const pickedNums = () => [...picked].map(id => (live.find(c => c.id === id) || {}).n).filter(n => n);
    box.className = (b.cards.length > 0 || boardOpen ? "has" : "") + (boardOpen ? " open" : "");
    if (!b.cards.length && !boardOpen) return; // 카드가 없으면 칸을 숨김
    const stars = live.filter(c => c.star).length;
    $("bHead").textContent = "📋 보드 " + live.length + "개" + (stars ? " · ⭐ " + stars : "") + (window.innerWidth < 900 ? (boardOpen ? " ▴ 접기" : " ▾ 펼치기") : "");
    $("bHead").setAttribute("aria-expanded", boardOpen ? "true" : "false");
    body.textContent = "";
    if (!live.length) body.appendChild(el("div", "m", "아직 카드가 없어요. 💡 아이디어를 누르거나 '이거 보드에 올려'라고 해 보세요."));
    const bar = el("div", "bbar");
    if (picked.size === 2) bar.appendChild(btn("🔗 고른 2개 합치기", "고른 두 카드 합치기", () => { const n = pickedNums(); picked.clear(); meeting.boardButton("merge", n); }));
    if (picked.size) bar.appendChild(btn("📋 고른 " + picked.size + "개로 설계서", "고른 카드로 설계서 만들기", () => { const n = pickedNums(); picked.clear(); meeting.boardButton("design", n); }));
    else if (stars) bar.appendChild(btn("📋 ⭐ " + stars + "개로 설계서 만들기", "별표 카드로 설계서 만들기", () => meeting.boardButton("design", [])));
    if (picked.size || stars) body.appendChild(bar);
    live.slice().sort((x, y) => (y.star - x.star) || ((y.total || 0) - (x.total || 0)) || (x.n - y.n)).forEach(c => {
      const d = el("div", "bcard " + (c.by || "") + (c.star ? " star" : ""));
      const top = el("div", "t", "#" + c.n + " " + (c.star ? "⭐ " : "") + c.name);
      d.appendChild(top);
      d.appendChild(el("div", "m", [L.LABEL[c.by] || "", c.total ? "점수 " + c.total + "/25" : "", c.from ? c.from.map(n => "#" + n).join("+") + " 합침" : ""].filter(Boolean).join(" · ")));
      if (c.who) d.appendChild(el("div", "", c.who));
      const tags = [c.verdict && "🔍 " + c.verdict, c.design && "📋 설계서: " + c.design, c.result && "📅 회의함: " + c.result, c.meeting && !c.result && "📅 정기 회의 진행 중"].filter(Boolean);
      tags.forEach(t => d.appendChild(el("span", "tag", t)));
      if (c.now || c.first || c.s || c.deep) {
        const det = el("details"); det.appendChild(el("summary", "", "자세히"));
        if (c.now) det.appendChild(el("div", "m", "지금: " + c.now));
        if (c.first) det.appendChild(el("div", "m", "첫 버전: " + c.first));
        if (c.s) det.appendChild(el("div", "m", "점수(돈·일반AI대비·혼자제작·싸게확인·조건): " + c.s.join("·")));
        if (c.deep) { const md = el("div", "md"); renderMd(md, c.deep); det.appendChild(md); }
        d.appendChild(det);
      }
      const acts = el("div", "acts");
      acts.appendChild(btn(c.star ? "⭐ 빼기" : "☆ 별표", c.n + "번 별표", () => meeting.boardButton("star", [c.n])));
      acts.appendChild(btn("🔍 파 봐", c.n + "번 깊게 파기", () => meeting.boardButton("deep", [c.n])));
      acts.appendChild(btn(picked.has(c.id) ? "✓ 고름" : "고르기", c.n + "번 고르기(합치기·설계서)", () => { picked.has(c.id) ? picked.delete(c.id) : picked.add(c.id); renderBoard(meeting.state.board); }));
      acts.appendChild(btn("🗑", c.n + "번 버리기", () => meeting.boardButton("drop", [c.n])));
      d.appendChild(acts);
      body.appendChild(d);
    });
    if (dropped.length) {
      const det = el("details"); det.appendChild(el("summary", "", "버린 카드 " + dropped.length + "개"));
      dropped.forEach(c => { const r = el("div", "bbar"); r.appendChild(el("span", "m", "#" + c.n + " " + c.name)); r.appendChild(btn("↩ 되살리기", c.n + "번 되살리기", () => meeting.boardButton("undrop", [c.n]))); det.appendChild(r); });
      body.appendChild(det);
    }
    // 다른 기기(PC·휴대폰)에서 만든 보드 열기(T23 — Codex M2.3 1회 #8)
    const other = el("details", "other"); other.appendChild(el("summary", "", "📥 다른 기기에서 만든 보드 열기"));
    other.ontoggle = () => {
      if (!other.open || other._loaded) return;
      other._loaded = true;
      const list = el("div", "m", "불러오는 중…"); other.appendChild(list);
      meeting.listBoards().then(rows => {
        list.textContent = rows.length ? "" : "다른 보드가 없어요.";
        rows.forEach(x => {
          const r = el("div", "bbar");
          r.appendChild(el("span", "m", String(x.updated || "").slice(0, 16) + " · 카드 " + x.count + "개"));
          r.appendChild(btn("열기", x.updated + " 보드 열기", () => meeting.openBoard(x.id)));
          list.appendChild(r);
        });
      }).catch(e => { list.textContent = "목록을 못 읽었어요: " + ((e && e.message) || e); other._loaded = false; });
    };
    body.appendChild(other);
  }

  /* ---------- 소리·화면 꺼짐 방지 (media.js) ---------- */
  const media = window.AIM_MEDIA.createMedia({
    player: Object.assign(new Audio(), { preload: "auto" }),
    synth: window.speechSynthesis || null,
    Utterance: window.SpeechSynthesisUtterance || null,
    wakeLock: navigator.wakeLock || null,
    visible: () => document.visibilityState === "visible",
    setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: id => clearTimeout(id),
    chunks: L.chunks, notice: t => ui.sys(t, true), keep: u => { window._aimUtter = u; },
  });
  const unlock = media.unlock, playAudio = media.playAudio, sayBasic = media.sayBasic;

  /* ---------- 회의 만들기 ---------- */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  function makeRecognizer() {
    const r = new SR();
    r.lang = "ko-KR"; r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
    return r;
  }
  meeting = window.AIM_MEETING.createMeeting({
    L, api, hasSR: !!SR, makeRecognizer, playAudio, sayBasic, ui, store,
    timers: { set: (f, ms) => setTimeout(f, ms), clear: id => clearTimeout(id) },
    wake: { on: media.wakeOn, off: media.wakeOff }, confirm: m => window.confirm(m), now: () => L.hhmm(), unlock,
    defaultVoices: DEFAULT_VOICES, userLabel: store.get("user", "나"),
  });

  /* ---------- 버튼 ---------- */
  $("mic").onclick = () => meeting.micPress();
  $("saveBtn").onclick = () => { unlock(); meeting.handleInput("회의록 저장"); };
  $("resetBtn").onclick = () => meeting.reset();
  $("kbBtn").onclick = () => { $("typeRow").classList.toggle("on"); if ($("typeRow").classList.contains("on")) input.focus(); };
  document.querySelectorAll(".chip[data-m]").forEach(b => b.onclick = () => {
    if (sending) return; // 올리는 동안 글을 바꾸지 않음(Codex M2.5 2회 #5)
    $("typeRow").classList.add("on");
    input.value = b.dataset.m + input.value.replace(/^@\S+\s*/, "");
    if (draft.length) showEst(); // 지목이 바뀌면 예상 비용도(Codex M2.5 2회 새3)
    input.focus();
  });
  $("bHead").onclick = () => { boardOpen = !boardOpen; renderBoard(meeting.state.board); };
  $("boardBtn").onclick = () => { boardOpen = true; renderBoard(meeting.state.board, true); if (window.innerWidth < 900) $("board").scrollIntoView({ block: "start" }); };
  $("ideaBtn").onclick = () => { // 💡: 적어 둔 글이 있으면 그 주제로, 없으면 최근 대화로
    if (sending) return; // 올리는 동안 입력 글을 가져가지 않음(Codex M2.5 3회 #5)
    unlock(); const t = input.value.trim(); input.value = "";
    meeting.handleInput("아이디어 내 봐" + (t ? ": " + t : ""), false);
  };
  if (window.addEventListener) window.addEventListener("resize", () => renderBoard(meeting.state.board)); // 휴대폰↔PC 폭이 바뀌면 머리글(펼치기 표시)만 다시
  $("sendBtn").onclick = async () => {
    unlock();
    if (picking) await picking; // 파일을 고르고 바로 보내기 — 준비(줄이기·글 뽑기)가 끝난 뒤 함께 보냄
    if (!draft.length) { const t = input.value; input.value = ""; meeting.handleInput(t, false); return; }
    if (sending) return; // 올리는 중에 또 누름(F16)
    if (!meeting.canTake()) { ui.sys("앞 답을 기다리는 말이 이미 3개예요. 조금 뒤에 보내 주세요. (입력한 글과 첨부는 그대로 있어요)", true); return; } // 올린 뒤 대기열에서 거절돼 글·첨부를 잃지 않게(Codex M2.5 1회 #5)
    const t = input.value;
    sending = true; $("sendBtn").disabled = true; $("attBtn").disabled = true; input.readOnly = true; // 올리는 동안 고친 글이 지워지지 않게
    try {
      const att = await uploadDraft(); // 실패하면 입력 글과 첨부 줄을 그대로 둠(F23)
      if (!att) return;
      if (!meeting.canTake()) { ui.sys("올리는 사이 앞 답을 기다리는 말이 3개가 됐어요. 조금 뒤에 다시 보내 주세요. (입력한 글과 첨부는 그대로 있어요)", true); return; } // Codex M2.5 2회 #5
      input.value = ""; draft = []; attErrs = []; renderDraft();
      meeting.handleInput(t, false, att);
    } finally { sending = false; $("sendBtn").disabled = false; $("attBtn").disabled = false; input.readOnly = false; }
  };
  input.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("sendBtn").click(); }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) meeting.onHidden();
    else media.onVisible();
  });

  /* ---------- 파일 첨부(M2.5) — 읽기·검사·글 뽑기는 files.js, 여기서는 화면과 올리기만 ---------- */
  const F = window.AIM_FILES;
  let draft = [], sending = false, estGen = 0, picking = null, attErrs = [], lastEst = null;
  const THUMBS = 30; // 회의당 미리보기 수(넘치면 오래된 것부터)
  function thumbs() { const t = store.get("thumbs", null); return t && t.chat_id === meeting.state.chatId && t.map ? t : { chat_id: meeting.state.chatId, map: {}, order: [] }; }
  function keepThumb(id, url) {
    if (!url) return;
    const t = thumbs(); t.map[id] = url; t.order = (t.order || []).filter(x => x !== id).concat(id);
    while (t.order.length > THUMBS) delete t.map[t.order.shift()];
    if (store.set("thumbs", t) === false) store.set("thumbs", null); // 저장 공간이 차면 미리보기는 버림(대화가 먼저)
  }
  function renderAtt(bubble, att) {
    const box = el("div", "attBox"), map = thumbs().map;
    att.forEach(a => {
      const c = el("span", "att");
      if (map[a.id]) { const im = document.createElement("img"); im.src = map[a.id]; im.alt = a.name; c.appendChild(im); }
      c.appendChild(el("span", "n", "📎 " + a.name + (a.pages ? " · " + a.pages + "쪽" : "")));
      box.appendChild(c);
    });
    bubble.appendChild(box);
  }
  const loadImage = file => new Promise((ok, no) => {
    const url = URL.createObjectURL(file), im = new Image();
    im.onload = () => { URL.revokeObjectURL(url); ok(im); };
    im.onerror = () => { URL.revokeObjectURL(url); no(new Error("그림을 열지 못했어요")); };
    im.src = url;
  });
  const toBlob = (c, type, q) => new Promise(ok => c.toBlob(ok, type, q));
  async function shrinkImage(file) { // 긴 변 1600px로 줄여 JPEG(투명 PNG는 PNG) + 작은 미리보기
    const im = await loadImage(file);
    const w0 = im.naturalWidth, h0 = im.naturalHeight;
    if (!w0 || !h0) throw new Error("그림 크기를 읽지 못했어요");
    const k = Math.min(1, F.LIMITS.imageSide / Math.max(w0, h0)), w = Math.round(w0 * k), h = Math.round(h0 * k);
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const g = c.getContext("2d");
    const png = file.type === "image/png";
    if (!png) { g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); }
    g.drawImage(im, 0, 0, w, h);
    let blob = await toBlob(c, png ? "image/png" : "image/jpeg", 0.85);
    if (png && blob && blob.size > 4 * 1024 * 1024) { g.globalCompositeOperation = "destination-over"; g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); blob = await toBlob(c, "image/jpeg", 0.85); } // 너무 큰 PNG는 JPEG로
    if (!blob) throw new Error("그림을 줄이지 못했어요");
    const t = document.createElement("canvas"), tk = Math.min(1, 160 / Math.max(w, h));
    t.width = Math.max(1, Math.round(w * tk)); t.height = Math.max(1, Math.round(h * tk));
    const tg = t.getContext("2d"); tg.fillStyle = "#fff"; tg.fillRect(0, 0, t.width, t.height); tg.drawImage(c, 0, 0, t.width, t.height);
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: blob.type, w, h, thumb: t.toDataURL("image/jpeg", 0.6) };
  }
  async function sameBytes(a, b) {
    const x = new Uint8Array(await a.arrayBuffer()), y = new Uint8Array(await b.arrayBuffer());
    return x.length === y.length && x.every((v, i) => v === y[i]);
  }
  async function pick(list) {
    const files = [...list].map(f => ({ name: f.name, type: f.type, size: f.size, file: f }));
    const r = F.check(files, draft), errs = r.errors.slice();
    for (const f of r.ok) {
      try {
        const src = f.name + "|" + f.size + "|" + (f.file && f.file.lastModified || 0); // 같은 파일 = 이름·크기·고친 시각이 모두 같음(이름·크기만 같은 다른 폴더 파일은 받음 — Codex M2.5 2회 새4)
        let dup = false;
        for (const x of draft) if (x.src === src && x.file && await sameBytes(x.file, f.file)) { dup = true; break; } // 같은 조건 후보 모두와 비교(Codex M2.5 4회 새3)
        if (dup) throw new Error("이미 넣은 파일이에요(두 번 보내면 비용도 두 배)"); // 내용까지 같을 때만(Codex M2.5 3회 새4)
        const d = { name: f.name, kind: f.kind, size: f.size, src, file: f.file };
        if (f.kind === "image") Object.assign(d, await shrinkImage(f.file));
        else d.bytes = new Uint8Array(await f.file.arrayBuffer());
        if (d.bytes.length > F.LIMITS.fileBytes) throw new Error("줄여도 " + F.MB(d.bytes.length) + "라 너무 커요");
        d.size = d.bytes.length;
        if (f.kind === "pdf") {
          d.pages = await F.pdfPagesDeep(d.bytes);
          if (d.pages === null) throw new Error("PDF로 읽을 수 없거나 쪽수를 셀 수 없는 파일이에요(깨졌거나 PDF가 아님). PDF로 다시 저장해서 올려 주세요");
          if (F.pdfEncrypted(d.bytes)) throw new Error("암호화(잠금)된 PDF라 AI가 읽지 못해요. 암호를 풀고 다시 저장해서 올려 주세요");
          const sum = draft.filter(x => x.kind === "pdf").reduce((n, x) => n + (x.pages || 0), 0) + (d.pages || 0);
          if (sum > F.LIMITS.pdfPages) throw new Error((d.pages > F.LIMITS.pdfPages ? d.pages + "쪽이라" : "한 번에 보내는 PDF가 합계 " + sum + "쪽이라") + " 너무 길어요. " + F.LIMITS.pdfPages + "쪽 안으로 나눠 올려 주세요");
        } else if (f.kind !== "image") {
          const t = await F.toText(f.kind, f.name, d.bytes);
          d.text = t.text; d.cut = t.cut; d.bytes = null; // 글로 바꾼 파일은 글만 올림
        }
        if (draft.length >= F.LIMITS.count) throw new Error("한 번에 " + F.LIMITS.count + "개까지예요");
        if (draft.reduce((n, x) => n + (x.bytes ? x.bytes.length : 0), 0) + (d.bytes ? d.bytes.length : 0) > F.LIMITS.totalBytes) throw new Error("한 번에 합계 " + F.MB(F.LIMITS.totalBytes) + "까지예요");
        draft.push(d);
      } catch (e) { errs.push("'" + f.name + "' — " + ((e && e.message) || e) + "."); }
    }
    errs.forEach(e => ui.sys("📎 " + e, true));
    attErrs = errs; // 첨부 줄에도 보여 줌(대화창 아래로 밀려 안 보일 수 있음)
    renderDraft();
  }
  function renderDraft() {
    const row = $("attRow"), list = $("attList");
    row.classList.toggle("on", draft.length > 0 || attErrs.length > 0);
    $("attErr").textContent = attErrs.length ? "📎 못 넣은 파일: " + attErrs.join(" / ") : "";
    list.textContent = "";
    draft.forEach((d, i) => {
      const c = el("span", "att");
      if (d.thumb) { const im = document.createElement("img"); im.src = d.thumb; im.alt = ""; c.appendChild(im); }
      c.title = d.name;
      c.appendChild(el("span", "n", d.name + " · " + F.MB(d.size) + (d.pages ? " · " + d.pages + "쪽" : "") + (d.cut ? " · 앞부분만" : "")));
      c.appendChild(btn("✕", d.name + " 빼기", () => { if (sending) return; draft.splice(i, 1); attErrs = []; renderDraft(); }));
      list.appendChild(c);
    });
    estimateDraft();
  }
  function estimateDraft() {
    const g = ++estGen, est = $("attEst");
    if (!draft.length) { est.textContent = ""; lastEst = null; return; }
    est.textContent = "예상 비용 계산 중…"; lastEst = null; // 첨부가 바뀌면 옛 견적은 버림(Codex M2.5 2회 새3)
    const files = draft.map(d => ({ kind: d.kind, size: d.size, pages: d.pages || 0, chars: d.text ? d.text.length : 0 }));
    api({ action: "file.estimate", args: { files } }, {}).then(r => { // 세 AI가 함께 읽는 차례는 기본 모델이라 기본 모델 값으로(넉넉히)
      if (g !== estGen) return;
      if (!r || r.error) { est.textContent = "예상 비용을 계산하지 못했어요" + (r && r.error ? ": " + r.error : "") + " — 보낼 수는 있어요."; return; }
      lastEst = r; showEst();
    }).catch(e => { if (g === estGen) est.textContent = "예상 비용을 계산하지 못했어요(" + ((e && e.message) || e) + ") — 보낼 수는 있어요."; });
  }
  function showEst() { // 입력창에 @GPT처럼 지목하면 그 AI 값만(처음 쓰는 사람 점검)
    const r = lastEst, est = $("attEst");
    if (!r) return;
    const per = L.ORDER.map(ai => [ai, Math.round(Number((r.per_ai || {})[ai]) || 0)]);
    const tg = L.targets(input.value || "");
    const who = tg.length ? per.filter(x => tg.includes(x[0])) : per;
    const api = (r.api_for_files || []).filter(a => who.some(x => x[0] === a));
    const sum = who.reduce((n, x) => n + x[1], 0); // 보이는 값의 합(반올림 차이로 합이 안 맞아 보이지 않게)
    est.textContent = "📎 첨부 때문에 더 드는 비용(추정): " + who.map(x => L.LABEL[x[0]] + " " + x[1].toLocaleString() + "원").join(" · ")
      + (tg.length ? " — 지목한 AI만 읽어요." : " — 세 AI가 다 읽으면 약 " + sum.toLocaleString() + "원. 지목하면 그 AI만 읽어요.")
      + (api.length ? " 그림·PDF라 " + api.map(a => L.LABEL[a]).join("·") + "는 구독 대신 API로 가요." : "");
  }
  input.addEventListener("input", () => { if (draft.length) showEst(); });
  const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
  const sha256 = async u8 => hex(await crypto.subtle.digest("SHA-256", u8));
  function b64(u8) { let s = ""; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode.apply(null, u8.subarray(i, i + 32768)); return btoa(s); }
  const newUid = () => "u" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  /** 보내기를 눌렀을 때: 첨부를 조각으로 올림(같은 올리기 번호로 다시 보내도 겹쳐 저장하지 않음) → [{id,name,kind,size,pages,snip}] 또는 실패 시 null */
  async function uploadDraft() {
    const cid = meeting.state.chatId, out = [];
    for (const d of draft) {
      if (d.done && d.done.cid === cid) { out.push(d.done.att); continue; }
      if (!d.uid || d.cid !== cid) { d.uid = newUid(); d.cid = cid; } // 회의를 바꾸면 새 번호(새 회의에 섞이지 않게)
      const meta = { name: d.name, kind: d.kind, size: d.size };
      ui.status("think", "📎 올리는 중…", d.name);
      let r;
      try {
        if (d.text !== undefined) r = await api({ action: "file.put", chat_id: cid, args: { upload: d.uid, meta: Object.assign(meta, { text: d.text, cut: !!d.cut }) } }, {});
        else {
          const parts = Math.ceil(d.bytes.length / F.LIMITS.partBytes), whole = await sha256(d.bytes);
          Object.assign(meta, { pages: d.pages || 0, mime: d.mime || "" });
          for (let n = 0; n < parts; n++) {
            const chunk = d.bytes.subarray(n * F.LIMITS.partBytes, (n + 1) * F.LIMITS.partBytes);
            ui.status("think", "📎 올리는 중… " + (parts > 1 ? (n + 1) + "/" + parts : ""), d.name);
            r = await api({ action: "file.put", chat_id: cid, args: { upload: d.uid, n, parts, whole, part_sha: await sha256(chunk), data: b64(chunk), meta } }, {});
            if (!r || r.error) break;
          }
        }
      } catch (e) { r = { error: (e && e.message) || String(e) }; }
      if (!r || r.error || !r.done) {
        ui.sys("📎 '" + d.name + "'을(를) 올리지 못했어요: " + ((r && r.error) || "다 받지 못함") + " — 입력한 글과 첨부는 그대로 있어요. 다시 보내기를 눌러 주세요.", true);
        ui.status("idle", "올리기 실패", "다시 보내기를 눌러 주세요");
        return null;
      }
      if (meeting.state.chatId !== cid) { ui.sys("📎 올리는 중에 새 회의로 바뀌어 보내지 않았어요. 다시 보내 주세요.", true); return null; }
      const att = { id: r.id, name: (r.file && r.file.name) || d.name, kind: d.kind, size: d.size };
      if (d.pages) att.pages = d.pages;
      if (d.text) att.snip = d.text.slice(0, 800);
      d.done = { cid, att };
      keepThumb(r.id, d.thumb);
      out.push(att);
    }
    return out;
  }
  $("attBtn").onclick = () => { if (!sending) $("attIn").click(); };
  $("attIn").onchange = e => { const fl = e.target.files; if (fl && fl.length) { const p = picking = (picking || Promise.resolve()).then(() => pick(fl)).finally(() => { e.target.value = ""; if (picking === p) picking = null; }); } };

  /* ---------- 설정 화면 ---------- */
  function fillSettings() {
    $("vmode").value = meeting.state.vmode;
    // 채팅 회의 설정(M2.3): 서버에서 회의 상한·메모를 읽어 옴, 빠른 대화 설정은 이 기기
    const st = meeting.state;
    $("fastMode").checked = st.fast; $("saverMode").checked = st.saver; $("contraOn").checked = st.contraOn; $("defaultLead").value = st.defaultLead;
    $("rebutEvery").value = st.rebutEvery || 10; $("hostMemo").value = st.memo || "";
    R.api({ action: "rg", op: "settings.get_chat", args: {} }, {}).then(r => {
      if (r && !r.error) {
        $("chatCap").value = r.chat_cap_krw; $("chatCapInfo").textContent = "이번 달 채팅 회의 " + Math.round(r.chat_month_krw).toLocaleString() + "원 (가격표로 계산한 추정)";
        if (typeof r.host_memo === "string") { $("hostMemo").value = r.host_memo; meeting.setChatPrefs({ memo: r.host_memo }); }
      }
    }).catch(() => {});
    for (const ai of L.ORDER) {
      const sel = $("v_" + ai);
      if (!sel.options.length) VOICES.forEach(v => { const o = document.createElement("option"); o.value = v; o.textContent = v + (DEFAULT_VOICES[ai] === v ? " (기본)" : ""); sel.appendChild(o); });
      sel.value = meeting.state.voices[ai] || DEFAULT_VOICES[ai];
    }
    $("webSet").style.display = isPC ? "none" : "";
    $("subSet").style.display = isPC ? "" : "none"; $("subWeb").style.display = isPC ? "none" : "";
    if (isPC) { const g = subsGen; R.api({ action: "subs.get" }, {}).then(r => { if (r && !r.error && g === subsGen) fillSubs(r); }).catch(() => {}); }
    $("cfgInfo").textContent = cfg ? "연결됨 (" + cfg.api.replace(/^(https:\/\/[^/]+\/macros\/s\/.{6}).*$/, "$1…") + ")" : "연결 안 됨";
  }
  /* ---------- PC 구독 모드(M2.4) ---------- */
  const PLAN = { auto: "자동", sub: "구독", api: "API" };
  function subsText(r) { // 금액 줄 뒤: "Claude 구독 · Gemini 무료(오늘 12번) · GPT API"
    if (!r || !r.mode) return "";
    return L.ORDER.map(ai => {
      const m = (r.effective || r.mode)[ai], n = ((r.usage_today || {})[ai] || {}).ok || 0;
      const word = m === "api" ? "API" : lastVia[ai] === "fallback" ? "API(방금 답 — 구독 도구가 안 됨)" : ai === "gemini" ? "무료" : "구독";
      return L.LABEL[ai] + " " + word + (m !== "api" && n ? "(오늘 " + n + "번" + (ai === "gemini" ? ", 구글이 세는 요청은 더 많을 수 있음" : "") + ")" : "");
    }).join(" · ");
  }
  let subsRefreshing = null, subsAgain = false, subsForm = null, subsGen = 0; // subsGen: 저장할 때마다 +1 — 저장 전에 보낸 읽기가 늦게 와도 덮지 않게(Codex M2.4 2회 #8)
  function refreshSubs() { // 금액 줄의 횟수만 새로 읽음(설정 폼은 건드리지 않음). 읽는 중에 또 오면 끝난 뒤 한 번 더(Codex M2.4 1회 #8)
    if (subsRefreshing) { subsAgain = true; return subsRefreshing; }
    const g = subsGen;
    subsRefreshing = R.api({ action: "subs.get" }, {}).then(r => { if (r && !r.error && g === subsGen) showSubs(r); }).catch(() => {})
      .finally(() => { subsRefreshing = null; if (subsAgain) { subsAgain = false; refreshSubs(); } });
    return subsRefreshing;
  }
  function showSubs(r) { subsInfo = r; if (ui.cost) ui.cost(meeting.state.cost); }
  function fillSubs(r) { // 설정 창을 열 때·저장 뒤에만 폼을 채움
    showSubs(r);
    subsForm = {};
    L.ORDER.forEach(ai => {
      const v = ai === "gpt" && !(r.chosen || {}).gpt ? "default" : r.mode[ai]; // GPT를 직접 고르지 않았으면 '기본'(날짜에 따라 바뀜)
      $("s_" + ai).value = v; subsForm[ai] = v;
    });
    $("gptApiFrom").value = r.gpt_api_from || ""; subsForm.date = $("gptApiFrom").value;
  }
  $("subSave").onclick = async () => {
    const mode = {}; L.ORDER.forEach(ai => { if (!subsForm || $("s_" + ai).value !== subsForm[ai]) mode[ai] = $("s_" + ai).value; }); // 바꾼 회사만(GPT 기본값이 굳지 않게, Codex M2.4 1회 #7)
    const d = $("gptApiFrom").value, args = { mode };
    if (d && (!subsForm || d !== subsForm.date)) args.gpt_api_from = d;
    const g = ++subsGen;
    $("subSave").disabled = true; // 저장 중에 또 누르지 않게(Codex M2.4 3회 B)
    const r = await R.api({ action: "subs.set", args }, {}).catch(e => ({ error: e.message })).finally(() => { $("subSave").disabled = false; });
    if (g !== subsGen) return; // 뒤에 누른 저장이 이미 화면을 바꿈 — 옛 응답은 아무것도 바꾸지 않음
    if (r && !r.error) { fillSubs(r); $("subResult").textContent = "저장했어요: " + L.ORDER.map(ai => L.LABEL[ai] + " " + PLAN[r.mode[ai]]).join(" · ") + (d ? "" : " (날짜 칸이 비어 있어 날짜는 그대로)"); }
    else { $("subResult").textContent = "저장하지 못했어요: " + ((r && r.error) || ""); refreshSubs(); } // 저장 전 읽기는 버렸으니 서버 값을 다시 읽어 금액 줄을 채움(Codex M2.4 4회 B)
  };
  let subChecking = false;
  $("subCheck").onclick = async () => {
    if (subChecking) return; // 두 번 빨리 눌러도 한 번만(U14)
    subChecking = true; $("subCheck").disabled = true; $("subResult").textContent = "도구 확인 중… (AI에게 묻지 않아요, 0원)";
    try {
      const r = await R.api({ action: "subs.status" }, {});
      if (r.error) throw new Error(r.error);
      $("subResult").textContent = L.ORDER.map(ai => { const t = r.tools[ai] || {}; return (t.api_only ? "➖ " : t.installed ? "✅ " : "❌ ") + L.LABEL[ai] + ": " + (t.text || ""); }).join(" / ")
        + " (AI에게 묻지 않고 설치·로그인만 확인했어요, 0원)";
    } catch (e) { $("subResult").textContent = "확인하지 못했어요: " + e.message; }
    finally { subChecking = false; $("subCheck").disabled = false; }
  };
  $("setBtn").onclick = () => { fillSettings(); $("setPanel").classList.add("on"); };
  $("setClose").onclick = () => $("setPanel").classList.remove("on");
  $("prefsSave").onclick = async () => {
    meeting.setChatPrefs({ fast: $("fastMode").checked, saver: $("saverMode").checked, contraOn: $("contraOn").checked, defaultLead: $("defaultLead").value, rebutEvery: $("rebutEvery").value, memo: $("hostMemo").value });
    const r = await R.api({ action: "rg", op: "settings.set_chat", args: { host_memo: $("hostMemo").value } }, {}).catch(e => ({ error: e.message }));
    $("prefsInfo").textContent = r && !r.error ? "저장했어요. 메모는 정기 회의에도 쓰여요." : "빠른 대화 설정은 저장했지만 메모를 서버에 저장하지 못했어요: " + ((r && r.error) || "");
  };
  $("chatCapSave").onclick = async () => {
    const r = await R.api({ action: "rg", op: "settings.set_chat", args: { chat_cap_krw: $("chatCap").value } }, {}).catch(e => ({ error: e.message }));
    $("chatCapInfo").textContent = r && !r.error ? "저장했어요: 이 회의 상한 " + Number(r.chat_cap_krw).toLocaleString() + "원" : "저장하지 못했어요: " + ((r && r.error) || "");
    if (r && !r.error && meeting.state.cost) ui.cost(Object.assign({}, meeting.state.cost, { chat_cap_krw: Number(r.chat_cap_krw) })); // 위 금액 줄도 바로(처음 쓰는 사람 점검)
  };
  $("setPanel").addEventListener("click", e => { if (e.target === $("setPanel")) $("setPanel").classList.remove("on"); });
  /* ---------- M2.2: 답 글 그리기(L.parseMd 결과 → 요소) ---------- */
  function renderInline(parent, parts) {
    (parts || []).forEach(p => {
      if (p.t === "text") parent.appendChild(document.createTextNode(p.v));
      else if (p.t === "b") { const b = document.createElement("strong"); renderInline(b, p.v); parent.appendChild(b); }
      else if (p.t === "code") { const c = document.createElement("code"); c.textContent = p.v; parent.appendChild(c); }
      else if (p.t === "link") { parent.appendChild(linkEl(p.href, p.v)); }
    });
  }
  function linkEl(href, label) {
    const safe = L.safeUrl(href);
    if (!safe) return document.createTextNode(label || "");
    const a = document.createElement("a");
    a.href = safe; a.target = "_blank"; a.rel = "noopener noreferrer"; a.textContent = label || safe;
    return a;
  }
  function renderMd(el, text) {
    L.parseMd(text).forEach(b => {
      if (b.type === "gap") { const g = document.createElement("div"); g.className = "gap"; el.appendChild(g); return; }
      if (b.type === "table") {
        const wrap = document.createElement("div"); wrap.className = "tbl";
        const t = document.createElement("table");
        const tr = document.createElement("tr");
        b.head.forEach(c => { const th = document.createElement("th"); renderInline(th, c); tr.appendChild(th); });
        t.appendChild(tr);
        b.rows.forEach(r => { const row = document.createElement("tr"); r.forEach(c => { const td = document.createElement("td"); renderInline(td, c); row.appendChild(td); }); t.appendChild(row); });
        wrap.appendChild(t); el.appendChild(wrap); return;
      }
      const d = document.createElement("div");
      d.className = b.type === "h" ? "h" : b.type === "li" ? "li" + (b.depth ? " d1" : "") : "p";
      if (b.type === "li") { const m = document.createElement("span"); m.className = "mk"; m.textContent = b.marker; d.appendChild(m); }
      const span = document.createElement("span"); renderInline(span, b.inline); d.appendChild(span);
      el.appendChild(d);
    });
  }
  function renderSources(bubble, sources, note) {
    const box = document.createElement("div"); box.className = "src";
    if (sources.length) {
      box.appendChild(document.createTextNode("🔎 출처: "));
      sources.forEach((s, i) => {
        if (i) box.appendChild(document.createTextNode(" · "));
        box.appendChild(linkEl(s.url, s.title || s.url));
      });
    }
    if (note) { const n = document.createElement("div"); n.textContent = "🔎 " + note; box.appendChild(n); }
    bubble.appendChild(box);
  }

  $("vmode").onchange = e => meeting.setVoiceMode(e.target.value);
  $("replyBtn").onclick = () => { const m = meeting.toggleReply(); ui.sys(m === "off" ? "이제 AI가 글로만 답해요." : "이제 AI가 소리로도 답해요(다음 AI부터)."); };
  for (const ai of L.ORDER) $("v_" + ai).onchange = e => meeting.setVoice(ai, e.target.value);
  document.querySelectorAll("[data-preview]").forEach(b => b.onclick = () => meeting.preview(b.dataset.preview));
  $("cfgClear").onclick = () => {
    if (!confirm("서버 연결 정보를 지울까요? 다시 쓰려면 받은 링크를 다시 열어야 해요.")) return;
    store.set("cfg", null); cfg = null; R.cfg = null; $("setPanel").classList.remove("on"); $("setupPanel").classList.add("on");
  };
  $("setupBtn").onclick = () => {
    const a = $("apiIn").value.trim(), t = $("tokIn").value.trim();
    const c = L.parseHashConfig("#api=" + encodeURIComponent(a) + "&t=" + encodeURIComponent(t));
    if (!c || c.error) { $("setupErr").textContent = (c && c.error) || "두 칸을 모두 채워 주세요."; return; }
    cfg = c; R.cfg = c; store.set("cfg", cfg); $("setupPanel").classList.remove("on");
    ui.sys("설정 완료! 🎤를 눌러 시작하세요."); hello();
  };

  /* ---------- 시작 ---------- */
  async function hello() {
    try {
      const pingGen = subsGen; // ping 도중 ⚙️ 저장을 하면 ping의 옛 설정으로 금액 줄을 되돌리지 않게(Codex M2.4 3회 #8)
      const r = await api({ action: "ping" }, {});
      if (r.error) { ui.sys("서버 연결 문제: " + r.error, true); return; }
      if (r.userName) { store.set("user", r.userName); meeting.setUserLabel(r.userName); }
      if (r.nameMissing) ui.sys("⚠️ .env 파일에 USER_NAME(내 이름)이 비어 있어요. 회의록에 '사용자'로 적혀요.", true);
      if (r.missing && r.missing.length) ui.sys("⚠️ 키가 비어 있어요: " + r.missing.join(", ") + " — 그 AI는 답을 못 해요.", true);
      if (r.missingSub && r.missingSub.length) ui.sys("ℹ️ API 키가 없는 AI(" + r.missingSub.join(", ") + ")는 구독 도구로만 불러요. 검색·AI 목소리는 API 키가 필요해요.");
      if (r.subs) {
        if (pingGen === subsGen) showSubs(r.subs);
        if (r.subs.gpt_notice) { // 날짜가 지나 GPT 기본이 API로 바뀜 — 한 번만 알림(U6·U20)
          ui.sys("ℹ️ 오늘부터 GPT는 API로 불러요(" + r.subs.gpt_api_from + "부터). ⚙️ 'AI 부르는 방법'에서 바꿀 수 있어요.", true);
          R.api({ action: "subs.set", args: { notice_seen: "gpt_api" } }, {}).catch(() => {});
        }
      }
    } catch (e) { ui.sys("서버 연결 문제: " + e.message, true); }
  }
  meeting.init();
  meeting.linkMeetings(store.get("design_links", [])); // 설계서로 연 정기 회의의 결과를 카드에
  if (meeting.state.vmode === "ai" && !store.get("free_voice_notice", false)) { // 🔊 기본값이 무료 기본 목소리로 바뀜(M2.3) — 이미 AI 목소리를 쓰는 사람에게 한 번만
    store.set("free_voice_notice", true);
    ui.sys("💡 기본 목소리(브라우저 내장)는 무료예요. 지금은 AI 목소리(유료)를 쓰고 있어요 — ⚙️에서 바꿀 수 있어요.");
  }
  if (/KAKAOTALK/i.test(navigator.userAgent)) {
    const b = $("banner");
    const url = originalHref.replace(/^https?:\/\//, "");
    b.innerHTML = '카카오톡 안에서는 마이크와 홈 화면 추가가 안 돼요. <a href="intent://' + esc(url) + '#Intent;scheme=https;package=com.android.chrome;end">크롬으로 열기</a>';
    b.classList.add("on");
  }
  if (!cfg) { $("setupPanel").classList.add("on"); if (setupMsg) $("setupErr").textContent = setupMsg; }
  else hello();
  if (!SR) ui.status("idle", "음성 인식 미지원 브라우저", "크롬으로 열면 말로 회의할 수 있어요. 지금은 ⌨️ 글로 쓰기를 쓰세요.");
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
})();
