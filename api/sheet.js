// GET /api/sheet?t=123
// 제일축산 매장 방송 — 구글 시트 최신 내용을 읽어 플레이어가 바로 쓸 수 있는
// playlist.json 모양으로 돌려준다. (Vercel Serverless · Node 20)
//
// 규칙은 scheduled-actions/🤖-방송-AI-음성-준비/scripts/jeil_web_sync.py 의
// build_script() / build_playlist() 와 같게 맞췄다.
//   · 사용여부(Y) + E열 멘트용 품목명이 있고 R(최종) 또는 Q(자동) 멘트가 있는 행만
//   · "※ 가격이…" 안내문 행은 방송하지 않는다
//   · 여는 말(C5) → 세일 품목 전부(돼지→소) → 일반 돼지 → (일반 소가 있을 때) 소고기 안내(E5) → 일반 소
//   · 일반 돼지·소는 B열(순서) 숫자 오름차순 먼저, 비었거나 숫자가 아니면 시트 순서대로 뒤에 (2026-12-11)
//   · 세일 품목은 B열 순서를 무시하고 무조건 맨 앞(세일끼리는 돼지→소, 같은 축종 안에서는 시트 순서)
//   · 기존 정적 mp3(data/playlist.json 의 audio 경로)와 품목명+최종멘트가 같으면
//     그 파일을 그대로 쓰고, 새로 켜졌거나 문구가 바뀐 품목만 /api/speak 로 만든다.

const crypto = require("crypto");

const SHEET_ID = "1nGku9K3IsdzWsIAk_3Gt5upjSc8l1rR0i6FYoezhFAI";
const CSV_URL =
  "https://docs.google.com/spreadsheets/d/" + SHEET_ID + "/export?format=csv&gid=755605202";
const STATIC_BASE = "https://merix77.github.io/jeil-broadcast/";
const PLAYLIST_CANDIDATES = [
  STATIC_BASE + "data/playlist.json",
  "https://raw.githubusercontent.com/merix77/jeil-broadcast/main/data/playlist.json",
];

// 한국인 원어민 5명 (2026-12-11: Francisco·Hugo·Trisha·Oki 제외)
const EL_VOICES = [
  ["Cm89zxZzEGaMu7ajYw2K", "유진"],
  ["HcMLbdbsDrYk09bKNfCf", "SM 광고홍보"],
  ["xsfFw9plbX0VhNMhHgl1", "Apollo"],
  ["AWZfNB5bhdhHgZbXMSgx", "Danbi"],
  ["M0glFuuemBDoLghG62l7", "Jubal"],
];
// 고니님 지시(2026-12-11): "바로 썰어드린다는 멘트들은 빼" — 썰기를 권하는 말만 막는다.
// "얇게 썰어 부드럽고…" 같은 식감 설명은 막지 않는다(2026-12-11 재지시).
const BANNED_TOKENS = ["썰어 드", "썰어드"];
// 고니님 지시(2026-12-11): 세일 품목은 방송에서 맨 먼저, 맨 앞에 "오늘 특가 세일입니다!" 를 붙여 강조.
const SALE_PREFIX = "오늘 특가 세일입니다! ";
const BEEF_KINDS = ["육우", "한우", "수입우", "소", "송아지"];
const PORK_WORDS = [
  "돼지", "한돈", "삼겹", "목살", "오겹", "전지", "후지", "항정", "등뼈", "갈비살", "미삼",
];
const SOLAR_TERMS = [
  [1, 5, "소한"], [1, 20, "대한"], [2, 4, "입춘"], [2, 19, "우수"],
  [3, 5, "경칩"], [3, 20, "춘분"], [4, 5, "청명"], [4, 20, "곡우"],
  [5, 5, "입하"], [5, 21, "소만"], [6, 5, "망종"], [6, 21, "하지"],
  [7, 7, "소서"], [7, 23, "대서"], [8, 7, "입추"], [8, 23, "처서"],
  [9, 7, "백로"], [9, 23, "추분"], [10, 8, "한로"], [10, 23, "상강"],
  [11, 7, "입동"], [11, 22, "소설"], [12, 7, "대설"], [12, 22, "동지"],
];

function norm(s) {
  return String(s == null ? "" : s).replace(/\s+/g, " ").trim();
}

function cleanScriptText(text) {
  const s = norm(text);
  if (!BANNED_TOKENS.some((t) => s.includes(t))) return s;
  return norm(
    s
      .split(/(?<=[.!?])\s+/)
      .filter((p) => !BANNED_TOKENS.some((t) => p.includes(t)))
      .join(" ")
  );
}

