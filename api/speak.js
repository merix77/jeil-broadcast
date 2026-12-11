// GET /api/speak?voiceId=...&text=...
// 새로 켜졌거나 문구가 바뀐 방송 멘트를 ElevenLabs 로 그 자리에서 만들어 준다.
// (Vercel Serverless · Node 20)
//
// · 금액·그램은 jeil_web_sync.py 의 tts_normalize() 와 같은 규칙으로 한글 발음으로 바꿔 보낸다.
//   ("16,800원" → "만 육천팔백 원", "100g" → "백 그램")
// · 같은 문구는 하루 동안 CDN 캐시에서 바로 나가므로 ElevenLabs 를 다시 부르지 않는다.
// · 공개 주소라서 고니님 목소리 5개와 800자까지만 받는다(키 오남용 방지).

const crypto = require("crypto");

// 한국인 원어민 5명 (2026-12-11: Francisco·Hugo·Trisha·Oki 제외)
const VOICES = [
  "Cm89zxZzEGaMu7ajYw2K",
  "HcMLbdbsDrYk09bKNfCf",
  "xsfFw9plbX0VhNMhHgl1",
  "AWZfNB5bhdhHgZbXMSgx",
  "M0glFuuemBDoLghG62l7",
];
const MAX_TEXT = 800;
// 2026-12-11 고니님 지시: 구형 eleven_multilingual_v2 → eleven_v4 로 교체,
// 이후로는 "늘 최신형" — 같은 날 미리 만든 mp3 와 모델을 맞추려고
// sync 가 남기는 data/tts_model.json 을 읽고, 없으면 eleven_v4 로 간다.
function loadModel() {
  try {
    const fs = require("fs");
    const path = require("path");
    const m = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "tts_model.json"), "utf8")).model;
    if (typeof m === "string" && /^eleven_v\d+$/.test(m)) return m;
  } catch (e) {
    /* 배포본에 파일이 없으면 아래 기본값 */
  }
  return "eleven_v4";
}
const EL_MODEL = loadModel();
const VOICE_SETTINGS = {
  stability: 0.45,
  similarity_boost: 0.78,
  style: 0.35,
  use_speaker_boost: true,
};

const KO_DIGITS = "영일이삼사오육칠팔구";
const KO_SMALL_UNITS = ["", "십", "백", "천"];
const KO_BIG_UNITS = ["", "만", "억", "조"];

function norm(s) {
  return String(s == null ? "" : s).replace(/\s+/g, " ").trim();
}

function koGroup(n) {
  let out = "";
  for (let i = 0; i < KO_SMALL_UNITS.length; i++) {
    const d = Math.floor(n / Math.pow(10, i)) % 10;
    if (!d) continue;
    if (i === 0) out = KO_DIGITS[d] + out;
    else if (d === 1) out = KO_SMALL_UNITS[i] + out;
    else out = KO_DIGITS[d] + KO_SMALL_UNITS[i] + out;
  }
  return out;
}

function koNumber(n) {
  n = Math.trunc(Number(n) || 0);
  if (n === 0) return "영";
  if (n < 0) return "마이너스 " + koNumber(-n);
  const groups = [];
  while (n > 0) {
    groups.push(n % 10000);
    n = Math.floor(n / 10000);
  }
  const parts = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (!g) continue;
    const big = KO_BIG_UNITS[i] || "";
    let head = koGroup(g);
    if (g === 1 && big === "만") head = "";
    else if (g === 1 && (big === "억" || big === "조")) head = "일";
    parts.push(head + big);
  }
  return parts.join(" ");
}

function ttsNormalize(text) {
  let s = norm(text);
  s = s.replace(/([0-9][0-9,]*)\s*원/g, (_, g) => koNumber(g.replace(/,/g, "")) + " 원");
  s = s.replace(/([0-9][0-9,]*)\s*(?:g|G|그램)(?![가-힣])/g, (_, g) =>
    koNumber(g.replace(/,/g, "")) + " 그램"
  );
  return s;
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") return res.status(204).end();

  const fail = (status, message) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.status(status).send(JSON.stringify({ ok: false, error: message }));
  };

  const url = new URL(req.url, "http://localhost");
  const voiceId = String(url.searchParams.get("voiceId") || "");
  const rawText = String(url.searchParams.get("text") || "");

  if (!VOICES.includes(voiceId)) return fail(400, "허용되지 않은 목소리입니다.");
  if (!rawText.trim()) return fail(400, "text 가 비어 있습니다.");
  if (rawText.length > MAX_TEXT) return fail(413, "멘트가 너무 깁니다(최대 " + MAX_TEXT + "자).");

  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) return fail(500, "ELEVENLABS_API_KEY 환경변수가 없습니다.");

  const speakText = ttsNormalize(rawText);

  try {
    const r = await fetch(
      "https://api.elevenlabs.io/v1/text-to-speech/" +
        encodeURIComponent(voiceId) +
        "?output_format=mp3_44100_128",
      {
        method: "POST",
        headers: { "xi-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          text: speakText,
          model_id: EL_MODEL,
          voice_settings: VOICE_SETTINGS,
        }),
      }
    );
    if (!r.ok) {
      const detail = (await r.text()).slice(0, 300);
      return fail(502, "ElevenLabs 오류 " + r.status + ": " + detail);
    }
    const buf = Buffer.from(await r.arrayBuffer());
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Length", String(buf.length));
    // 같은 문구는 다시 만들지 않는다 (브라우저·Vercel CDN 모두 30일 — 2026-12-11 고니님 지시)
    res.setHeader("Cache-Control", "public, max-age=2592000, s-maxage=2592000");
    res.setHeader("ETag", '"' + crypto.createHash("sha1").update(buf).digest("hex") + '"');
    return res.status(200).send(buf);
  } catch (e) {
    return fail(502, "음성 생성 실패: " + String((e && e.message) || e));
  }
};
