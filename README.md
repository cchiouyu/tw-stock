# 台股健檢

個人用的台股參考工具：持股健檢、條件選股、回測。只顯示公開資料和規則算出的分數，**不是投資建議，不連券商、不能下單**。

## 架構（跟電影 App 一樣：免費）
- 靜態網頁（`index.html`、`app.js`、`style.css`），放 GitHub Pages。
- GitHub Actions 定時跑 Node 腳本，把資料寫進 `data/` 再提交。
  - `每日更新分數`（`.github/workflows/daily.yml`）：週一到五 18:40，抓證交所 OpenAPI 和三大法人日報 → `data/snapshot.json`。
  - `回補歷史資料`（`.github/workflows/backfill.yml`）：手動或每月 2 號，從 FinMind 抓成交值前 150 名的歷史資料 → `data/backtest.json`。第一次大約 2–3 小時，超時會自動停，下次接續。
- 持股只存在瀏覽器的 localStorage，不會進 repo。

## 評分（`lib/score.js`）
五個面向各 0–100 分，加權：基本面 30、評價 20、產業 10、籌碼 20、趨勢 20。細節見 App 的「說明」頁。

## 回測（`lib/backtest.js`）
每月底依條件選股，等權持有一個月，單邊成本預設 0.3%，報酬已還原除權息，基準是 0050。顯示前後兩半段各自的超額報酬，用來看是不是過度配適。

## 選填設定
- Secret `FINMIND_TOKEN`：FinMind 免費註冊的 API 金鑰，回補速度快一倍。沒有也能跑。

## 已知限制
- 只有上市股票（上櫃之後再加）。
- 回測名單是今天的成交值前 150 名，有倖存者偏差。
- 季線、60 日漲跌要累積 60 個交易日；回補過的 150 檔會直接有。
