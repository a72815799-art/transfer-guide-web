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
  const scroll = () => { log.scrollTop = log.scrollHeight; };
  const ui = {
    bubble(h) {
      const d = document.createElement("div");
      d.className = "msg " + h.speaker;
      const name = meeting ? meeting.label(h.speaker) : (L.LABEL[h.speaker] || "나");
      d.innerHTML = '<div class="who">' + esc(name || "") + "<span>" + esc(h.time || "") + "</span></div>";
      const body = document.createElement("div"); body.className = "md";
      renderMd(body, h.text); // M2.2: 굵게·표·목록·링크 — 요소를 직접 만들고 글자는 textContent로만(HTML 끼워 넣기 없음)
      d.appendChild(body);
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
    intro() {
      ui.sys("🎤를 한 번 누르고 회의 주제를 말해 보세요.\n세 AI가 매번 순서를 바꿔 가며 소리로 답하고, 끝나면 다시 듣기 상태가 돼요.\n\"제미나이, ~\"처럼 이름을 부르면 그 AI만 답해요.\n\"회의록 저장\" · \"회의 끝\"도 말로 할 수 있어요. AI가 말할 때 🎤를 누르면 끊고 바로 말할 수 있어요.");
    },
  };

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
    $("typeRow").classList.add("on");
    input.value = b.dataset.m + input.value.replace(/^@\S+\s*/, "");
    input.focus();
  });
  $("sendBtn").onclick = () => { unlock(); const t = input.value; input.value = ""; meeting.handleInput(t, false); };
  input.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("sendBtn").click(); }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) meeting.onHidden();
    else media.onVisible();
  });

  /* ---------- 설정 화면 ---------- */
  function fillSettings() {
    $("vmode").value = meeting.state.vmode;
    for (const ai of L.ORDER) {
      const sel = $("v_" + ai);
      if (!sel.options.length) VOICES.forEach(v => { const o = document.createElement("option"); o.value = v; o.textContent = v + (DEFAULT_VOICES[ai] === v ? " (기본)" : ""); sel.appendChild(o); });
      sel.value = meeting.state.voices[ai] || DEFAULT_VOICES[ai];
    }
    $("webSet").style.display = isPC ? "none" : "";
    $("cfgInfo").textContent = cfg ? "연결됨 (" + cfg.api.replace(/^(https:\/\/[^/]+\/macros\/s\/.{6}).*$/, "$1…") + ")" : "연결 안 됨";
  }
  $("setBtn").onclick = () => { fillSettings(); $("setPanel").classList.add("on"); };
  $("setClose").onclick = () => $("setPanel").classList.remove("on");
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
      const r = await api({ action: "ping" }, {});
      if (r.error) { ui.sys("서버 연결 문제: " + r.error, true); return; }
      if (r.userName) { store.set("user", r.userName); meeting.setUserLabel(r.userName); }
      if (r.nameMissing) ui.sys("⚠️ .env 파일에 USER_NAME(내 이름)이 비어 있어요. 회의록에 '사용자'로 적혀요.", true);
      if (r.missing && r.missing.length) ui.sys("⚠️ 키가 비어 있어요: " + r.missing.join(", ") + " — 그 AI는 답을 못 해요.", true);
    } catch (e) { ui.sys("서버 연결 문제: " + e.message, true); }
  }
  meeting.init();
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