function num(text) {
  if (typeof text === "number") return Math.round(text);
  const s = String(text == null ? "" : text).replace(/,/g, "");
  const m = s.match(/\d+(\.\d+)?/);
  return m ? Math.round(parseFloat(m[0])) : 0;
}

function truthy(text) {
  return ["TRUE", "Y", "O", "1", "체크", "예"].includes(String(text).trim().toUpperCase());
}

function dateStr(text) {
  const s = String(text == null ? "" : text).trim();
  const m = s.match(/(\d{4})[-.\s]*(\d{1,2})[-.\s]*(\d{1,2})/);
  return m ? `${m[1]}-${String(m[2]).padStart(2, "0")}-${String(m[3]).padStart(2, "0")}` : s;
}

function seasonOf(month) {
  if ([3, 4, 5].includes(month)) return "봄";
  if ([6, 7, 8].includes(month)) return "여름";
  if ([9, 10, 11].includes(month)) return "가을";
  return "겨울";
}

function termOf(month, day) {
  let name = "소한";
  for (const [m, d, n] of SOLAR_TERMS) {
    if (m < month || (m === month && d <= day)) name = n;
    else break;
  }
  return name;
}

// ---------------------------------------------------------------- CSV 파서
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"') { quoted = true; continue; }
    if (c === ",") { row.push(field); field = ""; continue; }
    if (c === "\r") continue;
    if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; continue; }
    field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function cell(row, idx) {
  try {
    return norm(row[idx]);
  } catch (e) {
    return "";
  }
}

// ---------------------------------------------------------------- 시트 해석
function parseSheet(rows) {
  const conditions = {
    date: "", weekday: "", dayType: "", weather: "", timeSlot: "",
    mood: "", season: "", term: "",
  };
  let opening = "";
  let bridge = "";
  let headerIdx = null;
  for (let i = 0; i < rows.length; i++) {
    if (cell(rows[i], 0) === "사용여부") { headerIdx = i; break; }
  }
  for (const row of rows) {
    const label = cell(row, 0);
    if (label === "오늘의 방송 조건") {
      conditions.date = dateStr(cell(row, 3));
      conditions.weekday = cell(row, 5);
      conditions.dayType = cell(row, 7);
      conditions.weather = cell(row, 9);
      conditions.timeSlot = cell(row, 13) || cell(row, 11);
    } else if (label === "오늘 분위기") {
      conditions.mood = cell(row, 2);
    } else if (label === "공통 오프닝") {
      opening = cell(row, 2);
      if (cell(row, 3).startsWith("소고기")) bridge = cell(row, 4);
    }
  }

  const items = [];
  const start = headerIdx == null ? 7 : headerIdx + 1;
  for (let i = start; i < rows.length; i++) {
    const row = rows[i];
    const label = cell(row, 0);
    if (label.startsWith("멘트 수정 학습") || label === "학습 기록" || label === "날짜") break;
    const name = cell(row, 4);
    if (!name || name.startsWith("멘트용 품목명")) continue;
    const autoText = cell(row, 16);
    const finalText = cell(row, 17);
    const edited = Boolean(finalText) && finalText !== autoText;
    let text = finalText || autoText;
    if (text.startsWith("※")) text = "";
    // 고니님이 Q열에 직접 고친 멘트는 금지어 필터로 자르지 않고 쓴 그대로 방송한다.
    // 자동 생성 멘트(P열)만 cleanScriptText 를 거친다.
    if (!edited) text = cleanScriptText(text);
    const sale600 = num(cell(row, 11));
    const onSale = truthy(cell(row, 10)) && sale600 > 0;
    // 세일 품목은 맨 앞에 특가 세일 안내를 붙인다(사장님이 Q열에 직접 고친 멘트는 그대로).
    if (onSale && !edited && text && !text.startsWith(SALE_PREFIX)) text = SALE_PREFIX + text;
    items.push({
      active: truthy(cell(row, 0)),
      seq: seqNum(cell(row, 1)),
      category: cell(row, 2),
      sheetItem: cell(row, 3),
      name,
      readUnit: cell(row, 9) || "자동",
      sale: onSale,
      sale600,
      price100: num(cell(row, 12)),
      price600: num(cell(row, 13)),
      text,
      textSource: edited ? "R" : "Q",
      edited,
    });
  }

  const m = conditions.date.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    conditions.season = seasonOf(parseInt(m[2], 10));
    conditions.term = termOf(parseInt(m[2], 10), parseInt(m[3], 10));
  }
  return { conditions, opening, bridge, items };
}

