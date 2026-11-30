/* AI 회의방 — 회의 진행(상태 관리). 브라우저 기능은 deps로 받아서 Node에서도 테스트할 수 있다.
 *
 * deps = {
 *   L: AIM_LOGIC,
 *   api(body, {signal}) -> Promise<json>        // 서버 호출. 네트워크 실패만 throw, 서버 오류는 {error, kind, say}
 *   hasSR: boolean, makeRecognizer() -> rec      // 음성 인식 (Web Speech API 모양)
 *   playAudio(b64) -> {promise, stop()}          // mp3 재생. 실패 시 promise reject({kind:"blocked"|"decode"|...})
 *   sayBasic(ai, text) -> {promise, stop()}      // 브라우저 기본 음성
 *   ui: { bubble(h), sys(text, err) -> handle, removeSys(handle), status(phase, title, sub, ai),
 *         order(text), saved(result), clear(), textMode(), intro() }
 *   store: { get(k, d), set(k, v) }, timers: { set(fn, ms) -> id, clear(id) },
 *   wake: { on(), off() }, confirm(msg) -> boolean, now() -> "HH:MM", unlock()
 * }
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.AIM_MEETING = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  function createMeeting(deps) {
    const L = deps.L, ui = deps.ui, store = deps.store, timers = deps.timers;
    const LABEL = Object.assign({}, L.LABEL, { user: deps.userLabel || "나" });
    const S = {
      hist: store.get("hist", []), round: store.get("round", 0), pending: [], waitingAi: null,
      chatId: store.get("chat_id", null), cost: store.get("chat_cost", null), // 채팅 회의 번호·금액(M2.3)
      lead: store.get("lead", null), defaultLead: store.get("default_lead", "claude"), rebutEvery: store.get("rebut_every", (store.get("lead", null) || {}).rebutEvery || 10), // 설정(새 회의에도 그대로)은 회의별 상태(lead)와 따로 — Codex M2.3 1회 #7
      summary: store.get("summary", null), sumFail: false,
      contraOn: store.get("contra_on", true) !== false, contraIdx: store.get("contra_idx", 0), chairIdx: store.get("chair_idx", 0), avgAsk: store.get("avg_ask", 0), // 반대자·정리자 돌리기, 한 번 묻는 평균 비용(M2.3 3단계)
      saver: !!store.get("saver", false), memo: store.get("memo", ""), fast: store.get("fast_mode", true) !== false, // 빠른 대화 모드(기본 켬, ⚙️에서 끔) // 빠른 대화 담당·앞 대화 요약·절약 모드·나에 대한 메모(M2.3)
      vmode: store.get("vmode", "basic"), voices: Object.assign({}, deps.defaultVoices || {}, store.get("voices", {})),
      hands: false, thinking: false, playing: false, listening: false,
      rid: 0, ctrl: null, q: [], gen: 0, current: null, timer: null, rec: null, silent: 0, warned: {},
    };
    if (!Array.isArray(S.hist)) S.hist = [];
    const newChatId = () => "chat-" + new Date().toISOString().slice(0, 10).replace(/-/g, "") + "-" + Math.random().toString(36).slice(2, 10);
    if (!S.chatId || !/^chat-[A-Za-z0-9-]{4,60}$/.test(S.chatId)) { S.chatId = newChatId(); store.set("chat_id", S.chatId); }
    /* ---------- 아이디어 보드(M2.3 4단계): 이 기기에 먼저 저장하고 서버(PC 데이터 폴더·웹 드라이브)에 올림 ---------- */
    S.board = (b => b && b.chat_id === S.chatId && Array.isArray(b.cards) ? b : Object.assign(L.emptyBoard(), { chat_id: S.chatId }))(store.get("board", null));
    S.designIdx = store.get("design_idx", 0);
    if (store.get("rebut_every", null) === null) store.set("rebut_every", S.rebutEvery); // 예전(회의 상태에만 있던) 반론 간격을 설정으로 옮김(Codex M2.3 2회 #4)
    /** 멈춘 여러 바퀴('이어서 해')는 새로고침 뒤에도 남김(처음 쓰는 사람 점검: 안내대로 했는데 새로고침 뒤 평범한 대화가 됨). 함수(할 일 만들기)는 다시 붙임 */
    function setResume(v) {
      S.resume = v;
      store.set("resume", v ? { chat_id: S.chatId, steps: v.steps.map(x => Object.assign({}, x, { taskFn: undefined })), o: { label: v.o.label, quiet: v.o.quiet, short: v.o.short, search: v.o.search, krw0: v.o.krw0, attach: v.o.attach, given: v.o.given } } : null); // attach·given: 첨부 차례는 안 읽은 AI에게만 같은 파일로(M2.5)
    }
    S.resume = (r => r && r.chat_id === S.chatId && Array.isArray(r.steps) && r.o ? { steps: r.steps.map(ideaTask), o: r.o } : null)(store.get("resume", null));
    let boardQ = Promise.resolve();
    function boardChanged(push) {
      S.board.chat_id = S.chatId;
      if (store.set("board", S.board) === false) warnOnce("boardlocal", "이 브라우저에 보드를 저장하지 못했어요(저장 공간 부족). 서버 저장은 계속 시도해요.");
      if (ui.board) ui.board(S.board);
      if (push !== false) pushBoard();
    }
    /** 서버에 보드 저장(차례대로). 다른 창이 먼저 바꿨으면(충돌) 다시 읽어 합친 뒤 다시 */
    function pushBoard() {
      const cid = S.chatId;
      boardQ = boardQ.then(async () => {
        for (let tries = 0; tries < 3; tries++) {
          if (cid !== S.chatId) return;
          let r;
          try {
            r = await deps.api({ action: "rg", op: "chat.board.put", args: { chat_id: cid, board: { cards: S.board.cards, next: S.board.next }, version: S.board.version || 0 } }, {});
          } catch (e) { r = { error: (e && e.message) || String(e) }; }
          if (cid !== S.chatId) return;
          if (r && r.board && !r.error) { S.board.version = r.board.version; store.set("board", S.board); S.boardFail = false; return; }
          if (r && r.kind === "conflict" && r.current) { adoptServer(r.current); continue; }
          if (!S.boardFail) { S.boardFail = true; ui.sys("⚠️ 보드를 서버에 저장하지 못했어요(이 기기에는 남아 있어요): " + String((r && r.error) || "알 수 없음").slice(0, 120), true); }
          return;
        }
        if (cid === S.chatId && !S.boardFail) { S.boardFail = true; ui.sys("⚠️ 다른 창과 보드 저장이 계속 겹쳐서 서버에 저장하지 못했어요(이 기기에는 남아 있어요). 잠시 뒤 다시 바꾸면 저장돼요.", true); }
      });
      return boardQ;
    }
    function adoptServer(cur) {
      const m = L.mergeBoard(S.board, cur);
      S.board = Object.assign(m.board, { chat_id: S.chatId, version: cur.version || 0 });
      if (m.renum.length) ui.sys("📋 다른 창에서 만든 카드와 번호가 겹쳐서 바꿨어요: " + m.renum.map(x => x[0] + "번→" + x[1] + "번").join(", "));
      store.set("board", S.board);
      if (ui.board) ui.board(S.board);
    }
    /** 열 때 서버 보드를 읽어 이 기기 것과 합침(다른 기기에서 연 회의도 보드가 보이게) */
    async function loadBoard() {
      const cid = S.chatId;
      try {
        const r = await deps.api({ action: "rg", op: "chat.board.get", args: { chat_id: cid } }, {});
        if (cid !== S.chatId || !r || r.error) return;
        const local = JSON.stringify(S.board.cards);
        if (r.board) adoptServer(r.board);
        if (!r.board ? S.board.cards.length : JSON.stringify(S.board.cards) !== JSON.stringify(r.board.cards)) pushBoard(); // 이 기기에만 있던 것을 올림
        else if (local !== JSON.stringify(S.board.cards) && ui.board) ui.board(S.board);
      } catch (e) { /* 연결이 안 되면 이 기기 보드만 */ }
    }
    /** 서버 요청: 채팅 회의 번호를 붙이고, 돌아온 금액을 화면 위에 보여 줌(M2.3 1단계) */
    async function call(body, opt) {
      const cid = S.chatId;
      const r = await deps.api(Object.assign({ chat_id: cid }, body), opt || {});
      if (r && r.cost && cid === S.chatId) showCost(r.cost); // 다른 회의로 바꾼 뒤 늦게 온 금액은 새 화면에 쓰지 않음
      return r;
    }
    function showCost(c) {
      S.cost = c; store.set("chat_cost", c);
      if (ui.cost) ui.cost(c);
      const warn = (k, used, cap, what) => {
        if (cap > 0 && used >= cap * 0.8 && store.get(k, "") !== S.chatId + "|" + (k === "warn_month" ? String(c.cap_krw) : String(cap))) {
          store.set(k, S.chatId + "|" + (k === "warn_month" ? String(c.cap_krw) : String(cap)));
          ui.sys("💰 " + what + " 상한의 80%를 넘었어요(" + Math.round(used).toLocaleString() + "원 / " + Math.round(cap).toLocaleString() + "원).", true);
        }
      };
      warn("warn_chat", c.chat_krw || 0, c.chat_cap_krw || 0, "이 회의");
      warn("warn_month", c.month_krw || 0, c.cap_krw || 0, "이번 달");
    }

    const CONTEXT_CHARS = 150000; // AI에게는 최근 대화만 보냄 (회의록 저장은 전체)
    function recent(hist) {
      // 이번 라운드(마지막 사용자 발언부터)는 꼭 넣고, 너무 긴 발언은 뒷부분만. 남은 자리에 이전 대화를 채움
      let u = hist.length - 1;
      while (u > 0 && hist[u].speaker !== "user") u--;
      const cut = h => String(h.text).length > CONTEXT_CHARS / 2 ? Object.assign({}, h, { text: "(앞부분 생략) " + String(h.text).slice(-CONTEXT_CHARS / 2) }) : h;
      if (u >= 0 && hist.slice(u).reduce((n, h) => n + String(h.text).length, 0) > CONTEXT_CHARS) {
        const cur = hist.slice(u).map(cut);
        return cur;
      }
      return recentPlain(hist);
    }
    function recentPlain(hist) {
      let total = 0, i = hist.length;
      while (i > 0 && total + String(hist[i - 1].text || "").length <= CONTEXT_CHARS) { total += String(hist[i - 1].text || "").length; i--; }
      const out = hist.slice(Math.min(i, hist.length - 1));
      const last = out[out.length - 1];
      if (out.length === 1 && last && String(last.text).length > CONTEXT_CHARS) // 한 발언이 너무 길면 뒷부분만
        out[0] = Object.assign({}, last, { text: "(앞부분 생략) " + String(last.text).slice(-CONTEXT_CHARS) });
      return out;
    }
    const warnOnce = (k, msg) => { if (!S.warned[k]) { S.warned[k] = 1; ui.sys(msg, true); } };
    const save = () => {
      // 대화와 순서를 함께 저장. 저장 공간이 차면 바로 알림 (새로고침하면 뒷부분이 사라질 수 있으므로)
      if (store.set("hist", S.hist) === false || store.set("round", S.round) === false)
        warnOnce("storage", "이 브라우저의 저장 공간이 가득 찼어요. 새로고침하면 최근 대화가 사라질 수 있으니, 지금 '회의록 저장'을 눌러 파일로 남긴 뒤 '새 회의'로 시작해 주세요.");
    };
    const orderText = () => { // 빠른 대화(M2.3): 지금 담당과 다음 반론까지
      if (!S.fast) return "다음 순서: " + L.rotated(S.round).map(a => L.LABEL[a]).join(" → ") + " · 이름을 부르면 그 AI만 답해요" + (S.saver ? " · 절약 모드" : "");
      const st = Object.assign({ lead: S.defaultLead, turn: 0 }, S.lead, { rebutEvery: S.rebutEvery });
      return "지금 담당: " + L.LABEL[st.lead || S.defaultLead] + " · 반론까지 " + L.rebutLeft(st) + "번 · 모두 들으려면 '다들 어때?'" + (S.saver ? " · 절약 모드" : "");
    };
    function add(h) { S.hist.push(h); save(); return ui.bubble(h); }
    function setUserLabel(name) { if (name) LABEL.user = name; }

    /* ---------- 상태 표시 ---------- */
    function idleStatus() {
      if (S.hands) return;
      ui.status("idle", "🎤를 눌러 말하기", deps.hasSR ? "한 번 누르면 말하기 → 세 AI 답 → 다시 듣기가 이어져요" : "글로 쓰려면 ⌨️ 글로 쓰기");
    }

    /* ---------- 말하기 ---------- */
    function stopSpeak() {
      if (S.ttsCtrl) { try { S.ttsCtrl.abort(); } catch (e) { /* 무시 */ } S.ttsCtrl = null; } // 준비 중인 음성 요청도 취소
      S.q.length = 0; S.gen++;
      if (S.current) { try { S.current.stop(); } catch (e) { /* 무시 */ } }
      S.current = null; S.playing = false;
    }

    function speak(ai, text, rid, bubble) {
      if (S.vmode === "off" || !text) return;
      const item = { ai, text, rid, audio: null, bubble }; // bubble: 소리를 못 내면 표시할 말풍선(M2.1)
      if (S.vmode === "ai") {
        if (!S.ttsCtrl && typeof AbortController !== "undefined") S.ttsCtrl = new AbortController();
        const signal = S.ttsCtrl ? S.ttsCtrl.signal : undefined;
        item.audio = call({ action: "tts", ai, text: L.cleanForSpeech(text).slice(0, 3800), voice: S.voices[ai] }, { signal })
          .then(r => {
            if (r && r.audio) return r.audio;
            if (rid !== S.rid || (signal && signal.aborted)) return null; // 끊겼거나 읽어주기를 끈 뒤의 실패는 알리지 않음
            warnOnce("tts", "AI 목소리를 못 만들어서 기본 목소리로 읽을게요. (이유: " + ((r && r.error) || "알 수 없음") + ")");
            return null;
          })
          .catch(e => {
            if ((e && e.name === "AbortError") || rid !== S.rid || (signal && signal.aborted)) return null;
            warnOnce("tts", "AI 목소리를 못 불러와서 기본 목소리로 읽을게요. (이유: " + ((e && e.message) || e) + ")");
            return null;
          });
      }
      S.q.push(item);
      pump();
    }

    async function pump() {
      if (S.playing) return;
      while (S.q.length && S.q[0].rid !== S.rid) S.q.shift(); // 끊긴 라운드의 음성은 버림
      if (!S.q.length) { afterIdle(); return; }
      const it = S.q.shift(), g = ++S.gen;
      S.playing = true;
      let b64 = null;
      if (it.audio) {
        ui.status("speak", LABEL[it.ai] + " 목소리 준비 중…", it.text, it.ai);
        b64 = await it.audio;
      }
      if (g !== S.gen) return;
      ui.status("speak", LABEL[it.ai] + " 말하는 중", it.text, it.ai);
      let ok = false;
      if (b64) {
        try {
          S.current = deps.playAudio(b64);
          await S.current.promise;
          ok = true;
        } catch (e) {
          if (g !== S.gen) return;
          if (e && e.kind === "blocked") warnOnce("blocked", "브라우저가 소리 재생을 막았어요. 화면을 한 번 누른 뒤 🎤를 다시 눌러 주세요. 지금은 기본 목소리로 읽을게요.");
          else warnOnce("decode", "AI 목소리 파일을 재생하지 못해서 기본 목소리로 읽을게요.");
        }
      }
      if (!ok && g === S.gen) {
        try {
          S.current = deps.sayBasic(it.ai, L.SAY[it.ai] + ". " + L.cleanForSpeech(it.text));
          await S.current.promise;
        } catch (e) {
          if (g !== S.gen) return; // 사용자가 끊었거나 끔 → 표시 안 함
          warnOnce("basic", "기본 목소리도 쓸 수 없어요" + (e && e.message ? " (" + e.message + ")" : "") + ". 글로만 보여 드릴게요.");
          if (it.bubble && ui.noSound) ui.noSound(it.bubble); // AI 목소리·기본 목소리 둘 다 실패한 답에만(M2.1)
        }
      }
      if (g !== S.gen) return;
      S.current = null; S.playing = false;
      pump();
    }

    /* ---------- 듣기 ---------- */
    function busy() { return S.thinking || S.playing || S.q.length > 0; }
    function afterIdle() {
      if (busy()) return;
      if (S.pending && S.pending.length) { const p = S.pending.shift(); handleInput(p.text, false, p.att); return; } // 기다리던 글(명령 포함)을 이어서 — 첨부도 함께(M2.5)
      if (S.hands) scheduleListen(350); else idleStatus();
    }
    function scheduleListen(ms) {
      if (S.timer != null || S.listening) return;
      S.timer = timers.set(() => { S.timer = null; listen(); }, ms);
    }
    function cancelListen() {
      if (S.timer != null) { timers.clear(S.timer); S.timer = null; }
      const rec = S.rec;
      S.rec = null; S.listening = false;
      if (rec) { try { rec.abort(); } catch (e) { /* 무시 */ } }
    }

    function listen() {
      if (!S.hands || S.listening || busy()) return;
      let rec;
      try { rec = deps.makeRecognizer(); } catch (e) { rec = null; }
      if (!rec) { stopMeeting(null); ui.sys("음성 인식을 시작할 수 없어요. 크롬으로 열어 주세요. 지금은 글로 입력할 수 있어요.", true); ui.textMode(); return; }
      S.rec = rec;
      let fin = "", live = "", finished = false;
      rec.onresult = e => {
        if (S.rec !== rec) return; // 이미 취소된 듣기의 늦은 결과
        fin = ""; live = "";
        for (const r of Array.from(e.results)) { if (r.isFinal) fin += r[0].transcript; else live += r[0].transcript; }
        ui.status("listen", "듣는 중…", (fin + live) || "말씀하세요");
      };
      rec.onerror = e => {
        if (S.rec !== rec) return;
        const er = e && e.error;
        if (er === "not-allowed" || er === "service-not-allowed") {
          stopMeeting(null);
          ui.status("idle", "마이크 권한이 필요해요", "주소창 왼쪽 자물쇠 → 권한 → 마이크 허용 후 다시 눌러 주세요");
          ui.sys("마이크가 허용되지 않았어요. 주소창 왼쪽 자물쇠(또는 ⓘ) → 권한 → 마이크를 '허용'으로 바꾼 뒤 🎤를 다시 눌러 주세요.", true);
        } else if (er === "audio-capture") {
          stopMeeting(null);
          ui.sys("마이크를 찾을 수 없어요. 마이크가 연결돼 있는지 확인해 주세요.", true);
        } else if (er === "network") {
          warnOnce("srnet", "음성 인식이 인터넷 연결 문제로 잠깐 안 돼요. 계속 시도할게요.");
        }
      };
      rec.onend = () => {
        if (S.rec !== rec || finished) return; // 이미 취소된 듣기
        finished = true; S.rec = null; S.listening = false;
        if (!S.hands) return;
        const t = (fin || live).trim();
        if (t) { S.silent = 0; handleInput(t, true); }
        else {
          S.silent++;
          if (S.silent >= 8) { stopMeeting(null); ui.status("idle", "쉬는 중", "한동안 말이 없어 멈췄어요. 🎤를 누르면 이어서 해요"); return; }
          scheduleListen(250);
        }
      };
      try {
        rec.start(); S.listening = true; S.startFails = 0;
        ui.status("listen", "듣는 중…", "말씀하세요");
      } catch (e) {
        S.rec = null; S.listening = false;
        S.startFails = (S.startFails || 0) + 1;
        if (S.startFails >= 5) {
          S.startFails = 0;
          stopMeeting(null);
          ui.sys("음성 인식을 시작하지 못했어요. 마이크가 연결·허용돼 있는지 확인한 뒤 🎤를 다시 눌러 주세요. 지금은 ⌨️ 글로 쓰기를 쓸 수 있어요.", true);
          ui.textMode();
          return;
        }
        scheduleListen(600);
      }
    }

    /* ---------- 회의 시작·끊기·멈춤 ---------- */
    function interruptRound() {
      cancelListen(); // 다른 일을 시작하면 열려 있던 마이크도 닫음 (AI 소리가 말로 들어가지 않게)
      if (S.thinking && S.waitingAi) ui.sys(L.LABEL[S.waitingAi] + " 답을 기다리던 중이라 끊었어요"); // 끊긴 것을 알림(수정모음 1번)
      S.waitingAi = null;
      const run = S.run; // 여러 바퀴가 도중에 끊김 → 끊는 바로 그때 남은 차례를 '이어서 해'로(늦은 답을 기다리지 않음 — Codex M2.3 1회 #6)
      if (run && run.rid === S.rid && run.o.label && run.k < run.steps.length && run.cid === S.chatId) {
        setResume({ steps: run.steps.slice(run.k), o: Object.assign({}, run.o, { krw0: run.krw }) });
        ui.sys("⏸ " + run.o.label + " — " + run.steps.length + "차례 중 " + run.k + "차례까지 하고 멈췄어요. 보드는 남아 있어요 — '이어서 해'라고 하면 남은 차례를 이어 가요.");
      }
      S.run = null;
      S.rid++;
      if (S.ctrl) { try { S.ctrl.abort(); } catch (e) { /* 무시 */ } }
      S.ctrl = null; S.thinking = false;
      stopSpeak();
    }
    function startHands() {
      if (!S.hands) { S.hands = true; S.silent = 0; deps.wake.on(); }
    }
    function stopMeeting(msg) {
      const was = S.hands;
      S.hands = false;
      if (S.pending.length) ui.sys("⏳ 보내지 못한 글 " + S.pending.length + "개: " + S.pending.map(p => "«" + (p.text.length > 20 ? p.text.slice(0, 20) + "…" : p.text) + (p.att && p.att.length ? " 📎" + p.att.length : "") + "»").join(" ") + " — 다시 보내 주세요."); // (Codex M2.2 3회 #4)
      S.pending = [];
      cancelListen();
      interruptRound();
      deps.wake.off();
      if (msg && was) ui.sys(msg);
      ui.status("idle", "멈춤", "🎤를 누르면 다시 시작해요");
    }

    function micPress() {
      if (deps.unlock) deps.unlock();
      if (busy()) { // AI가 말하는/생각하는 중 → 끊고 바로 사용자 차례
        if (S.pending.length) { S.pending = []; ui.sys("기다리던 글은 보내지 않았어요(🎤로 끼어듦)."); }
        interruptRound();
        if (!deps.hasSR) { idleStatus(); return; }
        startHands(); S.silent = 0; cancelListen(); listen();
        return;
      }
      if (!deps.hasSR) { ui.textMode(); ui.sys("이 브라우저는 음성 인식을 지원하지 않아요. 크롬으로 열어 주세요. 지금은 글로 입력할 수 있어요.", true); return; }
      if (S.hands) { stopMeeting(null); return; }
      startHands(); cancelListen(); listen();
    }

    /* ---------- 입력 처리 ---------- */
    function handleInput(text, fromVoice, att) {
      text = String(text || "").trim();
      att = Array.isArray(att) && att.length ? att : null; // 올린 첨부(M2.5): [{id,name,kind,size,pages,snip}]
      if (!text && att) text = "이 파일 봐 줘";
      if (!text) return;
      const cmd = L.command(text);
      if (cmd === "stop") {
        if (S.hands || busy()) stopMeeting("🛑 음성 회의를 멈췄어요.");
        else ui.sys("지금은 음성 회의 중이 아니에요.");
        return;
      }
      if (!fromVoice && busy()) { // 저장·진단도 앞 답이 끝난 뒤(Codex M2.2 1회 #5) // ⌨️ 글은 앞 라운드를 끊지 않고 끝난 뒤 이어서(🎤는 지금처럼 끊음) — 수정모음 1번
        if (S.pending.length >= 3) { ui.sys("앞 답을 기다리는 말이 이미 3개예요. 조금 뒤에 보내 주세요.", true); return; }
        S.pending.push({ text, att });
        ui.sys("⏳ 앞 답이 끝나면 이어서 보낼게요: " + (text.length > 30 ? text.slice(0, 30) + "…" : text) + (att ? " (📎 " + att.length + "개)" : ""));
        return;
      }
      if (cmd === "diagnose") return diagnose();
      if (cmd === "save") return saveMinutes();
      return send(text, att);
    }
    /** 이 회의의 가장 최근 첨부 묶음("그 파일 다시 봐줘") */
    function lastAttach() {
      for (let i = S.hist.length - 1; i >= 0; i--) if (S.hist[i].speaker === "user" && S.hist[i].att && S.hist[i].att.length) return S.hist[i].att;
      return null;
    }

    /** 말 하나 처리(M2.3): 누가 답할지 정하고(planTurn) → 단계들을 차례로 묻는다(runSteps). 토론·아이디어·파 봐도 runSteps를 씀 */
    async function send(text, att) {
      const bc = att ? null : L.boardCommand(text); // 첨부한 말은 보드 명령으로 보지 않음
      if (bc && (bc.cmd === "star" || bc.cmd === "drop" || bc.cmd === "show")) { add({ speaker: "user", text, time: deps.now() }); boardQuick(bc); afterIdle(); return; } // AI 부르지 않음
      interruptRound(); // 이전 라운드가 남아 있으면 끊고 새로 시작
      const rid = ++S.rid, ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      S.ctrl = ctrl;
      add(Object.assign({ speaker: "user", text, time: deps.now() }, att ? { att } : {}));
      if (bc) return boardAsk(bc, rid, ctrl);
      let attach = att;
      if (!attach && L.AGAIN_FILE_RE.test(text)) { // "그 파일 다시 봐줘" → 가장 최근 첨부 묶음을 다시(M2.5)
        attach = lastAttach();
        if (attach) ui.sys("📎 최근 첨부(" + attach.map(a => a.name).join(", ") + ")를 다시 보내요.");
      }
      if (!attach && L.RESUME_RE.test(text) && S.resume) { const rs = S.resume; setResume(null); ui.sys("▶ " + rs.o.label + " 남은 " + rs.steps.length + "차례를 이어 가요."); return runSteps(rs.steps, Object.assign({}, rs.o, { rid, ctrl })); }
      if (!attach && L.IDEA_RE.test(text) && !L.targets(text).length) return ideaMode(rid, ctrl);
      const short = !!(L.shortAsk && L.shortAsk(text)); // 짧은 답(M2.1)
      let search = !!(L.searchAsk && L.searchAsk(text)); // 인터넷 검색(M2.2)
      if (search && attach) { search = false; ui.sys("📎 첨부가 있어 검색 없이 답해요."); } // 질문함 1201-07
      if (search) ui.sys("🔎 인터넷 검색을 켜서 물어요. 조금 더 걸리고, 최근 회의 내용이 검색에 쓰일 수 있어요.");
      const plan = S.fast ? L.planTurn(text, Object.assign({ lead: S.defaultLead }, S.lead, { defaultLead: S.defaultLead, rebutEvery: S.rebutEvery }))
        : (t => ({ all: !t.length, steps: t.map(ai => ({ ai })), state: S.lead, note: "" }))(L.targets(text)); // 빠른 대화를 끄면 예전처럼 모두(지목하면 그 AI만)
      if (attach && plan.steps) { // 첨부 차례는 반론 없음 — 빼는 반론은 상태에도 남기지 않음(지목 있음: Codex M2.5 3회 새1, 지목 없음: 4회 새1)
        if (plan.steps.some(x => x.kind === "rebut") || (plan.state && plan.state.needReply && !(S.lead && S.lead.needReply)))
          plan.state = Object.assign({}, plan.state, { needReply: false, turn: (L.TOPIC_RE.test(String(text).toLowerCase()) && !L.targets(text).length ? 0 : ((S.lead && S.lead.turn) || 0)) + 1 }); // 새 주제면 횟수도 새로(Codex M2.5 5회 #3)
        plan.steps = plan.steps.filter(x => x.kind !== "rebut");
        plan.note = "";
      }
      S.lead = plan.state; store.set("lead", S.lead);
      let steps;
      if (L.DEBATE_RE.test(String(text).toLowerCase()) && !L.targets(text).length) { // 토론: 두 바퀴 + 정리(M2.3 3단계)
        steps = L.debatePlan(S.round, S.chairIdx); S.round++; S.chairIdx++; store.set("chair_idx", S.chairIdx); save();
        if (S.saver) steps.forEach((x, i) => { if (x.kind !== "chair" && i % 3 !== 0) x.brief = true; }); // 절약 모드: 바퀴마다 한 명만 자세히
        ui.sys("🗣 토론: 두 바퀴 + 정리라 보통 답보다 약 2배 비용이에요" + (S.avgAsk ? "(예상 약 " + Math.round(S.avgAsk * steps.length).toLocaleString() + "원)" : "") + ". 정리자: " + L.LABEL[steps[steps.length - 1].ai]
          + (S.vmode !== "off" ? " — 소리로는 정리만 읽어요." : ""));
      } else if (plan.all || (attach && !L.targets(text).length)) { // 세 AI 함께 — 지목 없이 첨부하면 세 AI가 모두 읽음(M2.5 A1): 돌아가는 순서, 반대자는 맨 끝(돌림), 절약 모드면 한 명만 자세히
        const ao = L.allOrder(S.round, S.contraIdx, S.contraOn && !short && !attach); S.round++; save(); // 첨부를 읽는 차례는 반론 역할 없이(계획 (11)-1 A1)
        steps = ao.order.map((ai, i) => ({ ai, brief: !!(S.saver && i !== 0), task: ai === ao.contra ? L.TASK3.contra : "" })); // 절약 모드: 한 명만 자세히(반대자도 짧게)
        if (ao.contra) { S.contraIdx++; store.set("contra_idx", S.contraIdx); ui.sys("⚔️ 이번 반대자: " + L.LABEL[ao.contra]); }
      } else {
        steps = plan.steps;
        if (attach) { const tg = L.targets(text); steps = steps.filter(x => tg.includes(x.ai) && x.kind !== "rebut"); } // 첨부는 지목한 AI만 읽음 — 반론으로 다른 AI에 원본이 가지 않게(Codex M2.5 2회 새1)
        if (steps.length && steps.length < L.ORDER.length && !steps.some(x => x.kind === "rebut"))
          ui.sys("→ " + steps.map(x => L.LABEL[x.ai]).join("·") + "에게만 물었어요" + (steps[0].fast ? " (빠른 대화 — 모두 들으려면 '다들 어때?')" : ""));
        if (plan.note === "반론 차례" && steps[0].kind === "rebut") ui.sys("🗣 반론 차례: " + steps.map(x => L.LABEL[x.ai]).join("·"));
      }
      const leadAfter = (step, entry, list) => { // 담당 답이 결론·추천을 내면 반론 한 번(9-3 ③, Codex 테스트 T33)
        if (attach || !S.fast || step.kind || !step.fast || step.ai !== (S.lead && S.lead.lead) || list.some(x => x.kind === "rebut") || !L.LEAD_CONCLUDE_RE.test(entry.text)) return;
        const others = L.ORDER.filter(a => a !== step.ai);
        others.forEach((ai, i) => list.push({ ai, fast: true, brief: true, kind: "rebut", task: L.TASK.rebut(step.ai, i > 0) }));
        S.lead = Object.assign({}, S.lead, { turn: 0, needReply: true }); store.set("lead", S.lead);
        ui.sys("🗣 담당이 결론을 내서 반론 차례: " + others.map(a => L.LABEL[a]).join("·"));
      };
      await runSteps(steps, Object.assign({ rid, ctrl, short, search, label: steps.length > 3 ? "토론" : attach && steps.length > 1 ? "첨부 읽기" : "", after: leadAfter },
        attach ? { attach: attach.map(a => a.id), given: [] } : {}));
    }

    /* ---------- 아이디어 모드·보드 명령(M2.3 4단계) — 모두 runSteps(같은 여러 바퀴 장치)를 씀 ---------- */
    const estimate = n => S.avgAsk ? "(예상 약 " + Math.round(S.avgAsk * n).toLocaleString() + "원)" : "";
    function nextChair() { const c = S.chairIdx; S.chairIdx++; store.set("chair_idx", S.chairIdx); return c; }
    /** 답에서 아이디어를 뽑아 카드로 → 화면에는 카드 번호를 붙인 글 */
    function ideasToCards(step, text, extra) {
      const p = L.parseIdeas(text);
      const nums = L.addIdeas(S.board, p.ideas, step.ai, extra);
      if (nums.length) boardChanged();
      if (p.bad) ui.sys("⚠️ 카드로 못 바꾼 줄 " + p.bad + "개(모양이 깨짐) — 원래 답은 그대로 있어요.", true);
      if (!nums.length && !p.bad) ui.sys("(" + L.LABEL[step.ai] + " 답에서 카드로 만들 아이디어를 찾지 못했어요)");
      return { text: L.numberIdeas(text, nums), view: L.prettyIdeas(text, nums) }; // AI·회의록은 번호 붙은 IDEA 줄, 화면은 읽기 좋게
    }
    function shapeAnswer(step, text) {
      if (step.kind === "idea1" || step.kind === "idea2" || step.kind === "extract") return ideasToCards(step, text);
      if (step.kind === "merge") return ideasToCards(step, text, { from: step.from });
      if (step.kind === "idea3") {
        const p = L.parseScores(text), k = L.applyScores(S.board, p.scores);
        if (k) boardChanged();
        if (p.bad) ui.sys("⚠️ 점수로 못 바꾼 줄 " + p.bad + "개 — 원래 답은 그대로 있어요.", true);
        return { text, view: L.prettyIdeas(text, []) };
      }
      if (step.kind === "deep" || step.kind === "deepChair") {
        const c = cardOf(step.cardId, step.card);
        if (c) {
          c.deepParts = Object.assign({}, c.deepParts, { [step.kind === "deepChair" ? "chair" : step.ai]: String(text).slice(0, 3000) });
          if (step.kind === "deepChair") { c.deep = String(text).slice(0, 3000); c.verdict = L.verdictOf(text); }
          c.t = Date.now(); boardChanged();
        }
        return text;
      }
      if (step.kind === "design") return designReady(step, text);
      return text;
    }
    /** 카드 찾기: 고유 id로(두 창 합침으로 번호가 바뀌어도 같은 카드에 붙게 — Codex M2.3 1회 #4), id가 없던 옛 기록만 번호로 */
    function cardOf(id, n) {
      if (id) return S.board.cards.find(c => c.id === id) || null;
      return typeof n === "number" ? L.card(S.board, n) : null;
    }
    /** 아이디어 모드 차례의 할 일(보드를 묻는 그때 읽음). 고르기는 이번 모드에서 나온 카드만 점수(보드가 커도 비용이 늘지 않게 — 처음 쓰는 사람 점검) */
    function ideaTask(x) {
      if (x.kind === "idea1") x.taskFn = () => L.TASK4.idea1(x.persp, L.boardText(S.board));
      else if (x.kind === "idea2") x.taskFn = () => L.TASK4.idea2(L.boardText(S.board));
      else if (x.kind === "idea3") x.taskFn = () => {
        const mine = S.board.cards.filter(c => c.n >= (x.since || 0));
        return L.TASK4.idea3(L.boardText(mine.some(c => !c.dropped) ? Object.assign({}, S.board, { cards: mine }) : S.board, 3500));
      };
      return x;
    }
    function ideaMode(rid, ctrl) {
      const steps = L.ideaPlan(S.round, nextChair(), S.round); S.round++; save();
      steps.forEach(x => { x.since = S.board.next; ideaTask(x); });
      if (S.saver) steps.forEach((x, i) => { if (x.kind === "idea2" && i % 3 !== 0) x.brief = true; }); // 절약 모드: 섞기 바퀴는 한 명만 자세히
      ui.sys("💡 아이디어 모드: 넓히기 → 섞기 → 고르기 3바퀴라 보통 답보다 약 3배 비용이에요" + estimate(steps.length) + ". 정리자: " + L.LABEL[steps[steps.length - 1].ai]
        + (S.vmode !== "off" ? " — 소리로는 마지막 고르기만 읽어요." : ""));
      if (ui.board) ui.board(S.board, true);
      return runSteps(steps, { rid, ctrl, label: "아이디어 모드" });
    }
    function boardQuick(bc) {
      if (bc.cmd === "show") { if (ui.board) ui.board(S.board, true); ui.sys("📋 보드 카드 " + S.board.cards.filter(c => !c.dropped).length + "개"); return; }
      const c = L.card(S.board, bc.nums[0]);
      if (!c) { ui.sys(bc.nums[0] + "번 카드가 없어요.", true); return; }
      if (bc.cmd === "star") { c.star = bc.toggle ? !c.star : !bc.unstar; ui.sys((c.star ? "⭐ " : "☆ ") + c.n + "번 " + c.name + (c.star ? " 별표" : " 별표 뺌")); }
      else { c.dropped = !bc.undo; ui.sys((c.dropped ? "🗑 " : "↩ ") + c.n + "번 " + c.name + (c.dropped ? " 버림(보드 아래 '버린 카드'에서 되살릴 수 있어요)" : " 되살림")); }
      c.t = Date.now(); boardChanged();
    }
    /** 보드 버튼: 별표·버리기는 대화에 남기지 않고 바로, 나머지는 말로 한 것처럼(대기열·끊기 규칙 그대로) */
    function boardButton(cmd, nums) {
      nums = (nums || []).map(Number).filter(n => n > 0);
      if ((cmd === "merge" && nums.length !== 2) || ((cmd === "deep" || cmd === "star" || cmd === "drop" || cmd === "undrop") && !nums.length)) return; // 두 번 누르기 등으로 고른 카드가 비었으면 아무것도 보내지 않음(처음 쓰는 사람 점검)
      if (cmd === "star" || cmd === "drop" || cmd === "undrop") return boardQuick({ cmd: cmd === "undrop" ? "drop" : cmd, nums, undo: cmd === "undrop", toggle: cmd === "star" });
      const say = cmd === "merge" ? nums[0] + "번이랑 " + nums[1] + "번 합쳐 봐" : cmd === "deep" ? nums[0] + "번 파 봐"
        : cmd === "design" ? (nums.length ? nums.map(n => n + "번").join("·") + " 설계서 만들어 줘" : "설계서 만들어 줘") : cmd === "idea" ? "아이디어 내 봐" : "";
      if (!say) return;
      if (cmd === "design") S.designNums = nums.length ? nums : null; // 고른 카드를 그대로
      handleInput(say, false);
    }
    function boardAsk(bc, rid, ctrl) {
      const live = n => { const c = L.card(S.board, n); return c && !c.dropped ? c : null; };
      const fail = msg => { ui.sys(msg, true); afterIdle(); };
      if (bc.cmd === "merge") {
        const a = live(bc.nums[0]), b = live(bc.nums[1]);
        if (!a || !b || a === b) return fail("합칠 카드를 찾지 못했어요(" + bc.nums.join("·") + "번). 📋 보드에서 번호를 확인해 주세요.");
        const ai = L.rotated(S.round)[0]; S.round++; save();
        return runSteps([{ ai, kind: "merge", from: [a.n, b.n], task: L.TASK4.merge(L.boardText({ cards: [a] }), L.boardText({ cards: [b] })) }], { rid, ctrl });
      }
      if (bc.cmd === "extract") {
        const last = [...S.hist].reverse().find(h => h.speaker !== "user" && L.LABEL[h.speaker]);
        if (!last) return fail("보드에 올릴 앞 답이 없어요.");
        return runSteps([{ ai: (S.lead && S.lead.lead) || S.defaultLead, fast: true, kind: "extract", task: L.TASK4.extract }], { rid, ctrl });
      }
      if (bc.cmd === "deep") {
        const c = live(bc.nums[0]);
        if (!c) return fail(bc.nums[0] + "번 카드가 없어요.");
        const steps = L.deepPlan(c, S.round, nextChair()); S.round++; save();
        steps.forEach(x => { x.card = c.n; x.cardId = c.id; });
        ui.sys("🔍 " + c.n + "번 깊게 파기: 세 AI가 나눠 보고 " + L.LABEL[steps[steps.length - 1].ai] + "가 판정해요" + estimate(steps.length)
          + (S.vmode !== "off" ? " — 소리로는 판정만 읽어요." : ""));
        if (ui.board) ui.board(S.board, true);
        return runSteps(steps, { rid, ctrl, label: c.n + "번 깊게 파기" });
      }
      if (bc.cmd === "design") {
        const nums = S.designNums || bc.nums;
        S.designNums = null;
        const cards = nums.length ? nums.map(live).filter(Boolean) : S.board.cards.filter(c => c.star && !c.dropped);
        if (!cards.length) return fail("설계서로 만들 카드가 없어요. 📋 보드에서 ⭐ 별표를 먼저 붙이거나 '3번으로 설계서'처럼 말해 주세요.");
        if (cards.length > 4) return fail("설계서는 카드 4개까지 한 번에 만들 수 있어요(지금 " + cards.length + "개). 몇 개만 골라 주세요.");
        const ai = L.ORDER[((S.designIdx % 3) + 3) % 3]; S.designIdx++; store.set("design_idx", S.designIdx);
        ui.sys("📋 " + cards.map(c => c.n + "번").join("·") + "으로 정기 회의 설계서를 만들어요(" + L.LABEL[ai] + ", AI 한 번" + (S.avgAsk ? ", 예상 약 " + Math.round(S.avgAsk * 2).toLocaleString() + "원" : "") + ")");
        return runSteps([{ ai, kind: "design", quiet: true, cards: cards.map(c => c.n), cardIds: cards.map(c => c.id), task: L.designTask(cards) }], { rid, ctrl, label: "설계서 만들기" });
      }
      return fail("알 수 없는 보드 명령이에요.");
    }
    /** 설계서 답 → JSON을 정기 회의 '설계서로 회의 시작' 확인 화면에 넘김(붙여 넣기 없이) */
    function designReady(step, text) {
      let d = null;
      try { d = JSON.parse(L.jsonBlock(text)); } catch (e) { d = null; }
      if (!d || typeof d !== "object" || Array.isArray(d)) {
        ui.sys("⚠️ 설계서 모양(JSON)이 깨져서 확인 화면으로 넘기지 못했어요. '설계서 만들어 줘'로 다시 시도해 주세요.", true);
        return "(설계서 만들기 실패 — 모양이 깨짐)\n\n" + String(text).slice(0, 1500);
      }
      const ids = step.cardIds || [];
      const draft = { text: JSON.stringify(d, null, 2), chat_id: S.chatId, cards: ids.length ? ids : step.cards, at: Date.now() }; // 카드 id(회의 연결용)
      store.set("design_draft", draft);
      step.cards.forEach((n, i) => { const c = cardOf(ids[i], n); if (c) { c.design = String(d.title || "설계서").slice(0, 80); c.t = Date.now(); } });
      boardChanged();
      if (ui.designReady) ui.designReady(draft);
      return "📋 설계서 초안: " + String(d.title || "(제목 없음)") + " — 카드 " + step.cards.map((n, i) => "#" + ((cardOf(ids[i], n) || {}).n || n)).join("·") + ". 정기 회의의 '설계서로 회의 시작' 확인 화면에서 확인한 뒤 시작하세요.";
    }

    /** 앞 대화 요약이 필요하면 만듦(실패하면 요약 없이 최근 발언을 넉넉히) — M2.3 2단계 */
    async function ensureSummary(rid, ctrl) {
      const c = L.contextFor(S.hist, S.summary, S.sumFail);
      if (!c.need) return;
      const h = ui.sys("앞 대화 정리 중… (비용을 아끼려고 앞부분을 요약해요)");
      try {
        for (let tries = 0; tries < 3; tries++) { // 한 번에 5만 자까지(서버가 6만 자에서 앞을 자르므로) — 남으면 이어서 요약(Codex M2.3 1회 #1)
          const cc = tries ? L.contextFor(S.hist, S.summary, S.sumFail) : c;
          if (!cc.need) return;
          let end = cc.from, chars = 0;
          while (end < cc.to && (end === cc.from || chars + String(S.hist[end].text || "").length <= 50000)) { chars += String(S.hist[end].text || "").length; end++; }
          const r = await call({ action: "summarize", prev: (S.summary && S.summary.text) || "", history: S.hist.slice(cc.from, end).map(x => ({ speaker: x.speaker, text: String(x.text || "").length > 50000 ? "(앞부분 생략) " + String(x.text).slice(-50000) : x.text, time: x.time })) }, // 서버가 자르기 전에 같은 기준으로(Codex M2.3 3회 #2)
            { signal: ctrl ? ctrl.signal : undefined });
          if (rid !== S.rid) return;
          if (S.run && r && r.cost && r.cost.krw > 0) S.run.krw += r.cost.krw; // 요약 비용도 그 여러 바퀴의 실제 금액에
          if (r && r.summary) { S.summary = { text: r.summary, upto: end }; S.sumFail = false; store.set("summary", S.summary); }
          else { S.sumFail = true; warnOnce("sumfail", "앞 대화 요약을 못 만들어서 최근 발언을 더 넉넉히 보내요(비용이 조금 더 들어요)."); return; }
        }
        if (L.contextFor(S.hist, S.summary, S.sumFail).need) warnOnce("sumleft", "앞 대화가 아주 길어서 이번에는 일부만 요약했어요. 남은 부분은 다음 차례에 이어서 요약해요."); // 3조각으로 다 못 끝냄
      } catch (e) {
        if (rid === S.rid && !(e && e.name === "AbortError")) { S.sumFail = true; warnOnce("sumfail", "앞 대화 요약을 못 만들어서 최근 발언을 더 넉넉히 보내요(비용이 조금 더 들어요)."); }
      } finally { ui.removeSys(h); }
    }

    /** 보드 카드 번호·상태를 차례 할 일 끝에 짧게(요약과 따로, 앞부분 캐시 유지) — 이미 보드를 넣은 할 일은 그대로 */
    function withBoard(task) {
      const live = S.board.cards.filter(c => !c.dropped);
      if (!live.length || /\[지금 보드\]|\[파 볼 카드\]|\[합칠 카드\]|\[카드\]/.test(task || "")) return task || "";
      return ((task || "") + "\n\n[지금 보드(참고 — 진행자가 번호로 말하면 이 카드)]\n" + L.boardText(S.board, 1200)).trim();
    }
    /** 단계들을 차례로 묻기. step: {ai, fast, brief, task, kind}. 끊기면(rid 바뀜) 멈추고 늦은 답은 버림 */
    async function runSteps(steps, o) {
      const rid = o.rid, ctrl = o.ctrl, cid = S.chatId;
      S.thinking = true;
      const answers = [];
      let k = 0;
      const run = { steps, k: 0, o: Object.assign({}, o, { rid: undefined, ctrl: undefined }), cid, rid, krw: Number(o.krw0) || 0 }; // 이어서 하면 멈추기 전 금액부터(Codex M2.3 3회 #4)
      S.run = run;
      if (o.attach && o.label) setResume({ steps, o: run.o }); // 남은 차례가 하나여도(이어서 한 뒤 또 새로고침 — Codex M2.5 1회 #6) // 첨부 차례 도중 새로고침해도 '이어서'(F24) — 다 끝나면 지움
      try {
        if (L.contextFor(S.hist, S.summary, S.sumFail).need) await ensureSummary(rid, ctrl); // 필요할 때만 기다림
        for (k = 0; k < steps.length; k++) {
          const step = steps[k], ai = step.ai;
          run.k = k;
          if (rid !== S.rid) return answers;
          if (k > 0 && L.contextFor(S.hist, S.summary, S.sumFail).need) { await ensureSummary(rid, ctrl); if (rid !== S.rid) return answers; } // 여러 바퀴 도중 답이 길어 앞 발언이 밀려나면 요약(Codex M2.3 4회 #2)
          S.waitingAi = ai;
          const h = ui.sys(L.LABEL[ai] + (step.kind === "rebut" ? " 반론 준비 중…" : " 생각 중…"));
          if (!S.playing) ui.status("think", L.LABEL[ai] + " 생각 중…", "", ai);
          let r;
          // 답 방식은 AI 한 명 단위: 이 AI에게 요청하기 직전의 'AI 답' 설정으로 말투·읽기를 정함(🔊 켜기는 다음 AI부터) (M2.1)
          const voice = S.vmode !== "off" && !o.quiet && !step.quiet, vgen = S.vgen; // quiet: 여러 바퀴 중간(소리 없이 글로)
          try {
            const c = L.contextFor(S.hist, S.summary, S.sumFail);
            const body = Object.assign({ action: "ask", ai, history: c.history, voice },
              c.summary ? { summary: c.summary } : {}, S.memo ? { memo: S.memo } : {},
              o.short ? { short: true } : {}, o.search ? { search: true } : {},
              step.fast ? { fast: true } : {}, step.brief ? { brief: true } : {}, (t => t ? { task: t } : {})(withBoard(step.taskFn ? step.taskFn() : step.task)),
              o.attach && !(o.given || []).includes(ai) ? { attach: o.attach } : {}); // 원본은 이 AI가 처음 읽을 때만(F7·F21)
            r = await call(body, { signal: ctrl ? ctrl.signal : undefined });
          } catch (e) {
            ui.removeSys(h);
            if (rid !== S.rid || (e && e.name === "AbortError")) return answers;
            r = { error: L.LABEL[ai] + " 연결 오류: " + ((e && e.message) || e), kind: "network", say: L.SAY[ai] + "는 연결 문제로 답을 못 했어요." };
          }
          ui.removeSys(h);
          if (rid !== S.rid) return answers; // 끊긴 뒤 늦게 온 답은 버림
          if (r && r.notice && !(run.notes = run.notes || {})[r.notice]) { run.notes[r.notice] = 1; ui.sys("ℹ️ " + r.notice); } // 같은 안내는 한 차례에 한 번(처음 쓰는 사람 점검) // PC 구독 도구가 안 돼 API로 넘김(M2.4) — 받아들인 답의 안내만(Codex M2.4 테스트 U21)
          if (r && r.via && ui.via) ui.via(ai, r.via, !!r.notice && !r.att_api); // 첨부라 API로 간 것은 '구독 도구 안 됨'이 아님(M2.5) // 받아들인 답만 금액 줄에(Codex M2.4 2회 B4: 중지한 옛 답이 금액 줄을 바꿈)
          if (!r || r.error) {
            ui.sys("⚠️ " + ((r && r.error) || L.LABEL[ai] + " 오류") + (r && r.detail ? "\n(" + r.detail.slice(0, 200) + ")" : ""), true);
            if (voice && vgen === S.vgen) speak(ai, (r && r.say) || L.SAY[ai] + "는 답을 못 했어요.", rid); // 글로 요청한 답의 실패는 읽지 않음(Codex M2.1 1회 #4)
            if (r && r.kind === "budget") { // 상한이면 나머지 단계도 멈춤 — 여러 바퀴면 남은 차례를 남겨 상한을 올린 뒤 '이어서 해'(Codex M2.3 2회 #4)
              if (o.label) { setResume({ steps: steps.slice(k), o: Object.assign({}, run.o, { krw0: run.krw }) }); ui.sys("⏸ " + o.label + " — 상한 때문에 멈췄어요. ⚙️에서 상한을 올린 뒤 '이어서 해'라고 하면 남은 " + (steps.length - k) + "차례를 이어 가요."); }
              return answers;
            }
            continue;
          }
          if (o.attach && o.given && !o.given.includes(ai)) { o.given.push(ai); if (run.o.given !== o.given) run.o.given = o.given; if (o.label && S.resume && run.rid === S.rid) setResume({ steps: steps.slice(k + 1), o: Object.assign({}, run.o, { krw0: run.krw + ((r.cost && r.cost.krw) || 0) }) }); }
          if (r.cost && r.cost.krw > 0) run.krw += r.cost.krw; // 말풍선이 없는 답('더할 것 없음')도 실제 금액에 넣음(Codex M2.3 2회 #5)
          if (L.nothingToAdd && L.nothingToAdd(r.text)) { // 규칙 7: 소리 없이 작게만(M2.1). 기록에는 남김(다음 AI가 알게)
            S.hist.push({ speaker: ai, text: r.text, time: deps.now() }); save();
            ui.sys("(" + L.LABEL[ai] + ": 더할 것 없음)");
            continue;
          }
          const shaped = step.kind ? shapeAnswer(step, r.text) : r.text;
          const entry = { speaker: ai, text: typeof shaped === "string" ? shaped : shaped.text, time: deps.now() };
          if (shaped && shaped.view) entry.view = shaped.view; // 화면에 보일 글(카드 번호를 붙여 읽기 좋게)
          if (step.kind) entry.kind = step.kind;
          if (Array.isArray(r.sources) && r.sources.length) entry.sources = r.sources.slice(0, 5).map(x => ({ url: String(x.url || ""), title: String(x.title || "") }));
          if (o.search && r.search_note) entry.note = String(r.search_note);
          const bubble = add(entry);
          answers.push(entry);
          if (r.cost && r.cost.krw > 0) { S.avgAsk = S.avgAsk ? S.avgAsk * 0.8 + r.cost.krw * 0.2 : r.cost.krw; store.set("avg_ask", S.avgAsk); } // 예상 비용용
          if (o.after) o.after(step, entry, steps);
          if (voice && S.vmode !== "off" && vgen === S.vgen) speak(ai, step.kind === "idea3" ? r.text.replace(/^.*SCORE\s*\|.*$/gim, "") : r.text, rid, bubble); // 점수 줄은 읽지 않음 // 💬로 바꾼 뒤 도착한 답은(다시 🔊로 켰어도) 읽지 않음 — 🔊는 다음 AI부터
        }
        ui.order(orderText());
        if (o.attach && o.label && rid === S.rid && S.resume) setResume(null); // 첨부 차례를 다 마침
        if (o.label && run.krw > 0) ui.sys("💰 " + o.label + " 실제 약 " + Math.round(run.krw).toLocaleString() + "원(가격표로 셈한 추정)"); // 여러 바퀴는 끝난 뒤 실제(Codex M2.3 1회 #9)
        return answers;
      } finally {
        // S.ctrl은 남겨 둠: 마지막 AI의 음성 요청도 끊기·새 회의 때 함께 취소되게
        if (S.run === run) S.run = null; // 끊겼으면 interruptRound가 이미 남은 차례를 '이어서 해'로 남김
        if (rid === S.rid) { S.thinking = false; S.waitingAi = null; afterIdle(); }
      }
    }

    async function saveMinutes() {
      if (!S.hist.length) { ui.sys("저장할 대화가 없어요."); afterIdle(); return; }
      interruptRound();
      const rid = ++S.rid;
      S.ctrl = typeof AbortController !== "undefined" ? new AbortController() : null; // 안내 음성도 끊을 수 있게
      S.thinking = true;
      const h = ui.sys("회의록 정리하는 중… (30초 정도)");
      ui.status("think", "회의록 저장 중…", "");
      try {
        const live = S.board.cards.filter(c => !c.dropped); // 회의록에 보드 목록도(⭐ 표시 포함)
        const boardLines = live.length ? [{ speaker: "user", time: deps.now(), text: "[아이디어 보드 — 회의록 저장 때 자동으로 붙임]\n" + live.map(c => "#" + c.n + " " + (c.star ? "⭐ " : "") + c.name
          + (c.who ? " — " + c.who : "") + (c.total ? " (점수 " + c.total + ")" : "") + (c.verdict ? " [파 봄: " + c.verdict + "]" : "") + (c.design ? " [설계서]" : "") + (c.result ? " [회의함: " + c.result + "]" : "")).join("\n") }] : [];
        const r = await call({ action: "save", history: S.hist.map(h => h.view ? Object.assign({}, h, { text: h.view }) : h).concat(boardLines) }, {}); // 회의록은 읽기 좋은 글로
        ui.removeSys(h);
        if (rid !== S.rid) return;
        if (!r || r.error) { ui.sys("회의록 저장 실패: " + ((r && r.error) || "알 수 없음"), true); speak("claude", "회의록 저장에 실패했어요.", rid); }
        else { ui.saved(r); speak("claude", r.summaryOk === false ? "요약이 실패했거나 일부가 빠졌지만, 전체 대화는 저장했어요." : "회의록을 저장했어요.", rid); }
      } catch (e) {
        ui.removeSys(h);
        if (rid === S.rid) ui.sys("회의록 저장 실패: " + ((e && e.message) || e), true);
      } finally {
        if (rid === S.rid) { S.thinking = false; afterIdle(); }
      }
    }

    async function diagnose() {
      interruptRound();
      const rid = ++S.rid;
      S.thinking = true;
      const h = ui.sys("세 AI 연결 점검 중… (30초~1분)");
      ui.status("think", "연결 점검 중…", "");
      try {
        const r = await call({ action: "diagnose" }, {});
        ui.removeSys(h);
        if (rid !== S.rid) return;
        if (!r || r.error) ui.sys("진단 실패: " + ((r && r.error) || "알 수 없음"), true);
        else ui.sys(r.text, false, "left");
      } catch (e) {
        ui.removeSys(h);
        if (rid === S.rid) ui.sys("진단 실패: " + ((e && e.message) || e), true);
      } finally {
        if (rid === S.rid) { S.thinking = false; afterIdle(); }
      }
    }

    /* ---------- 새 회의·설정 ---------- */
    function reset() {
      if (!deps.confirm("지금 회의를 지우고 새로 시작할까요?\n저장하지 않은 내용은 사라져요.")) { ui.sys("새 회의를 취소했어요. 지금 회의가 그대로 있어요."); return false; }
      return freshChat(newChatId());
    }
    /** 다른 기기에서 만든 보드 목록(T23 — Codex M2.3 1회 #8) */
    async function listBoards() {
      const r = await deps.api({ action: "rg", op: "chat.board.list", args: {} }, {});
      if (!r || r.error) throw new Error((r && r.error) || "목록을 못 읽었어요");
      return (r.boards || []).filter(b => b.id !== S.chatId);
    }
    /** 다른 기기에서 만든 회의의 보드를 이 기기에서 열기 — 대화 기록은 기기마다 따로라 보드만(같은 회의 번호라 금액도 이어짐) */
    function openBoard(id) {
      if (!/^chat-[A-Za-z0-9-]{4,60}$/.test(String(id || "")) || id === S.chatId) return Promise.resolve(false);
      if ((S.hist.length || S.board.cards.length) && !deps.confirm("이 기기의 지금 회의를 닫고 다른 기기의 보드를 열까요?\n이 기기 대화는 '회의록 저장'을 하지 않았으면 사라져요(보드는 서버에 남아 있어요).")) return Promise.resolve(false);
      return (async () => { // 그 보드를 먼저 읽고(지금 보드 저장도 끝낸 뒤) 성공했을 때만 바꿈 — 실패하면 지금 회의 그대로(Codex M2.3 2회 #2)
        const from = S.chatId, n0 = S.hist.length;
        await boardQ;
        let r;
        try { r = await deps.api({ action: "rg", op: "chat.board.get", args: { chat_id: id } }, {}); } catch (e) { r = { error: (e && e.message) || String(e) }; }
        if (S.chatId !== from || S.hist.length !== n0) { ui.sys("📥 보드를 읽는 동안 회의가 바뀌어서 열지 않았어요. 다시 눌러 주세요."); return false; } // 그 사이 새 회의·새 말(Codex M2.3 3회 #1)
        for (let q = null; q !== boardQ;) { q = boardQ; await q; } // 기다리는 동안 새로 생긴 보드 저장까지 모두 끝낸 뒤(Codex M2.3 5회 #1)
        if (S.chatId !== from || S.hist.length !== n0) { ui.sys("📥 보드를 읽는 동안 회의가 바뀌어서 열지 않았어요. 다시 눌러 주세요."); return false; } // 저장을 기다린 사이도(Codex M2.3 4회 #1)
        if (S.boardFail) { ui.sys("⚠️ 지금 보드가 아직 서버에 저장되지 않아서 다른 보드로 바꾸지 않았어요(바꾸면 이 기기 카드가 사라질 수 있어요). 잠시 뒤 다시 해 주세요.", true); return false; } // Codex M2.3 4회 #3
        if (!r || r.error || !r.board) { ui.sys("⚠️ 그 보드를 열지 못했어요(지금 회의는 그대로예요)" + (r && r.error ? ": " + String(r.error).slice(0, 120) : "."), true); return false; }
        freshChat(id);
        adoptServer(r.board);
        ui.sys("📥 다른 기기의 보드를 열었어요. 대화 기록은 기기마다 따로라 보드만 옮겨 와요.");
        if (ui.board) ui.board(S.board, true);
        return true;
      })();
    }
    function freshChat(id) {
      stopMeeting(null);
      S.hist = []; S.round = 0; save();
      S.chatId = id; store.set("chat_id", S.chatId); S.cost = null; store.set("chat_cost", null); if (ui.cost) ui.cost(null); // 새 회의 = 새 금액
      S.lead = null; store.set("lead", null); S.summary = null; store.set("summary", null); S.sumFail = false; // 새 회의 = 기본 담당·요약 없음
      S.board = Object.assign(L.emptyBoard(), { chat_id: S.chatId }); store.set("board", S.board); setResume(null); S.boardFail = false; if (ui.board) ui.board(S.board); // 새 회의 = 빈 보드
      ui.clear(); ui.intro(); ui.order(orderText()); idleStatus();
      return true;
    }
    function setVoiceMode(m) {
      if (!["ai", "basic", "off"].includes(m)) return;
      if (m === "off" && S.vmode !== "off") { S.vgen = (S.vgen || 0) + 1; store.set("lastvmode", S.vmode); } // 설정 창으로 꺼도 끄기 전 소리 방식을 기억(Codex M2.1 3회 #3)
      S.vmode = m; store.set("vmode", m);
      if (m !== "off") store.set("lastvmode", m); // 💬→🔊 때 되돌릴 소리 방식
      if (m === "off") { stopSpeak(); afterIdle(); } // 💬: 지금 소리와 대기 중 소리를 바로 끔
      if (ui.replyMode) ui.replyMode(m);
    }
    /** 'AI 답' 버튼: 🔊 음성 ↔ 💬 글 (M2.1) */
    function setChatPrefs(o) { // ⚙️ 빠른 대화 설정(M2.3)
      if (o.defaultLead && L.ORDER.indexOf(o.defaultLead) >= 0) { S.defaultLead = o.defaultLead; store.set("default_lead", o.defaultLead); if (!S.lead || !S.lead.turn) { S.lead = Object.assign({}, S.lead || {}, { lead: o.defaultLead }); store.set("lead", S.lead); } }
      if (o.rebutEvery !== undefined) { const n = Math.min(20, Math.max(5, Number(o.rebutEvery) || 10)); S.rebutEvery = n; store.set("rebut_every", n); S.lead = Object.assign({ lead: S.defaultLead, turn: 0 }, S.lead || {}, { rebutEvery: n }); store.set("lead", S.lead); }
      if (o.saver !== undefined) { S.saver = !!o.saver; store.set("saver", S.saver); }
      if (o.fast !== undefined) { S.fast = !!o.fast; store.set("fast_mode", S.fast); }
      if (o.contraOn !== undefined) { S.contraOn = !!o.contraOn; store.set("contra_on", S.contraOn); }
      if (o.memo !== undefined) { S.memo = String(o.memo || "").slice(0, 1000); store.set("memo", S.memo); }
      ui.order(orderText());
    }
    function toggleReply() {
      if (S.vmode !== "off") store.set("lastvmode", S.vmode); // 예전부터 쓰던 소리 방식(예: 기본 목소리)도 기억
      setVoiceMode(S.vmode === "off" ? store.get("lastvmode", "ai") : "off");
      return S.vmode;
    }
    function setVoice(ai, v) { S.voices[ai] = v; store.set("voices", S.voices); }
    function preview(ai) {
      if (S.vmode === "off") { ui.sys("읽어주기가 꺼져 있어요."); return; }
      if (deps.unlock) deps.unlock();
      cancelListen();
      if (!S.ctrl && typeof AbortController !== "undefined") S.ctrl = new AbortController();
      speak(ai, "안녕하세요, 저는 " + L.SAY[ai] + "예요. 이 목소리로 말할게요.", S.rid);
    }
    function onHidden() {
      if (S.hands || busy()) stopMeeting("화면을 벗어나서 멈췄어요. 🎤를 누르면 이어서 해요.");
    }

    function init() {
      if (S.hist.length && S.hist[S.hist.length - 1].speaker === "user") setTimeout(() => ui.sys("지난번 마지막 말에 대한 답을 다 받지 못했어요(새로고침·화면 꺼짐 등). 필요하면 다시 보내 주세요."), 0); // (처음 쓰는 사람 점검)
      if (S.hist.length) S.hist.forEach(h => { // 다시 열 때도 '더할 것 없음'은 작은 표시로(Codex M2.1 1회 #6)
        if (h.speaker !== "user" && L.LABEL[h.speaker] && L.nothingToAdd && L.nothingToAdd(h.text)) ui.sys("(" + L.LABEL[h.speaker] + ": 더할 것 없음)");
        else ui.bubble(h);
      }); else ui.intro();
      if (ui.replyMode) ui.replyMode(S.vmode);
      if (ui.cost) ui.cost(S.cost);
      if (ui.board) ui.board(S.board);
      ui.order(orderText());
      idleStatus();
      return loadBoard();
    }
    /** 정기 회의로 넘긴 카드의 회의 결과를 카드에(회의함: 결론 한 줄). links: [{chat_id, cards, meeting_id}] */
    async function linkMeetings(links) {
      let changed = false;
      (links || []).filter(x => x && x.chat_id === S.chatId && x.meeting_id).forEach(x => (x.cards || []).forEach(n => {
        const c = typeof n === "string" ? cardOf(n) : cardOf(null, n); // 새 기록은 카드 id, 옛 기록은 번호
        if (c && c.meeting !== x.meeting_id) { c.meeting = x.meeting_id; c.result = ""; c.t = Date.now(); changed = true; }
      }));
      const ids = [...new Set(S.board.cards.filter(c => c.meeting && !c.result).map(c => c.meeting))];
      for (const id of ids) {
        try {
          const r = await deps.api({ action: "rg", op: "meeting.get", args: { id } }, {});
          const m = r && r.meeting;
          if (!m || m.status !== "done") continue;
          const mn = m.minutes || {}, d = (mn.decisions || [])[0];
          const line = String((d && d.what) || String(mn.summary || "").split("\n").find(x => x.trim()) || "끝남").replace(/^[-*\s]+/, "").slice(0, 80);
          S.board.cards.forEach(c => { if (c.meeting === id) { c.result = line; c.t = Date.now(); changed = true; } });
        } catch (e) { /* 다음에 다시 */ }
      }
      if (changed) boardChanged();
    }

    return {
      init, micPress, handleInput, canTake: () => !busy() || S.pending.length < 3, reset, setVoiceMode, toggleReply, setVoice, preview, onHidden, stopMeeting, setUserLabel, setChatPrefs, runSteps,
      boardButton, loadBoard, linkMeetings, pushBoard, listBoards, openBoard,
      label: k => LABEL[k],
      get state() { return S; },
    };
  }

  return { createMeeting };
});
