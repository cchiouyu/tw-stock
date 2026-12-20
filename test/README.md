用假資料跑整條流程（不連網路）：

```
GAP_MS=0 UNIVERSE=40 node --import ./test/mock-fetch.mjs scripts/daily.mjs
GAP_MS=0 UNIVERSE=40 node --import ./test/mock-fetch.mjs scripts/backfill.mjs
node scripts/build-backtest.mjs
GAP_MS=0 node --import ./test/mock-fetch.mjs scripts/daily.mjs
```
跑完記得刪掉 `data/` 裡的假資料再提交。
