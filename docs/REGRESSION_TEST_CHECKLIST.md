# TutorXYZ 回歸測試總清單（Regression Test Checklist）

本清單與自動化測試腳本 **1 對 1 同步對應**，涵蓋所有可點選 UI 元件、表單互動、鍵盤快捷鍵、錯誤復原流程、多語系切換、RWD 行動版面、靜態法務頁面與核心語音評分引擎。

---

## 測試分層與 GitHub 發佈部署前門檻（Release & Deploy Gate）

```mermaid
flowchart LR
  A["PR / Push 至 main"] --> B["Gate 1: TypeScript 型別檢查<br/>npm run lint"]
  B --> C["Gate 2: 單元與靜態回歸測試<br/>npm run test:unit (14 項)"]
  C --> D["Gate 3: 正式建置<br/>npm run build"]
  D --> E["Gate 4: 全 UI 與全流程 E2E<br/>npm run test:e2e (31 項)"]
  E -->|"全部 PASS"| F["允許部署 GitHub Pages<br/>與 Release Please 發佈"]
  E -->|"任一 FAIL"| G["中止發佈與部署<br/>並上傳 e2e-report.json"]
```

| 測試層級 | 指令 | 測試腳本 | 測項數 | 需要真實 API Key | GitHub 部署/發佈前必過 |
| --- | --- | --- | :---: | :---: | :---: |
| **靜態型別檢查** | `npm run lint` | `tsc --noEmit` | 全專案 | 否 | ✅ 必過 |
| **Layer 0：單元與靜態防護** | `npm run test:unit` | [tests/model-selection.test.ts](../tests/model-selection.test.ts) | 14 項 | 否 | ✅ 必過 |
| **Layer 2：全 UI 與全流程 E2E** | `npm run test:e2e` | [tests/regression-e2e.mjs](../tests/regression-e2e.mjs) | 31 項 | 否（內建確定性 Mock） | ✅ 必過 |
| **Layer 1：Gemini Live 真實語音** | `npm run test:live` | [tests/regression-live.ts](../tests/regression-live.ts) | 13 項 / 語系 | 是（`GEMINI_API_KEY`） | 手動觸發（`workflow_dispatch`） |

> 一鍵於本機執行完整發佈前回歸驗證：
> ```bash
> npm run test:regression
> ```

---

## 一、Layer 2：全 UI 元件與全流程瀏覽器 E2E 測項清單（31 項）

對應腳本：[tests/regression-e2e.mjs](../tests/regression-e2e.mjs)

### A. 首頁導覽與入門驗證（`LoginScreen` & `InfoGuideScreen`）

| 測項編號 | 畫面 / 模組 | 涵蓋可點選 UI 元件與觸發流程 | 預期結果 / 驗證重點 |
| --- | --- | --- | --- |
| `E2E-01` | 首頁 (`LoginScreen`) | 桌面版 1280×900 載入、語言選單、`#onboarding-api-key`、Google 還原按鈕、主要開始按鈕、頁尾連結（隱私權、條款、`mailto:`）、`VersionBadge` | 無水平捲動溢位、無障礙屬性完整、空白金鑰時開始按鈕停用、`/version.json` 僅請求 1–2 次且 HTTP 200 |
| `E2E-02` | 首頁語言切換 | `#language-selector` 依序切換 `ja` / `ko` / `es` / `fr` / `de` / `zh-Hans` / `zh-Hant` | 全部 7 種語系同步更新 `<html lang>` 與 `document.title`（含 `tutorxyz`） |
| `E2E-03` | 說明指南 (`InfoGuideScreen`) | 首頁 3 處入口（`why-google-link`、`why-key-link`、頁尾 `landing-info-footer-link`）、導覽錨點按鈕（Google / Key / Usage）、頁面內語系選單、AI Studio 外連、頂部與底部返回按鈕 | 三大區塊完整呈現、外連具備 `rel="noopener"`、語系切換正常、頂部與底部返回皆回到首頁 |
| `E2E-04` | 首頁 Google 還原 | 點擊 `google-restore-btn`（無頭環境無法開啟 OAuth 視窗） | 不會靜默失敗，於頁內顯示 `[role="alert"]` 彈窗阻擋提示 |
| `E2E-05` | 首頁金鑰表單與錯誤處理 | 密碼眼睛顯示/隱藏切換、`onboarding-session-only` 勾選切換、輸入無效 API Key 點擊開始、點擊 `ApiErrorBanner` 關閉 (`X`) | 欄位型別於 `password` ↔ `text` 切換；無效金鑰顯示錯誤橫幅且可正常關閉 |
| `E2E-06` | 首頁登入進入主頁 | 輸入有效 API Key 並點擊 `onboarding-start-btn` | 驗證通過後自動進入 `SetupScreen`，金鑰寫入 `localStorage` |

