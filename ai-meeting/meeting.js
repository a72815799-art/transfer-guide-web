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
      vmode: store.get("vmode", "ai"), voices: Object.assign({}, deps.defaultVoices || {}, store.get("voices", {})),
      hands: false, thinking: false, playing: false, listening: false,
      rid: 0, ctrl: null, q: [], gen: 0, current: null, timer: null, rec: null, silent: 0, warned: {},
    };
    if (!Array.isArray(S.hist)) S.hist = [];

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
    const orderText = () => "다음 순서: " + L.rotated(S.round).map(a => L.LABEL[a]).join(" → ") + " · 이름을 부르면 그 AI만 답해요";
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
        item.audio = deps.api({ action: "tts", ai, text: L.cleanForSpeech(text).slice(0, 3800), voice: S.voices[ai] }, { signal })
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
      if (S.pending && S.pending.length) { handleInput(S.pending.shift(), false); return; } // 기다리던 글(명령 포함)을 이어서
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
      if (S.pending.length) ui.sys("⏳ 보내지 못한 글 " + S.pending.length + "개: " + S.pending.map(t => "«" + (t.length > 20 ? t.slice(0, 20) + "…" : t) + "»").join(" ") + " — 다시 보내 주세요."); // (Codex M2.2 3회 #4)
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
    function handleInput(text, fromVoice) {
      text = String(text || "").trim();
      if (!text) return;
      const cmd = L.command(text);
      if (cmd === "stop") {
        if (S.hands || busy()) stopMeeting("🛑 음성 회의를 멈췄어요.");
        else ui.sys("지금은 음성 회의 중이 아니에요.");
        return;
      }
      if (!fromVoice && busy()) { // 저장·진단도 앞 답이 끝난 뒤(Codex M2.2 1회 #5) // ⌨️ 글은 앞 라운드를 끊지 않고 끝난 뒤 이어서(🎤는 지금처럼 끊음) — 수정모음 1번
        if (S.pending.length >= 3) { ui.sys("앞 답을 기다리는 말이 이미 3개예요. 조금 뒤에 보내 주세요.", true); return; }
        S.pending.push(text);
        ui.sys("⏳ 앞 답이 끝나면 이어서 보낼게요: " + (text.length > 30 ? text.slice(0, 30) + "…" : text));
        return;
      }
      if (cmd === "diagnose") return diagnose();
      if (cmd === "save") return saveMinutes();
      return send(text, fromVoice);
    }

    async function send(text) {
      interruptRound(); // 이전 라운드가 남아 있으면 끊고 새로 시작
      const rid = ++S.rid, ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      S.ctrl = ctrl;
      add({ speaker: "user", text, time: deps.now() });
      let order = L.targets(text);
      if (order.length && order.length < L.ORDER.length) ui.sys("→ " + order.map(a => L.LABEL[a]).join("·") + "에게만 물었어요"); // 누구에게 물었는지(수정모음 1번)
      if (!order.length) { order = L.rotated(S.round); S.round++; save(); }
      const short = !!(L.shortAsk && L.shortAsk(text)); // 진행자가 짧은 답을 시킴 → 서버가 최대 길이를 작게(M2.1)
      const search = !!(L.searchAsk && L.searchAsk(text)); // 진행자가 인터넷 검색을 시킴(M2.2)
      if (search) ui.sys("🔎 인터넷 검색을 켜서 물어요. 조금 더 걸리고, 최근 회의 내용이 검색에 쓰일 수 있어요.");
      S.thinking = true;
      try {
        for (const ai of order) {
          if (rid !== S.rid) return;
          S.waitingAi = ai;
          const h = ui.sys(L.LABEL[ai] + " 생각 중…");
          if (!S.playing) ui.status("think", L.LABEL[ai] + " 생각 중…", "", ai);
          let r;
          // 답 방식은 AI 한 명 단위: 이 AI에게 요청하기 직전의 'AI 답' 설정으로 말투·읽기를 정함(🔊 켜기는 다음 AI부터) (M2.1)
          const voice = S.vmode !== "off", vgen = S.vgen; // vgen: 이 요청 뒤에 💬로 바꾼 적이 있는지
          try {
            const history = recent(S.hist).map(h => ({ speaker: h.speaker, text: h.text, time: h.time })); // 출처 등은 AI에게 보내지 않음
            r = await deps.api(Object.assign({ action: "ask", ai, history, voice }, short ? { short: true } : {}, search ? { search: true } : {}), { signal: ctrl ? ctrl.signal : undefined });
          } catch (e) {
            ui.removeSys(h);
            if (rid !== S.rid || (e && e.name === "AbortError")) return;
            r = { error: L.LABEL[ai] + " 연결 오류: " + ((e && e.message) || e), kind: "network", say: L.SAY[ai] + "는 연결 문제로 답을 못 했어요." };
          }
          ui.removeSys(h);
          if (rid !== S.rid) return; // 끊긴 뒤 늦게 온 답은 버림
          if (!r || r.error) {
            ui.sys("⚠️ " + ((r && r.error) || L.LABEL[ai] + " 오류") + (r && r.detail ? "\n(" + r.detail.slice(0, 200) + ")" : ""), true);
            if (voice && vgen === S.vgen) speak(ai, (r && r.say) || L.SAY[ai] + "는 답을 못 했어요.", rid); // 글로 요청한 답의 실패는 읽지 않음(Codex M2.1 1회 #4)
            continue;
          }
          if (L.nothingToAdd && L.nothingToAdd(r.text)) { // 규칙 7: 소리 없이 작게만(M2.1). 기록에는 남김(다음 AI가 알게)
            S.hist.push({ speaker: ai, text: r.text, time: deps.now() }); save();
            ui.sys("(" + L.LABEL[ai] + ": 더할 것 없음)");
            continue;
          }
          const entry = { speaker: ai, text: r.text, time: deps.now() };
          if (Array.isArray(r.sources) && r.sources.length) entry.sources = r.sources.slice(0, 5).map(s => ({ url: String(s.url || ""), title: String(s.title || "") }));
          if (search && r.search_note) entry.note = String(r.search_note);
          const bubble = add(entry);
          if (voice && S.vmode !== "off" && vgen === S.vgen) speak(ai, r.text, rid, bubble); // 💬로 바꾼 뒤 도착한 답은(다시 🔊로 켰어도) 읽지 않음 — 🔊는 다음 AI부터
        }
        ui.order(orderText());
      } finally {
        // S.ctrl은 남겨 둠: 마지막 AI의 음성 요청도 끊기·새 회의 때 함께 취소되게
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
        const r = await deps.api({ action: "save", history: S.hist }, {});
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
        const r = await deps.api({ action: "diagnose" }, {});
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
      stopMeeting(null);
      S.hist = []; S.round = 0; save();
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
      ui.order(orderText());
      idleStatus();
    }

    return {
      init, micPress, handleInput, reset, setVoiceMode, toggleReply, setVoice, preview, onHidden, stopMeeting, setUserLabel,
      label: k => LABEL[k],
      get state() { return S; },
    };
  }

  return { createMeeting };
});
