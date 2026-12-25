from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"

# 支援環境變數 DATA_DIR，若目錄唯讀自動降級至 /tmp/leoquant_data
_env_data_dir = os.environ.get("DATA_DIR", "").strip()
DATA_DIR = Path(_env_data_dir).expanduser() if _env_data_dir else (BASE_DIR / "data")
try:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    _probe = DATA_DIR / ".write_probe"
    _probe.write_text("ok", encoding="utf-8")
    _probe.unlink(missing_ok=True)
except Exception:
    DATA_DIR = Path("/tmp/leoquant_data")
    DATA_DIR.mkdir(parents=True, exist_ok=True)

LOGS_DIR = DATA_DIR / "logs"
DB_PATH = DATA_DIR / "leoquant_hub.db"
LOGS_DIR.mkdir(parents=True, exist_ok=True)

# 簡單 .env 載入（零外部依賴）
_env_file = BASE_DIR / ".env"
if _env_file.exists():
    for raw_line in _env_file.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))

# 本機可選唯讀策略目錄（雲端無此目錄時自動切換至脫敏快照模式）
_default_leo_dir = Path("/Users/leo/Downloads/闲杂/goog 金融")
_env_leo_dir = os.environ.get("LEOQUANT_DIR", "").strip()
LEOQUANT_DIR = Path(_env_leo_dir).expanduser() if _env_leo_dir else _default_leo_dir
CLOUD_SNAPSHOT_PATH = Path(__file__).resolve().parent / "cloud_snapshot.json"
IS_LOCAL_ENGINE_AVAILABLE = (LEOQUANT_DIR / "leo_quant_2.py").exists()

# 預設綁定 0.0.0.0 以便雲端容器／手機／外網訪問
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8880"))
DAILY_RUN_TIME = os.environ.get("DAILY_RUN_TIME", "08:00")  # 本地時間 HH:MM
NEWS_REFRESH_MINUTES = int(os.environ.get("NEWS_REFRESH_MINUTES", "30"))
ENABLE_SCHEDULER = os.environ.get("ENABLE_SCHEDULER", "1").lower() not in {"0", "false", "no"}

# 粵語科技主題標籤（對應 quant_config.SECULAR_TECH_CFG["core_themes"]）
TECH_THEME_LABELS = {
    "ai_compute_gpu": "AI 算力與 GPU",
    "foundry_equipment": "晶圓與半導體設備",
    "ai_memory": "HBM 存儲芯片",
    "ai_cloud_platform": "雲端運算平台",
    "ai_software_saas": "AI 軟件與 SaaS",
    "tech_hardware_network": "網絡與科技硬件",
    "digital_media": "數碼媒體與平台",
    "etf_overlay": "ETF 趨勢 / 避險",
    "tech": "科技核心",
}

# 財經新聞主題標籤（粵語）
NEWS_THEME_LABELS = {
    "macro": "宏觀與央行",
    "ai_tech": "AI 與科技",
    "earnings": "業績與異動",
    "commodities": "黃金美債大宗",
    "sentiment": "市場情緒主線",
}

# OpenD 風格多市場新聞分區標籤（粵語）
NEWS_MARKET_LABELS = {
    "us_semi": "美股與半導體",
    "hk": "港股",
    "kr": "韓股",
    "global": "全球宏觀",
    "cn_a": "A股精選",
}

# HK$50,000 / HK$15,000 策略實時調倉錢包設定
WALLET_INITIAL_CAPITAL_HKD = 50000.0
WALLET_STRATEGY_ALLOC_HKD = 15000.0
DEFAULT_OWNED_OUTFIT_ID = "suit_real_charcoal"

# 核心大盤與三引擎基準標的
CORE_BENCHMARKS = [
    {"ticker": "^NDX", "label": "納指 100", "group": "index", "note": "科技大盤核心"},
    {"ticker": "^GSPC", "label": "標普 500", "group": "index", "note": "美股大市基準"},
    {"ticker": "^DJI", "label": "道瓊斯指數", "group": "index", "note": "藍籌工業基準"},
    {"ticker": "^VIX", "label": "VIX 恐慌指數", "group": "risk", "note": "波動率情緒指標"},
    {"ticker": "QQQ", "label": "QQQ ETF", "group": "engine2", "note": "引擎二·趨勢核心"},
    {"ticker": "SPY", "label": "SPY ETF", "group": "benchmark", "note": "大盤總回報參考"},
    {"ticker": "GLD", "label": "GLD 黃金", "group": "engine3", "note": "引擎三·避險壓艙"},
    {"ticker": "TLT", "label": "TLT 長債", "group": "engine3", "note": "引擎三·20年美債"},
    {"ticker": "IEF", "label": "IEF 中債", "group": "engine3", "note": "引擎三·7-10年美債"},
]

# LeoQuant 2 默認參數（與原版 CFG 同步，只讀展示及安全覆寫白名單）
DEFAULT_QUANT_PARAMS = {
    "w_tech": 0.45,
    "w_qqq": 0.55,
    "w_safe": 1.10,
    "top_n": 8,
    "max_gross": 2.00,
    "de_hard_veto_gate": 0.35,
    "qqq_ma_win": 150,
}

# 中文公司名 -> 美股代碼映射（用於新聞關聯標的提取）
CN_TICKER_ALIASES = {
    "英偉達": "NVDA", "英伟达": "NVDA", "輝達": "NVDA", "辉达": "NVDA",
    "蘋果": "AAPL", "苹果": "AAPL",
    "微軟": "MSFT", "微软": "MSFT",
    "亞馬遜": "AMZN", "亚马逊": "AMZN",
    "谷歌": "GOOGL", "Alphabet": "GOOGL",
    "特斯拉": "TSLA",
    "博通": "AVGO",
    "超威": "AMD", "超微": "AMD",
    "台積電": "TSM", "台积电": "TSM",
    "阿斯麥": "ASML", "阿斯麦": "ASML",
    "美光": "MU",
    "高通": "QCOM",
    "英特爾": "INTC", "英特尔": "INTC",
    "甲骨文": "ORCL",
    "賽富時": "CRM", "赛富时": "CRM",
    "思科": "CSCO",
    "奧多比": "ADBE", "奥多比": "ADBE",
    "奈飛": "NFLX", "奈飞": "NFLX", "網飛": "NFLX",
    "應用材料": "AMAT", "应用材料": "AMAT",
    "泛林": "LRCX",
    "科磊": "KLAC",
    "派拓網絡": "PANW", "派拓": "PANW",
    "飛塔": "FTNT", "飞塔": "FTNT",
    "納指": "QQQ", "纳指": "QQQ", "納斯達克": "QQQ", "纳斯达克": "QQQ",
    "標普": "SPY", "标普": "SPY",
    "黃金": "GLD", "黄金": "GLD", "金價": "GLD", "金价": "GLD",
    "美債": "TLT", "美债": "TLT", "國債": "IEF", "国债": "IEF",
    "超微半導體": "AMD", "美光科技": "MU", "阿斯麥爾": "ASML",
    "騰訊": "0700.HK", "腾讯": "0700.HK",
    "阿里巴巴": "9988.HK", "阿里": "9988.HK",
    "美團": "3690.HK", "美团": "3690.HK",
    "小米": "1810.HK",
    "中芯國際": "0981.HK", "中芯国际": "0981.HK", "中芯": "0981.HK",
    "港交所": "0388.HK",
    "比亞迪": "1211.HK", "比亚迪": "1211.HK",
    "三星": "005930.KS", "Samsung": "005930.KS",
    "海力士": "000660.KS", "SK海力士": "000660.KS", "Hynix": "000660.KS",
}
