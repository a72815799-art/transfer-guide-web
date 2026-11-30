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

  /* ---------- M2.3 2단계: 빠른 대화(담당 AI)·반론 차례·앞 대화 요약 ---------- */
  const REBUT_EVERY_DEFAULT = 10;
  const TASK = {
    rebut: (lead, second) => "지금까지 " + LABEL[lead] + "가 맡아 온 대화에 반론하는 차례다. 2~5문장으로: 가장 강한 반론 1개, 다른 길(대안) 1개, 확인할 것 1개. "
      + "그리고 " + LABEL[lead] + "가 쓴 틀(전제·고객·문제 정의) 자체를 의심하는 질문 하나를 꼭 넣어라."
      + (second ? " 바로 앞 AI의 반론과 겹치지 않게 다른 각도로." : ""),
    reply: "바로 앞의 반론에 답하라: (가) 받아들일 것, (나) 그래도 유지할 것과 근거, (다) 그래서 결론이 어떻게 바뀌는지. 근거 없이 접지 마라(규칙 28).",
    handover: prev => "지금까지 " + LABEL[prev] + "가 맡아 온 흐름을 이어서 답하라.",
  };
  const ALL_RE = /(다들|모두|전부|셋\s*다|세\s*명\s*(다|모두)|세\s*AI|다\s*같이)/;
  const REBUT_RE = /(반론\s*(을\s*)?(받아|들어|해\s*봐|내\s*봐)|다른\s*의견\s*(도\s*)?(들어|받아)|반대\s*의견\s*(들어|받아))/;
  const TOPIC_RE = /(다른\s*주제|새\s*주제|주제\s*(를\s*)?바꾸|주제\s*전환)/;
  const CONCLUDE_RE = /(이걸로\s*하자|이것으로\s*하자|그걸로\s*하자|최종|결론\s*(을\s*)?(내|정리)|정리해\s*줘|표로\s*정리)/;
  const LEAD_CONCLUDE_RE = /(최종\s*(추천|결론|안|정리)|이걸로\s*하(자|시죠|세요))/; // 담당 답이 최종 추천·결론을 냄 → 반론 한 번(9-3 ③). "결론:"은 규칙 26 판단 답의 틀이라 넣지 않음(실제 점검: 첫 답마다 반론이 붙음)

  /** 이번 말에 누가 어떻게 답할지(순수 함수). state: {lead, turn, rebutEvery, needReply, prevLead}
      돌려주는 것: {steps:[{ai, fast, brief, task}], state(다음 상태), all(세 AI 함께), rebutAfterLead(담당 답 뒤 반론 붙임), note} */
  function planTurn(text, st) {
    st = Object.assign({ lead: "claude", turn: 0, rebutEvery: REBUT_EVERY_DEFAULT, needReply: false }, st || {});
    const low = String(text || "").toLowerCase();
    const next = Object.assign({}, st);
    const t = targets(text);
    const every = Math.min(20, Math.max(5, Number(st.rebutEvery) || REBUT_EVERY_DEFAULT));
    if (TOPIC_RE.test(low) && !t.length) { next.needReply = false; next.turn = 0; next.lead = st.defaultLead || "claude"; st = Object.assign({}, st, { lead: next.lead, needReply: false, turn: 0 }); } // 새 주제 = 기본 담당으로
    if (t.length === 1) { // 지목 = 담당 바꾸기(같은 AI면 그대로)
      const changed = t[0] !== st.lead;
      next.lead = t[0]; next.prevLead = changed ? st.lead : st.prevLead;
      next.turn = st.turn + 1; next.needReply = false;
      const step1 = { ai: t[0], fast: true, task: changed ? TASK.handover(st.lead) : (st.needReply ? TASK.reply : "") };
      if (CONCLUDE_RE.test(low)) { // "@GPT 최종 정리해 줘"처럼 지목하며 결론을 내도 반론 한 번(Codex M2.3 1회 #7)
        next.turn = 0; next.needReply = true;
        const rest = ORDER.filter(a => a !== t[0]);
        return { steps: [step1].concat(rest.map((ai, i) => ({ ai, fast: true, brief: true, task: TASK.rebut(t[0], i > 0), kind: "rebut" }))), state: next, all: false,
          note: (changed ? "지금 담당: " + LABEL[t[0]] + "(바꿈) · " : "") + "반론 차례" };
      }
      return { steps: [step1], state: next, all: false,
        note: changed ? "지금 담당: " + LABEL[t[0]] + "(바꿈)" : "" };
    }
    if (t.length > 1) return { steps: t.map(ai => ({ ai })), state: next, all: false, note: "" };
    if (ALL_RE.test(low)) return { steps: null, state: next, all: true, note: "" }; // 세 AI 함께(순서·반대자는 화면이 정함)
    const others = ORDER.filter(a => a !== st.lead);
    if (REBUT_RE.test(low)) {
      next.needReply = true; next.turn = 0;
      return { steps: others.map((ai, i) => ({ ai, fast: true, brief: true, task: TASK.rebut(st.lead, i > 0), kind: "rebut" })), state: next, all: false, note: "반론 차례" };
    }
    next.turn = st.turn + 1;
    const step = { ai: st.lead, fast: true, task: st.needReply ? TASK.reply : "" };
    next.needReply = false;
    const due = next.turn >= every || CONCLUDE_RE.test(low);
    if (due) { next.turn = 0; next.needReply = true; }
    return { steps: [step].concat(due ? others.map((ai, i) => ({ ai, fast: true, brief: true, task: TASK.rebut(st.lead, i > 0), kind: "rebut" })) : []),
      state: next, all: false, note: due ? "반론 차례" : "" };
  }
  function rebutLeft(st) {
    st = st || {};
    const every = Math.min(20, Math.max(5, Number(st.rebutEvery) || REBUT_EVERY_DEFAULT));
    return Math.max(1, every - (Number(st.turn) || 0));
  }

  /** AI에게 보낼 대화: 요약 + 최근 발언(최대 10개·1만 자). 요약이 실패했으면 최근 발언을 넉넉히(20개·3만 자).
      summary: {text, upto}(upto = 요약에 들어간 발언 수). 돌려주는 것: {history, summary, need(요약할 앞부분이 8천 자 넘음), from, to} */
  function contextFor(hist, summary, failed) {
    hist = Array.isArray(hist) ? hist : [];
    const maxN = failed ? 20 : 10, maxC = failed ? 30000 : 10000;
    const half = maxC / 4; // 긴 발언은 앞(결론이 먼저 나옴 — 규칙 26)과 끝을 함께 남김(Codex M2.3 5회 #2)
    const safe = (t, i) => (i > 0 && i < t.length && /[\udc00-\udfff]/.test(t[i]) ? i + 1 : i); // 이모지 한가운데서 자르지 않음(Codex M2.3 6회 #3)
    const cut = h => { const t = String(h.text || ""); return t.length > maxC / 2 ? Object.assign({}, h, { text: t.slice(0, safe(t, half)) + "\n…(중간 생략)…\n" + t.slice(safe(t, t.length - half) - (safe(t, t.length - half) !== t.length - half ? 2 : 0)) }) : h; };
    let u = hist.length - 1;
    while (u > 0 && hist[u].speaker !== "user") u--; // 이번 차례(마지막 진행자 말부터)는 꼭 넣음
    let i = hist.length, chars = 0;
    while (i > 0 && (i > u || (hist.length - i < maxN && chars + String(cut(hist[i - 1]).text).length <= maxC))) { chars += String(cut(hist[i - 1]).text).length; i--; }
    const sUpto = summary && summary.upto > 0 ? summary.upto : 0;
    if (sUpto > i) i = Math.min(sUpto, Math.max(u, 0)); // 이미 요약된 발언은 원문으로 또 보내지 않음(겹침 없음)
    const upto = Math.min(sUpto, i);
    const pending = hist.slice(upto, i).reduce((n, h) => n + String(h.text || "").length, 0);
    if (pending <= 8000) { // 요약도 안 됐고 최근 범위에서도 빠진 짧은 발언은 원문으로 함께(빠지는 발언 없음 — Codex M2.3 1회 #1)
      while (i > upto) { i--; chars += String(cut(hist[i]).text).length; }
    }
    return { history: hist.slice(i).map(cut).map(h => h.att && h.att.length // 첨부한 발언(M2.5): 글 뒤에 [첨부: …] 표시, 서버에는 이름·종류만
      ? { speaker: h.speaker, text: String(h.text || "") + attLine(h.att), time: h.time, att: h.att.map(a => ({ id: a.id, name: a.name, kind: a.kind, size: a.size })) }
      : { speaker: h.speaker, text: h.text, time: h.time }),
      summary: summary && summary.text ? summary.text : "", need: pending > 8000, from: upto, to: i, gap: pending };
  }

  /* ---------- M2.5 채팅창 파일 첨부 ---------- */
  const ATT_KIND = { image: "그림", pdf: "PDF", sheet: "표", doc: "문서", slide: "슬라이드", text: "글" };
  /** 기록 속 첨부 표시: "[첨부: 표.xlsx(표) — 앞부분: …]" — 원본은 첨부한 차례에만 가고, 그 뒤엔 이 줄만(비용 0) */
  function attLine(att) {
    return (att || []).map(a => "\n[첨부: " + a.name + "(" + (ATT_KIND[a.kind] || a.kind) + ")"
      + (a.snip ? " — 앞부분: " + String(a.snip).slice(0, 800).replace(/<(\/?)첨부 파일 내용/g, "‹$1첨부 파일 내용") : a.kind === "image" || a.kind === "pdf" ? " — 내용은 이 차례 AI 답 참고" : "") + "]").join("");
  }
  /** "그 파일 다시 봐줘" — 파일·첨부·그림·사진·표·PDF·이미지 + 다시 */
  const AGAIN_FILE_RE = /(?:^|[\s,.!?~])(?:그|그거|아까|방금|올린|첨부한)?\s*(?:파일|첨부|그림|사진|표|pdf|이미지|엑셀|문서)\s*(?:을|를|은|는|도|좀)?\s*(?:다시|한\s*번\s*더)\s*(?:좀\s*)?(?:봐|보|읽|확인|살펴)|다시\s*(?:그\s*)?(?:파일|첨부|그림|사진|표|pdf|이미지|엑셀|문서)\s*(?:을|를)?\s*(?:좀\s*)?(?:봐|보|읽|확인|살펴)/i; // 낱말 경계·보기 동사(Codex M2.5 1회 #1: '발표 다시 해 줘'가 걸림)

  /* ---------- M2.3 3단계: 반대자 돌리기·토론(두 바퀴 + 정리) — 아이디어 모드·파 봐도 같은 단계 목록을 씀 ---------- */
  const DEBATE_RE = /(토론\s*(해|하자|시켜)|따져\s*(봐|보자|줘)|깊게\s*생각해|치열하게)/;
  const TASK3 = {
    contra: "이번 차례 너는 반대자다: 앞 답들에 대해 가장 강한 반론 하나와 대안을 내라(규칙 14·25·27). 반대를 위한 반대는 하지 마라.",
    debate1: "토론 1바퀴: 규칙 26번 틀(결론 → 근거 2~3개 → 가장 강한 반대 근거 → 결론이 바뀌는 조건 → 작게 확인할 방법)로 네 의견을 내라. 앞 AI와 같은 이유를 되풀이하지 마라.",
    debate2: "토론 2바퀴: 다른 두 AI 답의 가장 약한 곳을 하나씩 짚고, 네 결론을 유지하는지 바꾸는지와 그 이유를 말하라(규칙 13·28·30).",
    chair: "토론 정리(정리자): 두 바퀴를 읽고 짧게 — 합의 / 의견 갈림(누가 무엇) / 확인할 것 / 다음에 할 작은 실험 1개. 새 의견을 보태지 마라.",
  };
  /** 세 AI가 함께 답하는 차례의 순서: 돌아가는 순서에서 반대자를 맨 끝으로. contraIdx는 차례마다 1씩 */
  function allOrder(round, contraIdx, contraOn) {
    const order = rotated(round);
    if (!contraOn) return { order, contra: null };
    const contra = ORDER[((contraIdx % 3) + 3) % 3];
    return { order: order.filter(a => a !== contra).concat([contra]), contra };
  }
  /** "토론해 줘" → 두 바퀴 + 정리자(돌림). 🔊이면 정리만 읽음(quiet) */
  function debatePlan(round, chairIdx) {
    const r1 = rotated(round), r2 = rotated(round + 1);
    const chair = ORDER[((chairIdx % 3) + 3) % 3];
    return r1.map(ai => ({ ai, task: TASK3.debate1, quiet: true, kind: "debate1" }))
      .concat(r2.map(ai => ({ ai, task: TASK3.debate2, quiet: true, kind: "debate2" })))
      .concat([{ ai: chair, task: TASK3.chair, kind: "chair" }]);
  }

  /* ---------- M2.3 4단계: 아이디어 모드·보드·깊게 파기·설계서 ---------- */
  const IDEA_RE = /(아이디어\s*(를\s*)?(내\s*봐|내봐|내\s*줘|좀\s*내|뽑아|모아|회의)|브레인\s*스토밍|브레인스토밍)/;
  const PERSPECTIVES = [
    "사람들의 불편·반복 작업에서 출발", "시장의 빈틈·기존 제품의 불만에서 출발",
    "다른 분야의 방법을 빌려 오기", "진행자의 강점·자원(진행자 조건 메모)에서 출발",
  ];
  const IDEA_FMT = "새 아이디어 하나는 한 줄로 정확히 이 모양(카드 번호는 쓰지 마라 — 화면이 붙임): IDEA|이름|누구의 어떤 문제|지금은 어떻게 하고 왜 불편한가|첫 버전 크기";
  const IDEA_LINE = /^IDEA\s*(?:#\s*\d+\s*)?\|(.*)$/i; // 앞 답의 "IDEA #3|…"를 따라 써도 새 카드로(번호는 무시)
  const SCORE_FMT = "SCORE|카드번호|돈 낼 사람|일반 AI보다 나은 이유|혼자(Claude Code·Codex로) 제작|싸게 확인|진행자 조건 맞음 (각 1~5 숫자)";

  /** 답에서 IDEA| 줄을 카드 재료로. 돌려줌: {ideas:[{name,who,now,first}], bad(모양이 깨진 IDEA 줄 수)} */
  function parseIdeas(text) {
    const ideas = []; let bad = 0;
    String(text || "").split(/\r?\n/).forEach(line => {
      const m = line.replace(/^\s*[-*•\d.)\s]*/, "").replace(/\*\*/g, "").match(IDEA_LINE);
      if (!m) return;
      const f = m[1].split("|").map(x => x.trim());
      if (!f[0] || f.length < 2) { bad++; return; }
      ideas.push({ name: f[0].slice(0, 80), who: (f[1] || "").slice(0, 200), now: (f[2] || "").slice(0, 200), first: (f[3] || "").slice(0, 200) });
    });
    return { ideas, bad };
  }
  /** 답에서 SCORE| 줄을 점수로. {scores:[{n, s:[5개], total}], bad} */
  function parseScores(text) {
    const scores = []; let bad = 0;
    String(text || "").split(/\r?\n/).forEach(line => {
      const m = line.replace(/^\s*[-*•\s]*/, "").replace(/\*\*/g, "").match(/^SCORE\s*\|(.*)$/i);
      if (!m) return;
      const f = m[1].split("|").map(x => x.trim());
      const n = parseInt(String(f[0]).replace(/[^\d]/g, ""), 10);
      const s = f.slice(1, 6).map(x => parseInt(x, 10));
      if (!n || s.length !== 5 || s.some(x => !(x >= 1 && x <= 5))) { bad++; return; }
      scores.push({ n, s, total: s.reduce((a, b) => a + b, 0) });
    });
    return { scores, bad };
  }
  /** 화면에 보일 답: IDEA·SCORE 줄을 읽기 좋게 바꿈(카드 번호를 붙여) */
  function prettyIdeas(text, numbers) {
    let k = 0;
    return String(text || "").split(/\r?\n/).map(line => {
      const clean = line.replace(/^\s*[-*•\d.)\s]*/, "").replace(/\*\*/g, "");
      const m = clean.match(IDEA_LINE);
      if (m) {
        const f = m[1].split("|").map(x => x.trim());
        if (!f[0] || f.length < 2) return line; // 깨진 줄은 카드가 아니므로 번호를 쓰지 않음(parseIdeas와 같은 기준)
        const n = numbers[k++];
        return n ? "- **#" + n + " " + f[0] + "** — " + [f[1], f[2] && "지금: " + f[2], f[3] && "첫 버전: " + f[3]].filter(Boolean).join(" / ") : line;
      }
      const sm = clean.match(/^SCORE\s*\|(.*)$/i);
      if (sm) { const f = sm[1].split("|").map(x => x.trim()); return "- #" + String(f[0]).replace(/[^\d]/g, "") + " 점수 " + f.slice(1, 6).join("·"); }
      return line;
    }).join("\n");
  }
  /** AI가 볼 기록용: 카드가 된 IDEA 줄에 번호를 붙임("IDEA #3|…") — 화면용 글(prettyIdeas)을 AI가 따라 쓰지 않게(실제 점검 1차) */
  function numberIdeas(text, numbers) {
    let k = 0;
    return String(text || "").split(/\r?\n/).map(line => {
      const m = line.replace(/^\s*[-*•\d.)\s]*/, "").replace(/\*\*/g, "").match(IDEA_LINE);
      if (!m) return line;
      const f = m[1].split("|").map(x => x.trim());
      if (!f[0] || f.length < 2) return line;
      const n = numbers[k++];
      return n ? "IDEA #" + n + "|" + f.join("|") : line;
    }).join("\n");
  }
  /** 보드를 AI에게 줄 짧은 글로(버린 카드 빼고) */
  function boardText(board, max) {
    const live = (board && board.cards || []).filter(c => !c.dropped);
    let out = live.map(c => "#" + c.n + " " + c.name + (c.who ? " — " + c.who : "") + (c.star ? " ⭐" : "") + (c.total ? " (점수 " + c.total + ")" : "") + " [" + (LABEL[c.by] || c.by || "") + "]").join("\n");
    max = max || 2500;
    return out.length > max ? out.slice(0, max) + "\n…(이하 생략)" : out;
  }
  /** 보드 명령: 별표·버리기·합치기·보기·올리기·파 봐·설계서. 아니면 null */
  function boardCommand(text) {
    const t = String(text || "").replace(/\s+/g, " ").trim();
    let m;
    if ((m = t.match(/(\d+)\s*번\s*(이랑|하고|과|와|,)\s*(\d+)\s*번\s*(을|를)?\s*(합쳐|섞어|합치)/))) return { cmd: "merge", nums: [+m[1], +m[3]] };
    if ((m = t.match(/(\d+)\s*번\s*(의|에)?\s*(별표|⭐|찜|좋아요)\s*(를|을)?\s*(빼|취소|해제|지워|없애|떼)/))) return { cmd: "star", nums: [+m[1]], unstar: true }; // "2번 별표 빼"(처음 쓰는 사람 점검)
    if ((m = t.match(/(\d+)\s*번\s*(을|를)?\s*(별표|⭐|찜|좋아요)/))) return { cmd: "star", nums: [+m[1]] };
    if ((m = t.match(/(\d+)\s*번\s*(은|을|를)?\s*(버려|빼|삭제|지워|버리)/))) return { cmd: "drop", nums: [+m[1]] };
    if ((m = t.match(/(\d+)\s*번\s*(을|를)?\s*(파\s*봐|파봐|파\s*줘|깊게\s*(파|봐|보자))/))) return { cmd: "deep", nums: [+m[1]] };
    if (/(\d+)\s*번\s*(으로|로)?\s*설계서/.test(t)) return { cmd: "design", nums: [...new Set((t.split("설계서")[0].match(/\d+(?=\s*번)/g) || []).map(Number))] }; // "3번이랑 5번으로 설계서"는 둘 다
    if (/설계서\s*(를\s*)?(만들|써\s*줘|써줘)/.test(t)) return { cmd: "design", nums: [] };
    if (/(이거|이것|방금\s*(거|답|것)|그거)\s*(를\s*)?보드에\s*(올려|넣어|추가)/.test(t)) return { cmd: "extract", nums: [] };
    if (/보드\s*(보여|열어|봐)/.test(t)) return { cmd: "show", nums: [] };
    return null;
  }
  const TASK4 = {
    idea1: (persp, board) => "아이디어 모드 1바퀴(넓히기). 네 시각: " + persp + ". 아이디어 3개. " + IDEA_FMT + ". 각 줄 아래에 한 줄 설명. "
      + "앞 AI의 아이디어·보드에 있는 것과 겹치지 마라. 판단은 짧게(3바퀴에서 따짐)." + (board ? "\n[지금 보드]\n" + board : ""),
    idea2: board => "아이디어 모드 2바퀴(섞기·뒤집기): 보드에서 남의 아이디어 하나를 골라 섞거나, 거꾸로 뒤집거나, 다른 고객에게 옮겨서 새 안 1~2개. " + IDEA_FMT + ". 어느 카드에서 왔는지 한 줄."
      + (board ? "\n[지금 보드]\n" + board : ""),
    idea3: board => "아이디어 모드 3바퀴(고르기, 정리자): 아래 카드(이번 아이디어 모드에서 나온 것)에 모두 점수를 매겨라. 카드마다 한 줄: " + SCORE_FMT + ". "
      + "그 아래 상위 3개와 이유. '일반 AI에 파일을 주면 되는 것'은 점수를 낮게 하고 이유를 써라. 모르는 시장 사실은 '확인 필요'." + (board ? "\n[지금 보드]\n" + board : ""),
    deep: [
      "깊게 파기 — 너의 몫: ⓐ 고객과 문제(누가, 얼마나 자주, 지금 얼마를 쓰나). 모르면 '확인 필요'.",
      "깊게 파기 — 너의 몫: ⓑ 기존 방법·일반 AI·경쟁 제품과의 차이. 모르면 '확인 필요'라고 쓰고 검색을 제안하라.",
      "깊게 파기 — 너의 몫: ⓒ 최소 첫 버전(무엇을 빼고 무엇만)과 가장 큰 위험.",
    ],
    deepChair: "깊게 파기 정리(정리자): 세 답을 읽고 첫 줄에 '판정: 할 만함' 또는 '판정: 조건부' 또는 '판정: 접기', 그 이유 2~3줄, 그리고 '첫 실험:' 1주 안에 적은 비용으로 할 확인 하나.",
    merge: (a, b) => "보드의 두 카드를 합친 새 아이디어 하나를 만들어라. " + IDEA_FMT + ". 그 아래 무엇을 어떻게 합쳤는지 한 줄.\n[합칠 카드]\n" + a + "\n" + b,
    extract: "바로 앞 답에 나온 아이디어를 보드 카드로 옮겨라. 새 의견은 보태지 말고, 아이디어마다 " + IDEA_FMT + ".",
  };
  /** 아이디어 모드 3바퀴: 1바퀴 시각 돌림(셋), 2바퀴(셋), 3바퀴 정리자 1명. 🔊이면 3바퀴만 읽음 */
  function ideaPlan(round, chairIdx, perspIdx) {
    const r1 = rotated(round), r2 = rotated(round + 1);
    const chair = ORDER[((chairIdx % 3) + 3) % 3];
    return r1.map((ai, i) => ({ ai, kind: "idea1", quiet: true, persp: PERSPECTIVES[(perspIdx + i) % PERSPECTIVES.length] }))
      .concat(r2.map(ai => ({ ai, kind: "idea2", quiet: true })))
      .concat([{ ai: chair, kind: "idea3" }]);
  }
  /** 깊게 파기: 세 AI가 ⓐⓑⓒ를 나눠 맡고(돌림) 정리자 판정 */
  function deepPlan(card, round, chairIdx) {
    const r = rotated(round), head = "[파 볼 카드] #" + card.n + " " + card.name + (card.who ? " — " + card.who : "") + (card.now ? " / 지금: " + card.now : "") + (card.first ? " / 첫 버전: " + card.first : "") + "\n";
    const chair = ORDER[((chairIdx % 3) + 3) % 3];
    return r.map((ai, i) => ({ ai, kind: "deep", quiet: true, task: head + TASK4.deep[(round + i) % 3] }))
      .concat([{ ai: chair, kind: "deepChair", task: head + TASK4.deepChair }]);
  }
  /** 설계서 만들기 지시(만드는 AI 한 명). 한 카드=위험 점검, 여러 카드=선택지 비교 */
  function designTask(cards) {
    const multi = cards.length > 1;
    const list = cards.map(c => "#" + c.n + " " + c.name + (c.who ? " — " + c.who : "") + (c.now ? " / 지금: " + c.now : "") + (c.first ? " / 첫 버전: " + c.first : "")
      + (c.deep ? "\n  깊게 파기 결과: " + String(c.deep).slice(0, 500) : "")).join("\n").slice(0, 2600); // 서버 차례 할 일 한도 4000자 안
    return "아래 카드로 정기 회의 설계서를 만들어라. JSON 하나만 출력(설명 없이). 형식: {\"format\":\"ai-meeting-design/1\",\"title\":…,\"once\":true,"
      + "\"background\":…,\"agenda\":…,\"participants\":[{\"provider\":\"claude\",\"model\":\"claude-sonnet-5-5\",\"role\":…},{\"provider\":\"gpt\",\"model\":\"gpt-6.2-sol\",\"role\":\"반대자(…)\"},"
      + "{\"provider\":\"gemini\",\"model\":\"gemini-3.5-flash\",\"role\":…}],\"contrarian\":\"gpt\",\"chair\":\"claude\",\"rounds\":3,\"max_chars\":800,\"search\":true,"
      + "\"columns\":[…],\"rules\":[…],\"round_instructions\":{\"1\":…,\"2\":…,\"3\":…}}. 회의 종류: " + (multi ? "선택지 비교(어느 것을 할지)" : "위험 점검(할 만한지·가장 큰 위험·첫 실험)")
      + ". background에는 카드와 깊게 파기 결과, 진행자 조건을 넣어라.\n[카드]\n" + list;
  }
  /** AI 답에서 첫 { ~ 마지막 } (설계서 JSON) */
  function jsonBlock(text) {
    const s = String(text || ""), i = s.indexOf("{"), j = s.lastIndexOf("}");
    return i >= 0 && j > i ? s.slice(i, j + 1) : "";
  }

  /* ---------- 보드 다루기(순수 함수, 보드를 직접 바꿈) ---------- */
  const RESUME_RE = /^\s*(이어서|계속)\s*(해|하자|해\s*줘|진행|가자)?\s*[.!~]*\s*$/;
  function emptyBoard() { return { cards: [], next: 1, version: 0 }; }
  function cardId() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); }
  /** 아이디어들을 새 카드로. 돌려줌: 새 카드 번호 목록 */
  function addIdeas(board, ideas, by, extra, now) {
    const nums = [];
    (ideas || []).forEach(it => {
      const n = board.next++;
      board.cards.push(Object.assign({ id: cardId(), n, name: it.name, who: it.who || "", now: it.now || "", first: it.first || "", by: by || "",
        star: false, dropped: false, t: now || Date.now() }, extra || {}));
      nums.push(n);
    });
    return nums;
  }
  function card(board, n) { return (board && board.cards || []).find(c => c.n === n) || null; }
  /** 점수표를 카드에. 돌려줌: 붙인 개수 */
  function applyScores(board, scores, now) {
    let k = 0;
    (scores || []).forEach(s => { const c = card(board, s.n); if (c) { c.s = s.s; c.total = s.total; c.t = now || Date.now(); k++; } });
    return k;
  }
  /** 깊게 파기 정리의 판정 */
  function verdictOf(text) {
    const m = String(text || "").replace(/\*\*/g, "").match(/판정\s*[:：]?\s*(할\s*만함|조건부|접기)/);
    return m ? m[1].replace(/\s+/g, " ") : "";
  }
  /** 두 탭(또는 서버와 이 기기)의 보드 합치기: 같은 카드(id)는 나중에 바뀐 쪽, 번호가 겹친 다른 카드는 새 번호 */
  function mergeBoard(mine, theirs) {
    const out = { cards: [], next: 1, version: (theirs && theirs.version) || 0 };
    const byId = {};
    ((theirs && theirs.cards) || []).forEach(c => { const x = Object.assign({}, c); byId[x.id || "n" + x.n] = x; out.cards.push(x); });
    const used = new Set(out.cards.map(c => c.n));
    let next = Math.max((theirs && theirs.next) || 1, (mine && mine.next) || 1, ...out.cards.map(c => c.n + 1), 1);
    const renum = [];
    ((mine && mine.cards) || []).forEach(c => {
      const k = c.id || "n" + c.n, o = byId[k];
      if (o) { if ((c.t || 0) > (o.t || 0)) { const n = o.n; Object.assign(o, c); o.n = n; } return; } // 번호는 서버 쪽(이미 바뀌었을 수 있음)
      const x = Object.assign({}, c);
      if (used.has(x.n)) { renum.push([x.n, next]); x.n = next++; }
      used.add(x.n); out.cards.push(x);
      next = Math.max(next, x.n + 1);
    });
    out.cards.sort((a, b) => a.n - b.n);
    out.next = next;
    return { board: out, renum };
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

  return { TOPIC_RE, ORDER, LABEL, SAY, ALIAS, targets, rotated, command, cleanForSpeech, chunks, parseHashConfig, validApi, hhmm, shortAsk, nothingToAdd,
    safeUrl, parseMd, searchAsk, planTurn, rebutLeft, contextFor, TASK, ALL_RE, DEBATE_RE, TASK3, allOrder, debatePlan,
    IDEA_RE, PERSPECTIVES, parseIdeas, parseScores, prettyIdeas, boardText, boardCommand, TASK4, ideaPlan, deepPlan, designTask, jsonBlock,
    LEAD_CONCLUDE_RE, RESUME_RE, ATT_KIND, attLine, AGAIN_FILE_RE, numberIdeas, emptyBoard, addIdeas, card, applyScores, verdictOf, mergeBoard };
});
