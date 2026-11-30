/* AI 회의방 — 소리 재생과 화면 꺼짐 방지 (브라우저 기능은 env로 받아서 Node에서도 테스트할 수 있다)
 *
 * env = { player (Audio 모양), synth (speechSynthesis 모양 또는 null), Utterance (생성자),
 *         wakeLock (navigator.wakeLock 모양 또는 null), visible() -> boolean,
 *         setTimeout, clearTimeout, chunks(text) -> [문장묶음], notice(text) }
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.AIM_MEDIA = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const TUNE = { claude: { pitch: 1, rate: 1.08 }, gpt: { pitch: 0.72, rate: 1.08 }, gemini: { pitch: 1.32, rate: 1.12 } };
  const SILENT_WAV = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=";

  function createMedia(env) {
    const player = env.player, synth = env.synth;
    const setT = env.setTimeout, clearT = env.clearTimeout;

    /* ---------- AI 목소리(mp3) ---------- */
    function playAudio(b64) {
      let stopFn = () => {};
      const promise = new Promise((resolve, reject) => {
        let done = false, guard = null;
        const fin = (ok, err) => {
          if (done) return;
          done = true; clearT(guard);
          player.onended = player.onerror = player.onloadedmetadata = null;
          ok ? resolve() : reject(err);
        };
        // 시간이 지나도 끝나지 않으면 소리를 실제로 멈춘다. 조금이라도 재생됐으면 끝난 것으로, 아니면 실패로(기본 목소리로 대신 읽게)
        const expire = () => {
          const played = (player.currentTime || 0) > 0;
          try { player.pause(); } catch (e) { /* 무시 */ }
          fin(played, played ? undefined : { kind: "decode", message: "재생이 시작되지 않았어요" });
        };
        stopFn = () => { try { player.pause(); } catch (e) { /* 무시 */ } fin(true); };
        player.onended = () => fin(true);
        player.onerror = () => fin(false, { kind: "decode" });
        player.onloadedmetadata = () => {
          const sec = isFinite(player.duration) && player.duration > 0 ? player.duration : 120;
          clearT(guard); guard = setT(expire, (sec + 5) * 1000);
        };
        guard = setT(expire, 180000);
        player.src = "data:audio/mpeg;base64," + b64;
        let p;
        try { p = player.play(); } catch (e) { p = Promise.reject(e); }
        if (p && p.catch) p.catch(e => fin(false, { kind: e && e.name === "NotAllowedError" ? "blocked" : "decode", message: e && e.message }));
      });
      return { promise, stop: () => stopFn() };
    }

    /* ---------- 브라우저 기본 목소리 ---------- */
    let koVoices = [], noKoWarned = false;
    function loadVoices() {
      const all = synth && synth.getVoices ? synth.getVoices() || [] : [];
      const rank = v => (/google/i.test(v.name) ? 3 : 0) + (/online|natural/i.test(v.name) ? 2 : 0);
      koVoices = all.filter(v => /^ko/i.test(v.lang)).sort((a, b) => rank(b) - rank(a));
      return koVoices;
    }
    if (synth) { loadVoices(); synth.onvoiceschanged = loadVoices; }

    function sayBasic(ai, text) {
      let stopFn = () => {};
      const promise = new Promise((resolve, reject) => {
        if (!synth || !env.Utterance) { reject(new Error("이 브라우저는 읽어주기를 지원하지 않아요")); return; }
        if (!koVoices.length) loadVoices();
        if (!koVoices.length && !noKoWarned) {
          noKoWarned = true;
          env.notice("이 기기에 한국어 기본 음성이 없어 소리가 어색하거나 안 나올 수 있어요. ⚙️ 설정에서 'AI별 목소리'로 두면 잘 들려요.");
        }
        const list = env.chunks(text);
        let i = 0, done = false, guard = null;
        const fin = (ok, err) => { if (done) return; done = true; clearT(guard); ok ? resolve() : reject(err); };
        stopFn = () => { if (done) return; done = true; clearT(guard); try { synth.cancel(); } catch (e) { /* 무시 */ } resolve(); };
        const next = () => {
          if (done) return;
          if (i >= list.length) { fin(true); return; }
          const part = list[i++];
          let fired = false; // 조각 하나의 끝 처리는 한 번만 (브라우저 이벤트와 감시 타이머 중 먼저 온 것)
          const advance = () => { if (fired) return; fired = true; clearT(guard); next(); };
          let started = false; // 이 조각이 실제로 소리를 냈는지(onstart 또는 onend가 옴)
          const u = new env.Utterance(part);
          const tune = TUNE[ai] || TUNE.claude;
          u.lang = "ko-KR"; u.pitch = tune.pitch; u.rate = tune.rate;
          if (koVoices.length) u.voice = koVoices[0];
          env.keep && env.keep(u); // 크롬이 중간에 지우지 않게 붙잡아 둠
          u.onstart = () => { started = true; };
          u.onend = () => { started = true; advance(); };
          u.onerror = e => {
            if (fired) return;
            if (e && e.error && e.error !== "interrupted" && e.error !== "canceled") { fired = true; fin(false, new Error(e.error)); }
            else if (!started && !done) { fired = true; fin(false, new Error("기본 목소리가 시작 전에 취소됐어요")); } // 사용자가 끊은 게 아닌데 시작도 못 함(Codex M2.1 2회 #3)
            else advance();
          };
          clearT(guard);
          guard = setT(() => { // onend가 안 오면: 지금 조각을 멈추고 다음으로
            if (fired) return;
            const silent = !started; // 취소가 onend를 부를 수 있어 먼저 봄
            if (silent) fired = true;
            try { synth.cancel(); } catch (e) { /* 무시 */ }
            if (silent) { fin(false, new Error("기본 목소리가 시작되지 않았어요")); return; } // 시작도 끝도 없이 멈춤 = 소리 못 냄(Codex M2.1 1회 #5)
            advance();
          }, 4000 + part.length * 160);
          synth.speak(u);
        };
        next();
      });
      return { promise, stop: () => stopFn() };
    }

    /* ---------- 첫 터치에서 소리 재생 허락 받기 ---------- */
    let unlocked = false;
    function unlock() {
      if (unlocked) return;
      unlocked = true;
      try {
        player.src = SILENT_WAV;
        const p = player.play();
        if (p && p.catch) p.catch(() => { unlocked = false; });
      } catch (e) { unlocked = false; }
      if (synth && env.Utterance) { try { const u = new env.Utterance(" "); u.volume = 0; synth.speak(u); } catch (e) { /* 무시 */ } }
    }

    /* ---------- 화면 꺼짐 방지 ---------- */
    let wake = null, wantWake = false, pending = false, retry = null;
    function clearRetry() { if (retry != null) { clearT(retry); retry = null; } }
    async function acquire() {
      clearRetry(); // 즉시 잡으러 갈 때는 예약된 재요청을 지움
      if (!wantWake || wake || pending || !env.wakeLock || !env.visible()) return;
      pending = true;
      let w = null;
      try { w = await env.wakeLock.request("screen"); } catch (e) { w = null; } finally { pending = false; }
      if (!w) return; // 지원 안 함·배터리 절약 모드 등 — 회의는 계속
      if (!wantWake || wake) { try { w.release(); } catch (e) { /* 무시 */ } return; }
      wake = w;
      w.addEventListener("release", () => {
        if (wake === w) wake = null;
        // 시스템이 풀었을 때만 다시 요청 (회의가 계속 중이고 화면이 보일 때)
        if (wantWake && env.visible() && retry == null) {
          const id = setT(() => { if (retry === id) retry = null; acquire(); }, 1000);
          retry = id;
        }
      });
    }
    function wakeOn() { wantWake = true; return acquire(); }
    function wakeOff() {
      wantWake = false;
      clearRetry();
      const w = wake; wake = null;
      if (w) { try { w.release(); } catch (e) { /* 무시 */ } }
    }
    function onVisible() { if (wantWake) return acquire(); }

    return { playAudio, sayBasic, unlock, wakeOn, wakeOff, onVisible, loadVoices,
      get wakeState() { return { held: !!wake, want: wantWake, retry: retry != null, pending }; } };
  }

  return { createMedia };
});
