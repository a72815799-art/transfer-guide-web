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
  const JOIN = /^[\s,]*(이랑|랑|하고|와|과|그리고|and(?![a-z0-9])|&|,)[\s,]*/i; // 'android'의 and는 아님(Codex M2.2 2회 #1)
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
    const suffix = rest.match(SUFFIX)[0];
    const after = rest.slice(suffix.length);
    // "Claude Code", "GPT 5", "Gemini API", "제미나이 2.5"처럼 이름 + 띄어쓰기 + 영문·숫자 낱말은 제품·모델 이름 → 지목 아님(수정모음 1번)
    if (!suffix && !JOIN.test(after) && /^\s+[a-z0-9]/i.test(after)) return null;
    if (!suffix && /^\s+(코드|코덱스|프로|플래시|울트라|나노|에이피아이|에이전트|데스크톱)/.test(after)) return null; // "클로드 코드" 같은 한글 제품 이름(처음 쓰는 사람 점검)
    if (suffix === "이" || suffix === "가") return null; // "Gemini가 한 말…"처럼 이름이 이야기 대상이면 지목 아님 — 애매하면 모두(처음 쓰는 사람 점검)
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
    if (/(모두|다들|다\s*같이|전부|셋\s*다|세\s*명\s*다)\s*(가|이)?\s*(답|말|얘기|이야기|의견)/.test(low)) return []; // "GPT 먼저, 모두 답해" → 모두(M2.2)
    const ex = excluded(low); // "GPT는 빼고 말해 줘" → 나머지만(처음 쓰는 사람 점검)
    if (ex.length) return ORDER.filter(k => ex.indexOf(k) < 0);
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

  /* ---------- M2.2: 답 글 보기 좋게(마크다운 일부)·링크·검색 요청 ---------- */
  /** http·https 절대 주소만 링크로(그 밖은 null) */
  function safeUrl(u) {
    try {
      const raw = String(u || "").trim();
      if (!/^https?:\/\/[^\/\\@\s]+/i.test(raw) || /\\/.test(raw)) return null; // "https:x", "https:///x", 역슬래시, 사용자 정보(@)는 링크 아님(Codex M2.2 2·3회)
      const x = new URL(raw);
      if (x.username || x.password || !x.hostname || !/\./.test(x.hostname)) return null;
      return x.protocol === "http:" || x.protocol === "https:" ? x.href : null;
    } catch (e) { return null; }
  }

  // 주소 안의 짝 맞는 괄호 한 겹까지(위키 주소 등), HTTPS 대문자도 (Codex M2.2 1회 #4)
  const INLINE_RE = /\[([^\]\n]{1,200})\]\(((?:[^()\s]|\([^()\s]*\)){1,2000})\)|(https?:\/\/(?:[^\s<>()\[\]"'`가-힣ㄱ-ㆎ]|\([^\s<>()\[\]"'`가-힣ㄱ-ㆎ]*\))+)|\*\*([^*\n]+?)\*\*|`([^`\n]+)`/gi;
  /** 줄 안: 글·굵게·코드·링크 조각 목록. 화면은 이것으로 요소를 만들고 글자는 textContent로만 넣음(HTML을 만들지 않음) */
  function inline(s, noBold) {
    const out = [];
    let last = 0, m;
    const re = new RegExp(INLINE_RE.source, "gi");
    const text = t => { if (t) out.push({ t: "text", v: t }); };
    while ((m = re.exec(s))) {
      if (m[4] !== undefined && noBold) continue;
      text(s.slice(last, m.index));
      if (m[1] !== undefined) {
        const href = safeUrl(m[2]);
        out.push(href ? { t: "link", v: m[1], href } : { t: "text", v: m[0] });
      } else if (m[3] !== undefined) {
        let u = m[3], tail = "";
        const tm = u.match(/[.,!?:;。、]+$/); // 문장 끝 기호는 주소에서 뺌
        if (tm) { tail = tm[0]; u = u.slice(0, -tail.length); }
        const href = safeUrl(u);
        out.push(href ? { t: "link", v: u, href } : { t: "text", v: u });
        text(tail);
      } else if (m[4] !== undefined) {
        out.push({ t: "b", v: inline(m[4], true) });
      } else {
        out.push({ t: "code", v: m[5] });
      }
      last = m.index + m[0].length;
    }
    text(s.slice(last));
    return out;
  }

  const TABLE_ROW = /^\s*\|.*\|\s*$/, TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  const cells = line => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(c => inline(c.trim()));
  /** 답 글 → 덩어리 목록: {type:"p"|"h"|"li"|"gap", inline, marker} / {type:"table", head, rows} */
  function parseMd(text) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (TABLE_ROW.test(line) && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
        const head = cells(line), rows = [];
        i += 2;
        while (i < lines.length && TABLE_ROW.test(lines[i])) { rows.push(cells(lines[i])); i++; }
        i--;
        out.push({ type: "table", head, rows });
        continue;
      }
      if (!line.trim()) { if (out.length && out[out.length - 1].type !== "gap") out.push({ type: "gap" }); continue; }
      let m = line.match(/^\s{0,3}#{1,4}\s+(.*)$/);
      if (m) { out.push({ type: "h", inline: inline(m[1].replace(/\s*#+\s*$/, "")) }); continue; }
      m = line.match(/^(\s*)([-*•]|\d{1,3}[.)])\s+(.*)$/);
      if (m) { out.push({ type: "li", marker: /\d/.test(m[2]) ? m[2] : "•", depth: m[1].length >= 2 ? 1 : 0, inline: inline(m[3]) }); continue; }
      if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { out.push({ type: "gap" }); continue; } // --- 가로줄
      out.push({ type: "p", inline: inline(line) });
    }
    while (out.length && out[out.length - 1].type === "gap") out.pop();
    return out;
  }

  /** 진행자가 인터넷 검색을 시켰는지("검색해 줘", "찾아봐", "알아봐 줘"). "검색하지 마·말고·없이"는 아님 */
  function searchAsk(text) {
    const t = String(text || "").replace(/\s+/g, "");
    if (/검색(을|은|도|는)?(하지|하진|안|말고|없이|빼고|금지|마)|찾아보지말|찾지말|찾지마|검색할필요없|(검색|찾|알아보|알아봐)(으|하)?면안/.test(t)) return false;
    if (/(검색|찾|알아보|알아봐)[가-힣]{0,4}(않|말|마라|마요|금지|필요없|필요는없)|안(찾|검색|알아)/.test(t)) return false; // "찾지 않아도 돼"·"안 찾아도"(Codex M2.2 2회 #2) // "찾으면 안 돼"도(Codex M2.2 1회 #3) // "검색을 하지 말고 … 찾아 줘"도 아님(Codex M2.2 테스트)
    return /(검색(해|해줘|해봐|해주|하고|해서|해보|좀)|인터넷(에서|으로)?찾|웹(에서)?찾|찾아(봐|줘|보고|주|볼래)|알아(봐|봐줘|봐주))/.test(t);
  }

  /** "GPT는 빼고", "제미나이 말고", "클로드 제외하고" → 뺄 AI 목록(모두 빼면 빈 목록 = 모두) */
  function excluded(low) {
    const out = [];
    for (const k of ORDER) for (const a of ALIAS[k]) {
      if (STRICT[a]) continue;
      let i = low.indexOf(a);
      while (i >= 0) {
        const before = i > 0 ? low[i - 1] : "", rest = low.slice(i + a.length);
        if (!/[a-z0-9]/.test(before) && /^(은|는|이|가|을|를|도|만)?\s*(빼고|빼|말고|제외)/.test(rest) && out.indexOf(k) < 0) out.push(k);
        i = low.indexOf(a, i + a.length);
      }
    }
    return out.length < ORDER.length ? out : [];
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
      .replace(/\[([^\]\n]+)\]\((?:[^()\s]|\([^()\s]*\))+\)/g, "$1") // [이름](주소) → 이름(주소 안 괄호 한 겹까지)
      .replace(/https?:\/\/[^\s|가-힣ㄱ-ㆎ]+/gi, "") // 주소는 읽지 않음(M2.2, 대문자 HTTPS도). 표 칸 사이 | 에서 멈춤(Codex M2.2 2회 #5)
      .replace(/^\s*\|?\s*:?-{2,}[-:|\s]*$/gm, "") // 표 구분선
      .replace(/^[ 	]*\|[ 	]*|[ 	]*\|[ 	]*$/gm, "") // 표 양 끝 세로줄
      .replace(/[ 	]*\|[ 	]*/g, ", ") // 표 칸 사이는 쉼표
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

  return { ORDER, LABEL, SAY, ALIAS, targets, rotated, command, cleanForSpeech, chunks, parseHashConfig, validApi, hhmm, shortAsk, nothingToAdd,
    safeUrl, parseMd, searchAsk };
});