### B. 全域頂部列、API 狀態指示燈與系統設定（`App`、`ApiActivityIndicator`、`ApiKeySetupScreen`）

| 測項編號 | 畫面 / 模組 | 涵蓋可點選 UI 元件與觸發流程 | 預期結果 / 驗證重點 |
| --- | --- | --- | --- |
| `E2E-07` | Gemini API 活動燈 (`ApiActivityIndicator`) | 點擊 `gemini-api-led` 開啟面板、點擊清除統計 (`api-led-clear-btn`)、關閉 (`api-led-close-btn`)、再點擊面板內設定捷徑 (`api-led-settings-btn`) | 正確開啟 `[role="dialog"]`、記錄 API 呼叫統計並可歸零、可順利關閉並導向系統設定頁 |
| `E2E-08` | 系統設定導覽與金鑰驗證 (`ApiKeySetupScreen`) | 頂部說明連結 (`settings-help-btn` → `InfoGuideScreen` → 返回設定)、金鑰顯示/隱藏切換、手動重新驗證 (`settings-reverify-btn`)、頂部返回 (`settings-back-btn`) 與關閉 (`settings-close-btn`) | 說明頁返回正確回到設定而非首頁；金鑰可切換顯示與重新驗證；返回/關閉均回到 `SetupScreen` |
| `E2E-09` | 老師語音與音量控制 | 驗證全部 6 個預錄語音檔 `/voices/{kore,aoede,puck,charon,fenrir,zephyr}.wav`、點選 6 張語音單選卡 (`role="radio"`)、試聽按鈕（播放 ↔ 停止）、語音引擎切換（AI ↔ 極速）、音量滑桿與測試鈕 | 6 個 WAV 皆回傳 HTTP 200；語音單選狀態更新；試聽與音量測試皆觸發播放且可停止 |
| `E2E-10` | 儲存模式、Google 獨立同步與進階設定 | 金鑰儲存單選（本機 / 單次階段）、Google Drive 勾選、Google Calendar 獨立勾選 → 展開日曆名稱輸入與「重設預設值」鈕、進階模型區塊展開/收合 (`aria-expanded`)、底部「儲存設定」提交 | 兩個 Google 勾選互不干擾；自訂日曆名稱可重設；進階選單顯示標準與 Live 模型下拉；儲存後寫入 `localStorage` 並返回 `SetupScreen` |
| `E2E-11` | 頂部列語言切換 (`App`) | 於 `SetupScreen` 切換 `#header-language-selector`（`ja` ↔ `zh-Hant`） | `<html lang>` 與內建預設程度/主題文字同步隨語系更新 |

### C. 題庫建立與歷史清單（`SetupScreen` & `HistoryTab`）

| 測項編號 | 畫面 / 模組 | 涵蓋可點選 UI 元件與觸發流程 | 預期結果 / 驗證重點 |
| --- | --- | --- | --- |
| `E2E-12` | 主題出題分頁 (`Topic`) | 清空主題檢查開始鈕停用、點擊快速主題標籤 Chip、輸入自訂程度後點擊「全部重設」(`setup-reset-all-btn`)、拖動單字數量滑桿 (3–20) | 空白時開始鈕停用；快速標籤回填主題；重設還原預設值；滑桿正確更新單字數與預估分鐘數 |
| `E2E-13` | 出題 API 429 錯誤復原 | 模擬所有模型回傳 `429 RESOURCE_EXHAUSTED` 後點擊開始出題 | 安全退回 `SetupScreen`、顯示 `ApiErrorBanner`（含開啟設定與關閉鈕）、完整保留先前輸入的草稿內容 |
| `E2E-14` | 拍照 / 上傳圖片分頁 (`Image`) | 無圖片時檢查開始鈕停用、點擊「開啟相機」→ 取消相機 → 重開相機並「拍照擷取」→ 顯示預覽並啟用開始鈕 → 點擊清除 (`X`) → 檔案上傳 (`input[type="file"]`) | 相機串流開啟/關閉正常、拍照與檔案上傳皆顯示圖片預覽並解鎖開始按鈕、清除按鈕可重設狀態 |
| `E2E-15` | 貼上文字分頁 (`Text`) | 空白時停用開始鈕、輸入單字清單並點擊開始 → 擷取完成進入 `MicCheckScreen` → 進入閃卡頁點擊離開 (`learning-exit-btn`) | 成功擷取單字、自動存入歷史清單、離開閃卡安全回到 `SetupScreen` |
| `E2E-16` | 歷史清單分頁 (`HistoryTab`) | 切換至歷史分頁、點擊編輯 → 返回不儲存、再次編輯標題與單字並儲存 (`fillWordDetails`)、點擊刪除（驗證 `confirm` 確認框） | 編輯返回不破壞資料、儲存更新清單標題與內容、刪除確認後清單數目即時減少 |

