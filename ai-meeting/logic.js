/* AI 회의방 — 순수 로직 (브라우저·Node 테스트 공용) */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.AIM_LOGIC = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const ORDER = ["claude", "gpt", "gemini"];
  const LABEL = { claude: "Claude", gpt: "GPT", gemini: "Gemini" };
  const SAY = { claude: "클로드", gpt: "지피티", gemini: "제미나이" };
  // 음성 인식 오탈자 포함. 긴 것부터 맞춰 본다.
  const ALIAS = {
    claude: ["claude", "클로드", "클로우드", "크로드", "클로디", "끌로드", "클라우드"],
    gpt: ["챗지피티", "챗gpt", "chatgpt", "gpt", "지피티", "쥐피티", "지피디", "쥐피디", "g p t", "지.피.티"],
    gemini: ["gemini", "제미나이", "재미나이", "잼미나이", "제미니", "재미니", "제미나", "재미나", "게미니"],
  };
  // "클라우드"는 일반 단어이기도 해서, 뒤에 쉼표·호격(야/아)·물음이 붙을 때만 이름으로 본다.
  const STRICT = { "클라우드": true };
  const SUFFIX = /^(이야|야|아|님|씨|은|는|도|이|가|한테|에게)?/;
  const JOIN = /^[\s,]*(이랑|랑|하고|와|과|그리고|and|&|,)[\s,]*/i;
  const SEP = /^([\s,.!?~·]|$)/;

  function matchName(s) {
    let best = null;
    for (const k of ORDER) {
      for (const a of ALIAS[k]) {
        if (s.startsWith(a) && (!best || a.length > best.alias.length)) best = { ai: k, alias: a };
      }
    }
    if (!best) return null;
    const rest = s.slice(best.alias.length);
    if (STRICT[best.alias] && !/^(야|아|님)?\s*[,?!]|^(야|아)(\s|$)/.test(rest)) return null;
    const after = rest.slice(rest.match(SUFFIX)[0].length);
    // 이름 바로 뒤에는 띄어쓰기·문장부호·끝·연결어가 와야 함 ("제미나이를 활용한…"처럼 다른 말이면 지목 아님)
    if (!SEP.test(after) && !JOIN.test(after)) return null;
    return { ai: best.ai, rest: after };
  }

  /** 말 첫머리에 부른 이름 또는 @이름 → 답할 AI 목록 (없으면 빈 배열 = 모두) */
  function targets(text) {
    const low = String(text || "").toLowerCase();
    const out = [];
    const ats = low.match(/@[^\s,.!?]+/g) || [];
    for (const m of ats) {
      const w = m.slice(1);
      for (const k of ORDER) if (ALIAS[k].some(a => w.startsWith(a) && !(/[a-z0-9]$/.test(a) && /[a-z0-9]/.test(w[a.length] || ""))) && !out.includes(k)) out.push(k); // '@geminify'는 아님(Codex M2.1 3회 #2)
    }
    if (out.length) return out;
    let s = low.replace(/^[\s"'“‘(\[]+/, "");
    s = s.replace(/^(자|그럼|그러면|음+|어+|저기|야)[\s,]+/, "");
    for (let i = 0; i < 3; i++) {
      const m = matchName(s);
      if (!m || /^\s*(이\s*)?만\s*(큼|빼|말고|제외)/.test(m.rest)) break; // "GPT 만큼 답해"·"GPT 만 빼고"는 지목 아님(Codex M2.1 2회 #2·3회 #2)
      if (!out.includes(m.ai)) out.push(m.ai);
      const j = m.rest.match(JOIN);
      if (!j) break;
      s = m.rest.slice(j[0].length);
    }
    if (out.length) return out;
    return onlyTarget(low); // M2.1: 문장 안의 "○○만"
  }

  /** "이번엔 GPT만 말해 봐"처럼 이름 하나 + "만"(뒤에 빼고·말고·제외가 없을 때)이면 그 AI 하나. 이름이 둘 이상이면 지목 안 함(모두). */
  function onlyTarget(low) {
    const found = new Set();
    let only = null;
    for (const k of ORDER) {
      for (const a of ALIAS[k]) {
        if (STRICT[a]) continue; // '클라우드' 같은 일반 단어는 이 규칙에 쓰지 않음
        let i = low.indexOf(a);
        while (i >= 0) {
          const after = low[i + a.length] || "";
          if ((i > 0 && /[a-z0-9]/.test(low[i - 1])) || (/[a-z0-9]$/.test(a) && /[a-z0-9]/.test(after))) { i = low.indexOf(a, i + a.length); continue; } // 'mygpt'·'geminify'처럼 다른 낱말 속은 이름 아님(Codex M2.1 테스트·2회 #2)
          found.add(k);
          const rest = low.slice(i + a.length);
          if (/^(이)?\s*만(?!큼|약|일|원|족|나|날)/.test(rest) && !/^(이)?\s*만\s*(빼|말고|제외)/.test(rest)) only = only === null || only === k ? k : "여럿";
          i = low.indexOf(a, i + a.length);
        }
      }
    }
    return only && only !== "여럿" && found.size === 1 ? [only] : [];
  }

  /** 진행자가 짧은 답을 시킴("네라고만", "한 단어로", "한 줄로", "한마디로", "예/아니오로만") — 서버가 최대 길이를 작게 잡음(M2.1) */
  function shortAsk(text) {
    const t = String(text || "").replace(/[\s\/·,]+/g, ""); // "예/아니오로만"도
    return /(라고만|이라고만|로만대답|로만답|한단어로|한마디로|한마디만|한줄로|한줄만|짧게한마디|예아니오로|예나아니오로|네아니오로)/.test(t);
  }

  /** AI 답이 "더할 것 없습니다"뿐인지(규칙 7) — 소리로 읽지 않고 작게만 보여 줌(M2.1) */
  function nothingToAdd(text) {
    return /^더할\s*것\s*없습니다\s*\.?$/.test(String(text || "").trim()); // 계획대로 "더할 것 없습니다"만(공백·마침표 무시) (Codex M2.1 3회 #4)
  }

  /** 라운드 번호 → 이번 순서 (0: Claude→GPT→Gemini, 1: GPT→Gemini→Claude, …) */
  function rotated(round) {
    const r = ((Number(round) || 0) % 3 + 3) % 3;
    return ORDER.slice(r).concat(ORDER.slice(0, r));
  }

  /** 음성/글 명령: "save" | "stop" | "diagnose" | null — 짧은 말일 때만 명령으로 본다 */
  function command(text) {
    const t = String(text || "").trim();
    const bare = t.replace(/[\s.,!?~]/g, "");
    if (bare === "진단") return "diagnose";
    if (/^(이제|그럼)?회의록(을|좀)?(저장|남겨)(해|해줘|해주세요|하자|할게|줘|해줄래)?(요)?$/.test(bare)) return "save";
    if (/^(이제|그럼|자)?(회의|미팅)(를|는)?(끝|종료|그만|마치자|마칠게|마무리)(내자|낼게|이야|할게|하자|해|해줘|합시다|내|이에요)?(요)?$/.test(bare) ||
        /^(이제)?그만(할게|하자|해)?(요)?$/.test(bare)) return "stop";
    return null;
  }

  /** 소리로 읽기 좋게: 마크다운 기호·링크 정리 */
  function cleanForSpeech(t) {
    return String(t || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/https?:\/\/\S+/g, "링크")
      .replace(/^\s*[-*•]\s+/gm, "")
      .replace(/^\s*\d+[.)]\s+/gm, "")
      .replace(/[*#>`_|~]/g, "")
      .replace(/\n+/g, ". ")
      .replace(/(\.\s*){2,}/g, ". ")
      .trim();
  }

  /** 브라우저 기본 음성용으로 문장 묶음 나누기 (180자 안팎) */
  function chunks(t) {
    const parts = String(t || "").match(/[^.!?。\n]+[.!?。]?/g) || [String(t || "")];
    const out = [];
    let cur = "";
    for (const p of parts) {
      if ((cur + p).length > 180 && cur) { out.push(cur); cur = p; } else cur += p;
    }
    if (cur.trim()) out.push(cur);
    return out;
  }

  const API_RE = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{20,}\/exec$/;
  /** 링크의 #api=…&t=… 읽기. 올바른 Apps Script 주소와 충분히 긴 코드일 때만 */
  function parseHashConfig(hash) {
    const h = new URLSearchParams(String(hash || "").replace(/^#/, ""));
    const api = (h.get("api") || "").trim(), t = (h.get("t") || "").trim();
    if (!api && !t) return null;
    if (!API_RE.test(api)) return { error: "서버 주소가 올바르지 않아요. 받은 링크를 다시 열어 주세요." };
    if (t.length < 16) return { error: "접속 코드가 너무 짧아요. 받은 링크를 다시 열어 주세요." };
    return { api, t };
  }
  function validApi(api) { return api === "/api/rpc" || API_RE.test(String(api || "")); }

  function hhmm(d) {
    d = d || new Date();
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }

  return { ORDER, LABEL, SAY, ALIAS, targets, rotated, command, cleanForSpeech, chunks, parseHashConfig, validApi, hhmm, shortAsk, nothingToAdd };
});
