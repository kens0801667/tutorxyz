# 本地測試指南 (Local Testing Guide)

本文件說明如何在本地環境中運行與測試 TutorXYZ 應用程式。

## 1. 前端應用程式 (React App)

### 準備工作
- 確認已安裝 `Node.js` (建議 v18 以上)。
- 首次運行請執行 `npm install`。

### 啟動開發伺服器
```bash
npm run dev
```
- 啟動後可訪問 `http://localhost:3000`。
- **Google 登入**: 本專案已預設 Client ID。若您在本地 `localhost` 運作，請確保該 Client ID 已將 `http://localhost:3000` 加入 OAuth 的「已授權的重新導向 URI」。

### 多國語言測試
1. 進入登錄畫面 (`http://localhost:3000`)。
2. 使用右下角的語言切換開關，切換「繁體中文」或「한국어」。
3. 登入後，觀察以下部分的語言是否正確變更：
    - UI 標籤、按鈕、提示訊息。
    - AI 產生的單字解釋 (Gemini API)。
    - AI Teacher 的口語對答與建議。
    - Google 캘린더 (Calendar) 記錄內容。

---

## 2. RISC 接收器 (GCP RISC Receiver)

此服務用於接收 Google 發送的安全事件。

### 啟動本地接收器
```bash
cd gcp-risc
npm install
PORT=8080 npm start
```
- 本地伺服器將會監聽 `http://localhost:8080`。

### 觸發測試事件 (串流驗證)
由於 Google 需將事件發送到公開的 URL，本地測試通常需要透過 `ngrok` 或類似的工具將 8080 端口暴露到外網，或者直接在 Cloud Run 進行最後測試。

**使用腳本進行連通性測試**:
```bash
# 在 gcp-risc 目錄下執行
node register.js verify
```
- 這會通知 Google 向已註冊的 `ENDPOINT_URL` 發送一個驗證 Token。請在 Cloud Run 紀錄中確認是否有收到 202 成功回應。

---

## 3. 自動化回歸測試 (Regression Testing)

本專案提供完整三層自動化回歸測試，所有測項明細請見 **[回歸測試總清單 (docs/REGRESSION_TEST_CHECKLIST.md)](./docs/REGRESSION_TEST_CHECKLIST.md)**。
每次推送至 `main` 的 **GitHub Pages 部署（`.github/workflows/deploy.yml`）** 與 **Release Please 發佈（`.github/workflows/release-please.yml`）** 皆已強制串接發佈前測試關卡，必須全部通過才會部署或發佈版本。

### 一鍵執行發佈前完整回歸驗證（推薦）
```bash
# 依序執行：型別檢查 (lint) → 單元與靜態防護 (test:unit) → 正式打包 (build) → 全 UI/流程瀏覽器 E2E (test:e2e)
npm run test:regression
```

### Layer 0：單元與靜態防護測試（14 項）
```bash
npm run test:unit
```

### Layer 2：全 UI 元件與全流程瀏覽器 E2E 回歸測試（31 項）
```bash
# 1) 測試本地正式建置 (dist/)
npm run build
npm run test:e2e

# 2) 直接測試遠端正式站 (https://tutorxyz.ken7.me)
npm run test:e2e:prod

# 或指定任意網址並輸出 JSON 報表
node tests/regression-e2e.mjs --url=https://tutorxyz.ken7.me --report=tests/e2e-report.json
```

### Layer 1：Gemini Live 多語系 16kHz PCM 語音回歸測試
使用 `tests/fixtures/audio/*.pcm` 確定性 16kHz 英文語音檔直接串流至 Gemini Live，驗證單字擷取、多語系純淨度、不洩漏英文答案、防誤判拼字、`recordWordResult`、`finishTest` 與筆試生成（不需 Google OAuth 登入）：
```bash
# 需先設定 GEMINI_API_KEY（可放於 .env.local 或環境變數）
npm run test:live

# 指定測試語系（或使用 --langs=all 跑全部 7 國語系）並輸出 JSON 報表
npm run test:live -- --langs=zh-Hant,ja,ko,es --report=tests/live-report.json
```

> 在 GitHub 專案的 **Actions → 自動化回歸測試 (E2E & Gemini Live Voice) → Run workflow** 可直接遠端觸發（若要跑 Layer 1，請於 Repository Secrets 新增 `GEMINI_API_KEY`）。

---

## 4. 常見問題
- **Gemini API 金鑰**: 請在登入後的「系統設定」中輸入您的 Gemini API Key。設定會儲存在您的 Google Drive App Data Folder 中。
- **日曆/雲端硬碟權限**: 首次使用需授權 Google Calendar 與 Drive 存取。