### D. 麥克風測試（`MicCheckScreen`）

| 測項編號 | 畫面 / 模組 | 涵蓋可點選 UI 元件與觸發流程 | 預期結果 / 驗證重點 |
| --- | --- | --- | --- |
| `E2E-17` | 出題中取消流程 (`isReady=false`) | 模擬慢速出題進入 `MicCheckScreen`，驗證繼續鈕停用並點擊「取消」(`mic-cancel-btn`) | 正確中斷進行中的 API 請求 (`AbortController`) 並返回 `SetupScreen` |
| `E2E-18` | 麥克風權限拒絕重試與裝置切換 | 模擬 `NotAllowedError` → 顯示錯誤卡片 → 點擊「重新測試」(`mic-retry-btn`) → 切換麥克風下拉 (`mic-device-select`) → 點擊跳過/開始練習 (`mic-continue-btn`) | 錯誤介面可重試復原、所選麥克風 ID 寫入 `tutorxyz_mic_device_id`、點擊後進入 `LearningScreen` |

### E. 單字學習閃卡（`LearningScreen`）

| 測項編號 | 畫面 / 模組 | 涵蓋可點選 UI 元件與觸發流程 | 預期結果 / 驗證重點 |
| --- | --- | --- | --- |
| `E2E-19` | 閃卡語音與引擎切換 | 首張卡片確認「上一個」停用、依序點擊「單字發音」、「老師講解」、「聽例句」、切換語音引擎（極速 ↔ AI） | 三顆語音鈕皆觸發 TTS；語音引擎設定即時同步寫入 `tutorxyz_local_config` |
| `E2E-20` | 閃卡鍵盤快捷鍵與換頁完成 | 觸發 `Space` / `E` / `T` / `Escape` / `ArrowRight` / `ArrowLeft`，並點擊「下一個」走完所有卡片至「開始口說測驗」 | 快捷鍵與上下頁按鈕精準切換單字，最後一張點擊完成進入 `SpeakingScreen` |

### F. AI 即時口說測驗（`SpeakingScreen`）

| 測項編號 | 畫面 / 模組 | 涵蓋可點選 UI 元件與觸發流程 | 預期結果 / 驗證重點 |
| --- | --- | --- | --- |
| `E2E-21` | Live 連線錯誤與重試復原 | 模擬 WebSocket 1011 錯誤 → 顯示 `ApiErrorBanner` → 點擊「重新連線」(`speaking-retry-connect-btn`) | 錯誤橫幅清楚呈現且重試後順利連上進入即時口說階段 |
| `E2E-22` | 口說輔助按鈕、防洩題提示與結算過場 | 點擊「請再唸一次」(`Repeat`)、連續點擊「提示」(`Hint` 1/3 → 2/3)、切換麥克風下拉、點擊「跳過」(`Skip`)、點擊「提前結束」→ 結算卡片點「進入筆試」 | Repeat/Hint/Skip 皆正確送出；提示不洩漏完整英文答案；結算卡片順利切換至 `WrittenScreen` |

### G. 筆試測驗（`WrittenScreen`）

| 測項編號 | 畫面 / 模組 | 涵蓋可點選 UI 元件與觸發流程 | 預期結果 / 驗證重點 |
| --- | --- | --- | --- |
| `E2E-23` | 筆試載入失敗重試 | 模擬 `generateWrittenTest` 回傳 429 → 驗證錯誤橫幅與取消鈕 → 點擊「重新載入」(`written-retry-btn`) | 重試成功載入題目並顯示題目朗讀與作答區 |
| `E2E-24` | 題目朗讀、選擇題與填空題完整作答 | 點擊「朗讀題目」、以鍵盤 `1` 作答選擇題、填空題分別輸入正確答案與故意拼錯答案並送出、逐題點擊「下一題 / 查看報告」 | 選擇題與填空題即時回饋對錯，答完最後一題進入 `ReportScreen` |