// B열(순서) — 숫자면 그 값, 비었거나 숫자가 아니면 null(시트 순서 유지)
function seqNum(text) {
  const s = norm(text);
  if (!s || !/^\d+(\.\d+)?$/.test(s)) return null;
  return parseFloat(s);
}

// 순서 숫자가 적힌 품목을 오름차순으로 먼저, 나머지는 시트 순서대로 뒤에.
function sortBySeq(list) {
  const numbered = list.filter((it) => it.seq != null);
  numbered.sort((a, b) => a.seq - b.seq);
  return numbered.concat(list.filter((it) => it.seq == null));
}

function itemKind(it) {
  const parts = String(it.sheetItem || "").split("/").map((p) => p.trim());
  return parts.length > 1 ? parts[1] : "";
}

function isBeef(it) {
  const kind = itemKind(it);
  if (BEEF_KINDS.includes(kind)) return true;
  if (kind) return false;
  const label = `${it.category || ""} ${it.name || ""}`;
  return !PORK_WORDS.some((w) => label.includes(w));
}

function won(value, unit) {
  const n = Math.round(Number(value) || 0);
  return n - (n % Math.abs(unit));
}

function currentSlot() {
  const h = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Seoul", hour: "2-digit", hour12: false,
    }).format(new Date())
  );
  if (h < 12) return "오전 장보기";
  if (h < 18) return "오후 장보기";
  return "저녁 장보기";
}

function randomVoiceFor(day, slot) {
  const h = crypto.createHash("sha1").update(`${day || ""}|${slot || ""}`).digest("hex");
  return EL_VOICES[parseInt(h.slice(0, 8), 16) % EL_VOICES.length];
}

function voiceOrder(day) {
  return EL_VOICES.slice().sort((a, b) =>
    crypto.createHash("sha1").update(day + "|" + a[0]).digest("hex") <
    crypto.createHash("sha1").update(day + "|" + b[0]).digest("hex")
      ? -1
      : 1
  );
}

function buildScript(parsed) {
  const items = parsed.items.filter((it) => it.active);
  const script = [];
  const opening = cleanScriptText(parsed.opening);
  if (opening) {
    script.push({
      kind: "opening", name: "여는 말", category: "안내", readUnit: "",
      price100: 0, price600: 0, sale: false, sale600: 0,
      text: opening, textSource: "M", edited: false,
    });
  }
  // 세일 품목은 B열 순서를 무시하고 여는 말 다음에 전부(돼지→소) 맨 앞으로.
  // 그다음 일반 돼지 → 소고기 안내 → 일반 소. 일반 돼지·소는 B열 순서 숫자가 적힌 품목이
  // 오름차순으로 먼저, 비었거나 숫자가 아니면 시트 순서대로 뒤에 붙는다.
  const saleItems = items.filter((it) => it.sale);
  const rest = items.filter((it) => !it.sale);
  const salePork = saleItems.filter((it) => !isBeef(it));
  const saleBeef = saleItems.filter((it) => isBeef(it));
  const beef = sortBySeq(rest.filter((it) => isBeef(it)));
  const pork = sortBySeq(rest.filter((it) => !isBeef(it)));
  for (const it of salePork) script.push(Object.assign({}, it, { kind: "item" }));
  for (const it of saleBeef) script.push(Object.assign({}, it, { kind: "item" }));
  for (const it of pork) script.push(Object.assign({}, it, { kind: "item" }));
  if (beef.length) {
    const bridgeText = cleanScriptText(parsed.bridge);
    if (bridgeText) {
      script.push({
        kind: "bridge", name: "소고기 안내", category: "안내", readUnit: "",
        price100: 0, price600: 0, sale: false, sale600: 0,
        text: bridgeText, textSource: "M", edited: false,
      });
    }
  }
  for (const it of beef) script.push(Object.assign({}, it, { kind: "item" }));
  return script.filter((e) => e.text);
}

function matchStatic(staticPlaylist, entry) {
  if (!staticPlaylist || !Array.isArray(staticPlaylist.items)) return null;
  const hit = staticPlaylist.items.find(
    (it) => it && it.name === entry.name && it.text === entry.text &&
      (it.kind || "item") === entry.kind
  );
  if (!hit || !hit.audio) return null;
  const out = {};
  for (const [vid] of EL_VOICES) {
    if (hit.audio[vid]) out[vid] = STATIC_BASE + String(hit.audio[vid]).replace(/^\/+/, "");
  }
  return Object.keys(out).length ? out : null;
}

