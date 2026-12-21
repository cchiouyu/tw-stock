用假資料跑整條流程（不連網路）。在另一個資料夾跑，才不會把假資料混進 `data/`：

```
M=/tmp/tw-mock; rm -rf $M && mkdir -p $M/data && cp -r scripts lib test app.js index.html style.css $M/ && cd $M
TODAY=2026-12-04 GAP_MS=0 node --import ./test/mock-fetch.mjs scripts/fetch.mjs   # 第一次：從 2018 補到今天
node scripts/build.mjs                                                              # 產生 snapshot.json、backtest.json
TODAY=2026-12-11 GAP_MS=0 node --import ./test/mock-fetch.mjs scripts/fetch.mjs   # 之後：只補新的日期
DEBUG_CODE=1138 node scripts/build.mjs                                             # 印出某檔每個月底用到的營收月份、季報季別
python3 -m http.server 8765                                                        # 開 http://localhost:8765 看網頁
```

假資料裡的特殊情況（`test/mock-fetch.mjs` 的 `EV`）：除權息、減資、ETF 分割、新上市、下市、上櫃轉上市、
連續跌停沒成交、查不到參考價的大跌、法人資料缺一天、金融業季報格式、外國公司月營收頁面不存在。