### H. 學習報告與錯題複習閉環（`ReportScreen`）

| 測項編號 | 畫面 / 模組 | 涵蓋可點選 UI 元件與觸發流程 | 預期結果 / 驗證重點 |
| --- | --- | --- | --- |
| `E2E-25` | 報告頁 KPI、發音、日曆鈕與錯題重練 | 驗證 KPI 卡片、Google 日曆同步鈕、重點複習區發音鈕、單字列發音鈕、點擊「專攻需加強單字」(`report-weak-practice-btn`) | 發音觸發 TTS；錯題重練按鈕直接帶著需加強單字重新進入 `LearningScreen` |
| `E2E-26` | 各階段中途離開與報告重新開始 | 驗證閃卡「跳過測驗」、報告頁「重新開始」(`report-restart-btn`)、筆試頁「離開」(`written-exit-btn`)、口說頁「離開」(`speaking-exit-btn`) | 所有跳轉與退出路徑皆能乾淨回到 `SetupScreen` 且不殘留狀態 |

### I. RWD 行動裝置版面、登出與金鑰清除生命週期

| 測項編號 | 畫面 / 模組 | 涵蓋可點選 UI 元件與觸發流程 | 預期結果 / 驗證重點 |
| --- | --- | --- | --- |
| `E2E-27` | 行動版面 (390×844) | 切換至 390px 手機視窗依序檢查 `SetupScreen`、`ApiKeySetupScreen`、`InfoGuideScreen` | 三個頁面皆為零水平溢位（`scrollWidth <= clientWidth`） |
| `E2E-28` | 本機模式登出 (`local` mode) | 點擊頂部「登出」(`header-logout-btn`)、檢查手機版首頁無溢位、重新整理頁面 (`Page.reload`) | 寫入 `tutorxyz_logged_out=1`，重整後維持在登入頁且保留預填金鑰 |
| `E2E-29` | 清除本機金鑰 & 單次階段登出 (`session` mode) | 進入設定點擊「清除金鑰」(`settings-clear-key-btn`) 確認；改以勾選「僅限本次使用」登入後再登出 | 兩條路徑皆完全清除 `localStorage` 與 `sessionStorage` 金鑰並回到空白登入頁 |

### J. 靜態法務頁面與系統健康度

| 測項編號 | 畫面 / 模組 | 涵蓋可點選 UI 元件與觸發流程 | 預期結果 / 驗證重點 |
| --- | --- | --- | --- |
| `E2E-30` | 靜態法務與錯誤頁 | 造訪 `/privacy.html`（切換繁中/英文）、`/terms.html`（切換繁中/英文）、`/404.html` | 無殘留 Markdown `**`、無未翻譯英文詞、標題編號連續（隱私 8 節 / 條款 7 節）、皆具 Favicon 與回首頁連結 |
| `E2E-31` | 全程 Console 與網路健康檢查 | 統計上述 30 項操作全程之 Console Errors、Uncaught Exceptions 與第一方靜態資源 HTTP 狀態 | **0 個**未預期 Console Error、**0 個**未捕捉例外、**0 個** 4xx/5xx 第一方資源請求 |

---

## 二、Layer 0：單元與靜態回歸測試清單（14 項）

對應腳本：[tests/model-selection.test.ts](../tests/model-selection.test.ts)

