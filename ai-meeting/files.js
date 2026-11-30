/* AI 회의방 — 첨부 파일을 AI가 읽을 모양으로 (M2.5, 작성: Claude). 화면 없이 로직만 — 브라우저·Node 테스트 공용.
 *
 * 단계 (한 부분은 한 일만):
 *   kindOf      : 파일 이름·형식 → 종류(image·pdf·sheet·doc·slide·text·unsupported·blocked)
 *   check       : 한도(크기·개수·합계) 검사 → 안내 문구
 *   unzip       : zip(엑셀·워드·파워포인트·hwpx는 zip 안의 XML) 읽기 — 라이브러리 없이 DecompressionStream
 *   toText      : 종류별로 글 뽑기(xlsx → CSV 모양, docx·hwpx → 문단, pptx → 슬라이드별, 글 파일 → UTF-8/EUC-KR)
 *   pdfPages    : PDF 쪽수 어림(못 세면 null)
 * 바꿀 값은 LIMITS 한 곳에.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.AIM_FILES = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const LIMITS = {
    fileBytes: 10 * 1024 * 1024,   // 파일 하나
    count: 5,                      // 한 번에
    totalBytes: 20 * 1024 * 1024,  // 한 번 합계
    pdfPages: 100,                 // Claude PDF 한도(맥락 1M 미만 모델)
    imageSide: 1600,               // 그림 긴 변(화면에서 줄임)
    textChars: 30000,              // 글로 바꾼 것 파일 하나
    sheetRows: 200,                // 엑셀 시트마다 앞 행
    zipEntries: 2000,              // zip 형식 문서 안 항목 수
    zipBytes: 100 * 1024 * 1024,   // zip 형식 문서를 푼 크기 합계
    partBytes: 786432,             // 올리기 조각(base64로 정확히 1MB)
    perChat: 50,                   // 회의 하나에 올릴 수 있는 파일
  };
  const EXT = {
    image: ["png", "jpg", "jpeg", "webp", "gif"],
    pdf: ["pdf"],
    sheet: ["xlsx", "csv"],
    doc: ["docx", "hwpx"],
    slide: ["pptx"],
    text: ["txt", "md", "json"],
    unsupported: ["hwp", "xls", "doc", "ppt", "rtf", "heic", "heif"],
    blocked: ["exe", "msi", "bat", "cmd", "com", "scr", "ps1", "vbs", "js", "jar", "dll", "apk", "zip", "7z", "rar", "alz", "egg", "tar", "gz"],
  };
  const MB = n => n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + "KB" : (n / 1024 / 1024).toFixed(1) + "MB"; // 작은 파일이 0.00MB로 보이던 것

  function ext(name) {
    const m = /\.([^.\\/]+)$/.exec(String(name || "").toLowerCase());
    return m ? m[1] : "";
  }

  /** 파일 → 종류. 확장자가 없으면 형식(type)으로 그림·PDF만 알아봄 */
  function kindOf(name, type) {
    const e = ext(name);
    for (const k of Object.keys(EXT)) if (EXT[k].includes(e)) return k;
    const t = String(type || "").toLowerCase();
    if (/^image\/(png|jpe?g|webp|gif)$/.test(t)) return "image";
    if (t === "application/pdf") return "pdf";
    if (/^text\//.test(t)) return "text";
    return "unsupported";
  }

  /** 보내기 전 검사: files = [{name, size, type}] (+ 이미 붙인 것 already). → {ok:[...], errors:["안내"]} */
  function check(files, already) {
    const ok = [], errors = [];
    let count = (already || []).length, total = (already || []).reduce((s, f) => s + (f.size || 0), 0);
    for (const f of files || []) {
      const k = kindOf(f.name, f.type);
      if (k === "blocked") { errors.push(`'${f.name}' — 실행 파일·압축 파일은 받지 않아요.`); continue; }
      if (k === "unsupported") {
        errors.push(`'${f.name}' — 이 형식은 아직 못 읽어요. ${/\.hwp$/i.test(f.name) ? "한글에서 PDF로 저장해서" : /\.xls$/i.test(f.name) ? "엑셀에서 xlsx나 PDF로 저장해서" : "PDF로 저장해서"} 올려 주세요.`);
        continue;
      }
      if (!f.size) { errors.push(`'${f.name}' — 빈 파일이에요.`); continue; }
      if (f.size > LIMITS.fileBytes && k !== "image") { // 그림은 화면에서 줄인 뒤 다시 잼
        errors.push(`'${f.name}' — ${MB(f.size)}라 너무 커요. 파일 하나에 ${MB(LIMITS.fileBytes)}까지예요.`); continue;
      }
      if (count + 1 > LIMITS.count) { errors.push(`'${f.name}' — 한 번에 ${LIMITS.count}개까지 올릴 수 있어요.`); continue; }
      if (k !== "image" && total + f.size > LIMITS.totalBytes) { errors.push(`'${f.name}' — 한 번에 합계 ${MB(LIMITS.totalBytes)}까지예요.`); continue; }
      count++; if (k !== "image") total += f.size;
      ok.push(Object.assign({}, f, { kind: k }));
    }
    return { ok, errors };
  }

  // ---------- zip ----------
  /** 압축 풀기 — limit 바이트를 넘으면 그 자리에서 멈추고 Error(풀리는 대로 세어 메모리를 다 쓰기 전에 — Codex M2.5 1회 #8) */
  async function inflate(data, limit, format) {
    const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream(format || "deflate-raw")).getReader();
    const chunks = []; let n = 0;
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      n += r.value.length;
      if (limit !== undefined && n > limit) { try { await reader.cancel(); } catch (e) { /* 무시 */ } throw new Error("풀면 너무 커지는 파일이에요"); }
      chunks.push(r.value);
    }
    const out = new Uint8Array(n); let o = 0;
    chunks.forEach(c => { out.set(c, o); o += c.length; });
    return out;
  }

  /** zip 바이트 → {이름: Uint8Array} (want(이름)이 true인 것만). 깨진 zip이면 Error */
  async function unzip(bytes, want) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let eocd = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 65558); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("zip이 아니에요");
    const n = dv.getUint16(eocd + 10, true);
    if (n > LIMITS.zipEntries) throw new Error("안에 든 항목이 너무 많아요");
    let p = dv.getUint32(eocd + 16, true), unpacked = 0; // 풀린 크기 합계 상한(Codex 계획 검토 B8)
    const names = new TextDecoder("utf-8");
    const out = {};
    for (let i = 0; i < n; i++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("zip 목록이 깨졌어요");
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = names.decode(b.subarray(p + 46, p + 46 + nlen));
      p += 46 + nlen + xlen + clen;
      if (want && !want(name)) continue;
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      const raw = b.subarray(start, start + csize);
      if (method === 0) out[name] = raw;
      else if (method === 8) out[name] = await inflate(raw, LIMITS.zipBytes - unpacked);
      else throw new Error("지원하지 않는 압축 방식이에요");
      unpacked += out[name].length;
      if (unpacked > LIMITS.zipBytes) throw new Error("풀면 너무 커지는 파일이에요");
    }
    return out;
  }

  // ---------- XML에서 글 ----------
  const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  function unxml(s) {
    return String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) =>
      e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e.toLowerCase()]);
  }
  const dec = u => new TextDecoder("utf-8").decode(u);
  /** 문단 태그(p) 안의 글 태그(t)만 이어 붙임 → 문단 목록 */
  function paragraphs(xml, p, t) {
    const out = [];
    const pre = new RegExp(`<${p}[\\s>][\\s\\S]*?</${p}>|<${p}/>`, "g");
    const tre = new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>|<(?:\\w+:)?tab/>|<(?:\\w+:)?br/>`, "g");
    for (const m of xml.match(pre) || []) {
      let s = "";
      m.replace(tre, (all, x) => { s += x !== undefined ? unxml(x) : all.includes("tab") ? "\t" : "\n"; return ""; });
      if (s.trim()) out.push(s);
    }
    return out;
  }

  function colIndex(ref) { // "AB12" → 27 (0부터)
    const m = /^([A-Z]+)/.exec(ref || "");
    if (!m) return -1;
    return m[1].split("").reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
  }
  const csvCell = v => /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;

  async function xlsxToText(bytes) {
    const z = await unzip(bytes, n => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(n));
    const shared = [];
    if (z["xl/sharedStrings.xml"]) {
      for (const si of dec(z["xl/sharedStrings.xml"]).match(/<si>[\s\S]*?<\/si>/g) || []) {
        let s = ""; si.replace(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g, (a, x) => { s += unxml(x); return ""; }); shared.push(s);
      }
    }
    const rels = {};
    dec(z["xl/_rels/workbook.xml.rels"] || new Uint8Array()).replace(/<Relationship\b[^>]*>/g, r => {
      const id = /Id="([^"]+)"/.exec(r), tg = /Target="([^"]+)"/.exec(r);
      if (id && tg) rels[id[1]] = "xl/" + tg[1].replace(/^\/?xl\//, "");
      return "";
    });
    const sheets = [];
    dec(z["xl/workbook.xml"] || new Uint8Array()).replace(/<sheet\b[^>]*>/g, s => {
      const nm = /name="([^"]*)"/.exec(s), id = /r:id="([^"]+)"/.exec(s);
      if (nm && id && rels[id[1]]) sheets.push({ name: unxml(nm[1]), path: rels[id[1]] });
      return "";
    });
    if (!sheets.length) Object.keys(z).filter(k => /^xl\/worksheets\//.test(k)).sort().forEach((k, i) => sheets.push({ name: "시트" + (i + 1), path: k }));
    const parts = [];
    for (const sh of sheets) {
      if (!z[sh.path]) continue;
      const rows = dec(z[sh.path]).match(/<row\b[\s\S]*?<\/row>|<row\b[^>]*\/>/g) || [];
      const lines = [];
      for (const row of rows) {
        const cells = [];
        (row.match(/<c\b[^>]*\/>|<c\b[\s\S]*?<\/c>/g) || []).forEach(c => {
          const r = /\br="([A-Z]+\d+)"/.exec(c), t = /\bt="(\w+)"/.exec(c);
          const v = /<v>([\s\S]*?)<\/v>/.exec(c);
          let val = "";
          if (t && t[1] === "s") val = v ? shared[+v[1]] || "" : "";
          else if (t && t[1] === "inlineStr") { c.replace(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g, (a, x) => { val += unxml(x); return ""; }); }
          else if (t && t[1] === "b") val = v ? (v[1] === "1" ? "TRUE" : "FALSE") : "";
          else val = v ? unxml(v[1]) : "";
          const i = r ? colIndex(r[1]) : cells.length;
          while (cells.length < i) cells.push("");
          cells[i] = val;
        });
        if (cells.some(x => x !== "")) lines.push(cells.map(x => csvCell(String(x))).join(","));
      }
      const shown = lines.slice(0, LIMITS.sheetRows);
      parts.push(`[시트: ${sh.name}]` + (lines.length > shown.length ? ` (전체 ${lines.length}행 중 앞 ${shown.length}행)` : "") + "\n" + shown.join("\n"));
    }
    return parts.join("\n\n");
  }

  async function docxToText(bytes) {
    const z = await unzip(bytes, n => n === "word/document.xml");
    if (!z["word/document.xml"]) throw new Error("워드 본문을 찾지 못했어요");
    const xml = dec(z["word/document.xml"]);
    // 표 칸은 " | "로: 표 안 문단을 칸마다 모음
    const out = [];
    const body = xml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, tbl => {
      const rows = (tbl.match(/<w:tr[\s>][\s\S]*?<\/w:tr>/g) || []).map(tr =>
        (tr.match(/<w:tc>[\s\S]*?<\/w:tc>|<w:tc\s[\s\S]*?<\/w:tc>/g) || []).map(tc => paragraphs(tc, "w:p", "w:t").join(" ")).join(" | "));
      return `<w:p><w:r><w:t>${rows.map(r => r.replace(/[<&]/g, c => c === "<" ? "&lt;" : "&amp;")).join("\n")}</w:t></w:r></w:p>`;
    });
    out.push(...paragraphs(body, "w:p", "w:t"));
    return out.join("\n");
  }

  async function pptxToText(bytes) {
    const z = await unzip(bytes, n => /^ppt\/slides\/slide\d+\.xml$/.test(n));
    const keys = Object.keys(z).sort((a, b) => +/(\d+)\.xml$/.exec(a)[1] - +/(\d+)\.xml$/.exec(b)[1]);
    if (!keys.length) throw new Error("슬라이드를 찾지 못했어요");
    return keys.map((k, i) => `[슬라이드 ${i + 1}]\n` + paragraphs(dec(z[k]), "a:p", "a:t").join("\n")).join("\n\n");
  }

  async function hwpxToText(bytes) {
    const z = await unzip(bytes, n => /^Contents\/section\d+\.xml$/i.test(n));
    const keys = Object.keys(z).sort((a, b) => +/(\d+)\.xml$/i.exec(a)[1] - +/(\d+)\.xml$/i.exec(b)[1]);
    if (!keys.length) throw new Error("한글 본문을 찾지 못했어요");
    return keys.map(k => paragraphs(dec(z[k]), "hp:p", "hp:t").join("\n")).join("\n");
  }

  /** 글 파일: UTF-8(앞 BOM 빼고), 깨지면 EUC-KR(옛 한글 메모장·엑셀 CSV) */
  function plainText(bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    try { return new TextDecoder("utf-8", { fatal: true }).decode(u).replace(/^﻿/, ""); }
    catch (e) {
      try { return new TextDecoder("euc-kr").decode(u); } catch (e2) { return new TextDecoder("utf-8").decode(u); }
    }
  }

  function cut(text) {
    const t = String(text || "").replace(/\r\n?/g, "\n").trim();
    if (t.length <= LIMITS.textChars) return { text: t, cut: false };
    return { text: t.slice(0, LIMITS.textChars) + `\n(…이하 생략 — 전체 ${t.length.toLocaleString()}자 중 앞 ${LIMITS.textChars.toLocaleString()}자)`, cut: true };
  }

  /** 종류별 글 뽑기 → {text, cut}. 그림·PDF는 글을 뽑지 않음(원본을 AI에 보냄) */
  async function toText(kind, name, bytes) {
    const e = ext(name);
    let t;
    try {
      if (kind === "sheet") t = e === "csv" ? plainText(bytes) : await xlsxToText(bytes);
      else if (kind === "doc") t = e === "hwpx" ? await hwpxToText(bytes) : await docxToText(bytes);
      else if (kind === "slide") t = await pptxToText(bytes);
      else if (kind === "text") t = plainText(bytes);
      else return { text: "", cut: false };
    } catch (err) { // 'zip이 아니에요' 같은 말 대신(처음 쓰는 사람 점검)
      if (/풀면 너무 커지는|항목이 너무 많아요/.test(err.message)) throw err;
      throw new Error("파일이 깨졌거나 진짜 ." + e + " 파일이 아니에요. 프로그램에서 다시 저장해서 올려 주세요");
    }
    if (!String(t).trim()) throw new Error("파일에서 글을 찾지 못했어요");
    return cut(t);
  }

  /** PDF 쪽수 어림: /Type /Page 수(압축된 목록이면 /Count). 못 세면 null */
  function pdfPages(bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = "";
    for (let i = 0; i < u.length; i += 65536) s += String.fromCharCode.apply(null, u.subarray(i, i + 65536));
    if (!/^%PDF-/.test(s)) return null;
    const pages = (s.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length;
    if (pages) return pages;
    const counts = (s.match(/\/Count\s+(\d+)/g) || []).map(x => +x.replace(/\D/g, ""));
    return counts.length ? Math.max(...counts) : null;
  }

  /** PDF 쪽수(깊게): 문서 뿌리(/Root)의 쪽 목록(/Pages)이 적은 /Count — 고쳐 저장한 PDF는 같은 번호 객체가 뒤에 다시 나오므로 뒤쪽(최신)을 씀.
      압축 객체 묶음(ObjStm)도 풀어서 찾음. 뿌리를 못 찾으면 /Count 중 큰 값, 그것도 없으면 쪽 객체 수. PDF가 아니거나 못 세면 null (Codex M2.5 1·2·3·4회 #2) */
  async function pdfPagesDeep(bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const str = a => { let s = ""; for (let i = 0; i < a.length; i += 65536) s += String.fromCharCode.apply(null, a.subarray(i, i + 65536)); return s; };
    const s = str(u);
    if (!/^%PDF-/.test(s)) return null;
    const objs = pdfObjects(s); // 번호 → {pos, text}
    let pages = (s.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length;
    let cnt = Math.max(0, ...((s.match(/\/Count\s+(\d+)/g) || []).map(x => +x.replace(/\D/g, ""))));
    const re = /\/Type\s*\/ObjStm[^]*?stream\r?\n/g;
    let m, budget = 50 * 1024 * 1024;
    while ((m = re.exec(s)) && budget > 0) {
      const head = s.slice(Math.max(0, m.index - 400), m.index).replace(/^[^]*\bobj\b/, "") + m[0].slice(-400); // /Filter·/First가 /Type/ObjStm 앞에 오는 사전(아크로뱃)도 — 모듈 등록 검증(Fable 5.2)에서 찾음
      if (!/\/FlateDecode/.test(head)) continue;
      const start = m.index + m[0].length;
      let end = s.indexOf("endstream", start);
      if (end < 0) break;
      // 압축 자료의 끝: /Length(숫자)를 씀. 없으면 줄바꿈(\n·\r\n) 하나만 빼고, 자료 끝 바이트가 \r일 수 있어 실패하면 \r을 남기고 한 번 더 (모듈 Codex 검토에서 찾음)
      const len = head.match(/\/Length\s+(\d+)(?!\d|\s+\d+\s+R)/); // 숫자 끝까지 읽고, 'n g R'(다른 객체 가리킴)이면 안 씀
      let ends;
      if (len && start + +len[1] <= end) ends = [start + +len[1]];
      else { if (u[end - 1] === 10) end--; ends = u[end - 1] === 13 ? [end - 1, end] : [end]; }
      try {
        let z;
        for (let k = 0; k < ends.length; k++) {
          try { z = await inflate(u.subarray(start, ends[k]), budget, "deflate"); break; } catch (e) { if (k === ends.length - 1) throw e; }
        }
        budget -= z.length;
        const t = str(z), first = +((head.match(/\/First\s+(\d+)/) || [])[1] || 0);
        pages += (t.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length;
        cnt = Math.max(cnt, ...((t.match(/\/Count\s+(\d+)/g) || []).map(x => +x.replace(/\D/g, ""))));
        const nums = t.slice(0, first).trim().split(/\s+/).map(Number);
        for (let i = 0; i + 1 < nums.length; i += 2) {
          const a = first + nums[i + 1], b = i + 3 < nums.length ? first + nums[i + 3] : t.length;
          const old = objs[nums[i]];
          if (!old || old.pos <= m.index) objs[nums[i]] = { pos: m.index, text: t.slice(a, b) };
        }
      } catch (e) { /* 이 묶음은 건너뜀 */ }
    }
    const tree = pdfTreeCount(s, objs);
    return tree !== null ? tree : (cnt || pages) || null;
  }
  /** 압축되지 않은 객체 'n 0 obj … endobj' — 같은 번호는 뒤쪽이 이김 */
  function pdfObjects(s) {
    const objs = {}, re = /(\d+)\s+\d+\s+obj\b/g;
    let m;
    while ((m = re.exec(s))) {
      const end = s.indexOf("endobj", m.index), st = s.indexOf("stream", m.index);
      const stop = end < 0 ? Math.min(s.length, m.index + 4096) : st > 0 && st < end ? st : end;
      objs[+m[1]] = { pos: m.index, text: s.slice(m.index, stop) };
    }
    return objs;
  }
  /** 마지막 /Root → 그 객체의 /Pages → 그 객체의 /Count. 못 찾으면 null */
  function pdfTreeCount(s, objs) {
    const roots = s.match(/\/Root\s+(\d+)\s+\d+\s+R/g);
    if (!roots) return null;
    const cat = objs[+roots[roots.length - 1].match(/\d+/)[0]];
    const pr = cat && cat.text.match(/\/Pages\s+(\d+)\s+\d+\s+R/);
    const pg = pr && objs[+pr[1]];
    const c = pg && pg.text.match(/\/Count\s+(\d+)/);
    return c ? +c[1] : null;
  }
  /** 암호가 걸린 PDF(/Encrypt) — AI 회사들이 못 읽음 */
  function pdfEncrypted(bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = "";
    for (let i = 0; i < u.length; i += 65536) s += String.fromCharCode.apply(null, u.subarray(i, i + 65536));
    return /\/Encrypt\b/.test(s);
  }
  return { LIMITS, EXT, ext, kindOf, check, unzip, xlsxToText, docxToText, pptxToText, hwpxToText, plainText, toText, pdfPages, pdfPagesDeep, pdfEncrypted, MB };
});
