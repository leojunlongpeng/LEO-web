# LEO PULSE · 每日財經量化工作台（粵語版）

結合 **Lumora 3D 互動角色首屏**（專屬可愛 3D 動漫 LEO 造型）＋ **每日財經新聞與熱點主線** ＋ **即時大市行情與自選監控** ＋ **`LeoQuant 2` 無損唯讀量化引擎** ＋ **多維互動量化篩選器** 嘅個人投研工作台。

## 一鍵啟動

```bash
chmod +x start.sh
./start.sh
```

啟動後打開瀏覽器前往專屬網址：
- **主入口**：<http://127.0.0.1:8880/leo>
- **別名入口**：<http://127.0.0.1:8880/> 或 <http://127.0.0.1:8880/leo-pulse>

## 核心設計亮點

1. **嚴格唯讀保護 `LeoQuant 2`**：
   - 原版 `/Users/leo/Downloads/闲杂/goog 金融/leo_quant_2.py` 同 `.pkl` 緩存**絕對唔會被修改**。
   - 後端經 `backend/leoquant_adapter.py` 只讀導入純函數，並於記憶體尾部透過 `yfinance` 增量拼接最新收市價，同時輸出全量 90 隻科技核心池因子俾篩選器使用。
2. **每日自動排程**：
   - 每日早上 **`08:00`** 自動運行一次 `LeoQuant 2` 並寫入 `data/leoquant_hub.db` 歷史存檔（可於 `.env` 修改 `DAILY_RUN_TIME`）。
   - 每 **30 分鐘**自動並發更新中英雙語財經快訊（華爾街見聞、東方財富、CNBC、Yahoo Finance、MarketWatch），單源超時自動優雅降級。
3. **3D 互動 Hero**：
   - 滑鼠左右移動時，可愛 3D 動漫 LEO 會即時跟隨轉頭望向游標（閒置 3.5 秒會緩慢左右望）。
   - 撳心口紅色 **「PUSH 撳我」** 制會蓋落透明玻璃太空頭盔，再撳一次即刻打開。
   - 若想進一步更換角色素材，直接替換 `frontend/assets/` 下嘅圖片及更新 `frontend/app.js` 頂部 `HERO_CONFIG` 即可。

## 目錄結構

```text
leoquant-daily-hub/
├── frontend/     # Lumora 風格純原生 HTML / CSS / JS 前端（零構建步驟）
│   └── assets/   # 3D 動漫 LEO 底圖、多角度轉頭圖、玻璃頭盔圖
├── backend/      # Flask API、LeoQuant 2 唯讀適配層、新聞/行情服務、定時任務
├── data/         # SQLite 資料庫與運行日誌
├── .env.example  # 環境變數範例（默認零 API Key 即開即用）
└── start.sh      # 一鍵啟動腳本
```