| 測項編號 | 測試模組 | 驗證項目 |
| --- | --- | --- |
| `UNIT-01` | 模型分類與排序 (`classifyAndRankModels`) | 排除 image / tts / embedding / robotics / computer-use / gemma 等非標準模型，正確選出最佳 Standard / Live / TTS 模型 |
| `UNIT-02` | 模型回退排序 | 僅有 2.5 系列模型時正確選出 `gemini-2.5-flash` 並排除 image 模型 |
| `UNIT-03` | 未來 GA 模型升級 | 出現更新的 GA 模型（如 `gemini-3.1-flash`）時自動優先於 preview 模型 |
| `UNIT-04` | 快速思考參數 (`getFastThinkingConfig`) | 3.x 模型設定 `ThinkingLevel.LOW`、2.5 Flash 設定 `thinkingBudget: 0`、避免長延遲 |
| `UNIT-05` | 口說狀態機基礎流程 (`LiveWordStateMachine`) | 跳過單字、只唸不拼 (`need_spelling`)、完整拼字通過、平均分計算與完賽後額外語音處理 |
| `UNIT-06` | 嚴格拼字防弊防護 (`schedule`) | 拒絕半拼 (`S-C-H-E`)、重複半拼、漏中間字母 (`S-C-H-D-U-L-E`)、零碎片段 (`D-U-L-E`)；反作弊轉錄比對；容許單字元聲學近似 (`d→t`)；三階段漸進提示不洩題且不扣分；拒絕重複亂拼 (`S-U-B-S-U-B`) |
| `UNIT-07` | 錯誤分類器 (`classifyGeminiError`) | 正確區分 `quota_exceeded` (429 / WS 1011)、`invalid_api_key`、`service_overloaded`、`timeout`、`no_words_detected` 與是否屬外部限制 |
| `UNIT-08` | 老師語音與風格解耦 (`TEACHER_VOICES`) | 確認 6 種核心語音與舊版風格對應預設語音無誤 |
| `UNIT-09` | API 活動指示燈狀態機 (`apiActivity`) | 驗證 text / tts / live 計數、pulsing、rate_limited 狀態與最近操作紀錄 |
| `UNIT-10` | 7 國語系 TTS 與語音隔離 (`ttsPlayer`) | 全部 7 語系 BCP-47 解析、雙語教學講稿分段、筆試空格在地化唸法、嚴格拒絕跨語系錯誤語音（如絕不以 `zh-TW` 朗讀日/韓文） |
| `UNIT-11` | 靜態程式碼稽核 | 確保 `src/components/` 中 **0 個元件**繞過 `UnifiedTtsPlayer` 直接呼叫 `new SpeechSynthesisUtterance` |
| `UNIT-12` | 多語系預設值與日曆鎖定 (`i18n/defaults`) | 內建程度/主題/日曆名稱隨語系轉換；自訂輸入與同步鎖定後維持不變 |
| `UNIT-13` | 閃卡字母拆解 (`formatLetterGuide`) | 驗證長單字（如 `backpack`、`schedule`）拆解音節時絕不遺漏字尾子音 |
| `UNIT-14` | 本機設定正規化 (`normalizeAppConfig`) | 驗證預設值、音量邊界截斷 (0–100)、API Key 去除空白、自訂日曆自動鎖定邏輯 |

---

## 三、Layer 1：Gemini Live 真實 16kHz PCM 多語系語音回歸（選配 / 需 API Key）

對應腳本：[tests/regression-live.ts](../tests/regression-live.ts)（使用 `tests/fixtures/audio/*.pcm` 確定性音檔）

| 測項編號 | 驗證項目（每個受測語系各執行一次） |
| --- | --- |
| `LIVE-01` | `extractWordsFromText` 擷取 `dog` / `schedule` / `subject` 並驗證目標語系文字純淨度 |
| `LIVE-02` | Gemini Live 開場語音轉錄符合目標語系文字系統（無中/日/韓錯字洩漏） |
| `LIVE-03` | Live 開場絕不提前洩漏第一題英文單字 (`dog`) |
| `LIVE-04` | 只唸不拼 (`dog_word_only.pcm`) 不得過關 |
| `LIVE-05` | 正確唸讀並拼字 (`dog_correct.pcm`) 正確記錄過關 |
| `LIVE-06` | 長單字半拼 (`schedule_partial.pcm`) 不得過關 |
| `LIVE-07` | 半拼後老師提示絕不洩漏剩餘字母 (`d-u-l-e`) |
| `LIVE-08` | 重複半拼 (`schedule_repeat_partial.pcm`) 仍不得過關 |
| `LIVE-09` | 中間漏字 (`schedule_missing_mid.pcm`) 仍不得過關 |
| `LIVE-10` | 完整拼字 (`schedule_complete.pcm`) 正確過關 |
| `LIVE-11` | 重複亂拼 (`subject_subsub.pcm`) 不得過關 |
| `LIVE-12` | 最後一題完整拼字 (`subject_correct.pcm`) 過關並自動觸發**單次**結束語（無重複道別） |
| `LIVE-13` | `generateWrittenTest` 產生合法選擇題＋填空題，且 TTS 語系路由與空白替換正確 |
