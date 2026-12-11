# 제일축산 매장 방송 플레이어 (웹)

공릉도깨비시장 **제일축산** 매장 방송을 폰 브라우저에서 링크만 열어 재생하는 정적 웹 플레이어입니다.
로그인 없이 바로 열립니다.

- 주소: **https://merix77.github.io/jeil-broadcast/**
- 홈 화면에 추가하면 앱처럼 한 번에 열립니다.

## 무엇이 들어 있나

| 경로 | 내용 |
| --- | --- |
| `index.html` | 플레이어 화면 전체 (외부 라이브러리 없음) |
| `data/playlist.json` | 오늘 방송할 품목·멘트·가격·목소리별 mp3 목록 (자동 생성) |
| `audio/*.mp3` | 오늘 멘트의 AI 음성 (ElevenLabs, 자동 복사) |
| `silent.mp3` | 화면이 꺼져도 재생이 이어지게 하는 무음 트랙 |
| `manifest.json`, `icon.svg` | 홈 화면 추가용 |

## 자동 갱신

`scheduled-actions/🤖-방송-AI-음성-준비/scripts/prep_ai_audio.py` 가 하루 세 번(07:40·13:02·18:02)
오늘 멘트 음성을 만든 뒤 `jeil_web_sync.py` 로 이 저장소를 갱신합니다.

- 구글 시트 `방송멘트` 탭에서 **사용여부 Y** 인 품목의 **최종 방송 멘트(O열)** 만 올라갑니다.
- N열(사장님 직접 수정)에 글이 있으면 그 글이 그대로 방송됩니다.
- 저장소가 커지지 않도록 **커밋 하나를 계속 갱신(force push)** 합니다. 커밋 기록은 남기지 않습니다.

직접 돌려 볼 때:

```bash
python3 "scheduled-actions/🤖-방송-AI-음성-준비/scripts/jeil_web_sync.py"            # 파일 갱신 + push
python3 "scheduled-actions/🤖-방송-AI-음성-준비/scripts/jeil_web_sync.py" --no-push  # 파일만 갱신
```

`index.html` 은 손으로 고쳐도 되지만, `data/playlist.json` 과 `audio/` 는 스크립트가 덮어씁니다.
