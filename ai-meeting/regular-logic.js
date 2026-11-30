/* AI 회의방 정기 회의 — 화면용 순수 로직 (브라우저·Node 테스트 공용) */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.AIM_REG = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const LABEL = { claude: "Claude", gpt: "GPT", gemini: "Gemini" };
  const STATUS = {
    prep: "준비 중", ready: "시작 전", running: "진행 중", need_decision: "선택 필요",
    minutes: "회의록 확인", done: "끝남", stopped: "중단됨",
  };
  const KIND = { propose: "독립 제안", critique: "비판", counter: "추가 반론", chair: "정리" };
  const EXP_STATUSES = ["진행 중", "결과 확인 대기", "끝남", "버림"];

  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function won(n) {
    if (n == null || isNaN(n)) return "-";
    return Math.round(Number(n)).toLocaleString("ko-KR") + "원";
  }

  /** 링크는 http/https만 (AI 답·검색 결과·가져온 파일은 믿지 않는 입력) */
  function safeUrl(u) {
    try {
      const x = new URL(String(u));
      return x.protocol === "http:" || x.protocol === "https:" ? x.href : null;
    } catch (e) { return null; }
  }

  /** 글을 안전하게 HTML로: 이스케이프 후 http(s) 링크만 a 태그로 */
  function linkify(text) {
    const parts = String(text == null ? "" : text).split(/(https?:\/\/[^\s<>"')\]]+)/g);
    return parts.map((p, i) => {
      if (i % 2 === 1) {
        const u = safeUrl(p);
        return u ? '<a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' + esc(p) + "</a>" : esc(p);
      }
      return esc(p);
    }).join("");
  }

  function roundKind(r, total) { return r === 1 ? "propose" : r === total ? "chair" : "critique"; }
  function roundTitle(r, total) { return r + "라운드 · " + KIND[roundKind(r, total)]; }

  /** 다음에 실행할 라운드 번호 (끝났으면 null) */
  function nextRound(m) {
    const done = Object.keys(m.round_state || {}).filter(k => m.round_state[k] === "done").map(Number);
    const n = done.length ? Math.max.apply(null, done) + 1 : 1;
    return n > m.rounds_total ? null : n;
  }

  function turnsByRound(m) {
    const out = {};
    (m.turns || []).forEach(t => { (out[t.round] = out[t.round] || []).push(t); });
    return out;
  }

  function meetingCost(m) {
    return (m.turns || []).reduce((n, t) => n + (Number(t.cost_krw) || 0), 0);
  }

  /** 칸마다 표시 목록: [{flag, numbers, urls}] (한 칸에 '인용'과 '확인 필요'가 함께 있을 수 있음) */
  function flagMap(minutes) {
    const out = {};
    ((minutes && minutes.flags) || []).forEach(f => { (out[f.row + "|" + f.col] = out[f.row + "|" + f.col] || []).push(f); });
    return out;
  }

  /** 칸 아래에 붙일 표시 HTML (주소는 http/https만 링크) */
  function flagHtml(list) {
    return (list || []).map(f => {
      if (f.flag === "인용") return '<div class="flag">🔗 ' + (f.urls || []).map(u => safeUrl(u)
        ? '<a href="' + esc(safeUrl(u)) + '" target="_blank" rel="noopener noreferrer">출처</a>' : "").join(" ") + " (" + esc((f.numbers || []).join(", ")) + ")</div>";
      if (f.flag === "내 자료") return '<div class="flag">내 자료 (' + esc((f.numbers || []).join(", ")) + ")</div>";
      return '<div class="flag">⚠️ 확인 필요 (' + esc((f.numbers || []).join(", ")) + ")</div>";
    }).join("");
  }

  function emptyMinutes() {
    return { summary: "", table: [], decisions: [], holds: [], experiments: [], dropped: [] };
  }

  /** 목록 칸("가, 나, 다")을 배열로 */
  function splitList(s) {
    return String(s || "").split(/[,\n]/).map(x => x.trim()).filter(Boolean);
  }

  /** 첫 화면 '오늘'·'밀림' 문구 */
  function dueText(nextDate, today) {
    if (!nextDate) return "";
    if (nextDate === today) return "오늘";
    const a = Date.parse(nextDate + "T00:00:00Z"), b = Date.parse(today + "T00:00:00Z");
    const d = Math.round((a - b) / 86400000);
    return d < 0 ? (-d) + "일 밀림" : d + "일 뒤";
  }

  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  /** 큰 백업 조각 나누기 — 서버(server/backup.py, gas/Backup.js)와 같은 경계: UTF-16 단위, 서로게이트 쌍은 가르지 않음 */
  const BACKUP_PART_CHARS = 300000; // 서버와 같음(요청 하나 1MB 안)
  function splitText(text, size) {
    size = size || BACKUP_PART_CHARS;
    const out = [];
    let i = 0;
    while (i < text.length) {
      let j = Math.min(text.length, i + size);
      if (j < text.length) { const c = text.charCodeAt(j - 1); if (c >= 0xD800 && c <= 0xDBFF) j--; }
      if (j <= i) j = Math.min(text.length, i + 2);
      out.push(text.slice(i, j));
      i = j;
    }
    return out.length ? out : [""];
  }

  return { LABEL, STATUS, KIND, EXP_STATUSES, esc, won, safeUrl, linkify, roundKind, roundTitle, nextRound,
    turnsByRound, meetingCost, flagMap, flagHtml, emptyMinutes, splitList, dueText, uid, splitText, BACKUP_PART_CHARS };
});