async function fetchStaticPlaylist() {
  for (const url of PLAYLIST_CANDIDATES) {
    try {
      const r = await fetch(url + (url.includes("?") ? "&" : "?") + "t=" + Date.now(), {
        cache: "no-store",
      });
      if (!r.ok) continue;
      return await r.json();
    } catch (e) {
      /* 다음 후보 */
    }
  }
  return null;
}

function selfBase(req) {
  const host = req.headers["x-forwarded-host"] || req.headers.host || "jeil-broadcast.vercel.app";
  const proto = (req.headers["x-forwarded-proto"] || "https").split(",")[0].trim();
  return `${proto}://${String(host).split(",")[0].trim()}`;
}

async function buildPayload(req) {
  const csvRes = await fetch(CSV_URL + "&t=" + Date.now(), {
    cache: "no-store",
    headers: { "User-Agent": "jeil-broadcast/1.0" },
  });
  const body = await csvRes.text();
  if (!csvRes.ok || body.trim().startsWith("<") || !body.includes("사용여부")) {
    const err = new Error(
      "시트 CSV를 읽지 못했습니다 (HTTP " + csvRes.status + "). " +
      "시트가 '링크가 있는 모든 사용자: 보기'로 공유돼 있는지 확인하세요."
    );
    err.code = "sheet_unreadable";
    throw err;
  }

  const parsed = parseSheet(parseCsv(body));
  const script = buildScript(parsed);
  const staticPlaylist = await fetchStaticPlaylist();
  const base = selfBase(req);

  const slot = currentSlot();
  const day = parsed.conditions.date || new Date().toISOString().slice(0, 10);
  const [rvId, rvName] = randomVoiceFor(day, slot);
  const order = voiceOrder(day);

  let reused = 0;
  let fresh = 0;
  const items = script.map((entry, i) => {
    let audio = matchStatic(staticPlaylist, entry);
    if (audio) {
      reused++;
    } else {
      fresh++;
      audio = {};
      for (const [vid] of EL_VOICES) {
        audio[vid] =
          `${base}/api/speak?v=v4&voiceId=${vid}&text=${encodeURIComponent(entry.text)}`;
      }
    }
    let defaultVoice = audio[rvId]
      ? rvId
      : (order.map((v) => v[0]).find((v) => audio[v]) || Object.keys(audio)[0] || "");
    const isItem = entry.kind === "item";
    return {
      kind: entry.kind,
      name: entry.name,
      category: entry.category || "",
      readUnit: isItem ? entry.readUnit || "자동" : "",
      price100: isItem ? won(entry.price100, 10) : 0,
      price600: isItem ? won(entry.price600, 100) : 0,
      sale: Boolean(entry.sale),
      sale600: entry.sale ? won(entry.sale600, 100) : 0,
      text: entry.text,
      textSource: entry.textSource || "M",
      edited: Boolean(entry.edited),
      audio,
      defaultVoice,
    };
  });

  const voices = EL_VOICES.map(([vid, label]) => ({
    id: vid,
    label,
    ready: items.filter((i) => vid in i.audio).length,
    total: items.length,
  }));

  const conditions = Object.assign({}, parsed.conditions, {
    season: parsed.conditions.season,
    term: parsed.conditions.term,
    timeSlot: slot,
  });

  const now = new Date();
  const kst = new Date(now.getTime() + 9 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  const versionSrc = JSON.stringify({
    date: day,
    items: items.map((i) => [i.kind, i.name, i.text, i.readUnit, Object.keys(i.audio).sort()]),
    voices,
    randomVoice: rvId,
  });
  const payload = {
    version: crypto.createHash("sha1").update(versionSrc).digest("hex").slice(0, 12),
    date: day,
    weekday: conditions.weekday || "",
    timeSlot: slot,
    season: conditions.season || "",
    term: conditions.term || "",
    weather: conditions.weather || "",
    mood: conditions.mood || "",
    conditions,
    generatedAt: `${kst.getUTCMonth() + 1}월 ${kst.getUTCDate()}일 ${pad(kst.getUTCHours())}:${pad(kst.getUTCMinutes())}`,
    generatedAtISO: kst.toISOString().replace(/\.\d+Z$/, "+0900"),
    randomVoice: { id: rvId, name: rvName, slot },
    voices,
    items,
    source: "sheet-live",
    reusedVoices: reused,
    freshVoices: fresh,
  };
  return payload;
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") {
    res.setHeader("Cache-Control", "no-store");
    return res.status(204).end();
  }
  try {
    const payload = await buildPayload(req);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.status(200).send(JSON.stringify(payload));
  } catch (e) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.status(502).send(
      JSON.stringify({
        ok: false,
        error: String((e && e.message) || e),
        code: (e && e.code) || "sheet_failed",
      })
    );
  }
};
