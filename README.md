# 🌤️ 黑部奈葉香（天氣預報＆成員紀錄機器人）

> 粉絲自製，與《魔法少女ノ魔女裁判》官方無關；角色圖片版權屬於原作，這裡不附頭像。其他魔女在 [witch-bots](https://github.com/shioneko404/witch-bots)。

「看得見過去，也預報得了未來。」每天發布台灣各縣市的天氣預報、颱風警報，也會記錄成員的加入時間、暱稱和身分組變動，方便管理員查詢。

## 怎麼運作（台灣時間）

- 每天 06:00 發今日天氣、21:00 發明日天氣。
- 每天 05:45 檢查颱風警報，有警報就發布。
- 天氣資料來自[中央氣象署開放資料平台](https://opendata.cwa.gov.tw/)。

## 指令

| 指令 | 誰能用 | 說明 |
|---|---|---|
| `/nanoka-setup weather 頻道 [颱風警報標註全體]` | 管理伺服器 | 設定天氣預報發在哪（颱風警報要不要 @everyone，預設不要） |
| `/nanoka-setup off` / `status` | 管理伺服器 | 停止發布／查看設定 |
| `/nanoka-lookup 成員id` | 管理伺服器 | 查成員的加入時間、暱稱和身分組變動紀錄（已離開的人也查得到） |
| `/nanoka-weather-test [日期]` | 管理伺服器 | 立刻在天氣頻道發一次預報 |

## 架設

照 [共通架設教學](https://github.com/shioneko404/witch-bots#共通架設教學nodejs-的機器人) 做，這隻要注意：

- **特權 Intent**：要開「**Server Members Intent**」（記錄成員加入、改暱稱、身分組變動）。
- **邀請權限數字**：`150528`（看頻道、發訊息、嵌入連結、提及所有人）
- `.env` 除了 `DISCORD_TOKEN`、`CLIENT_ID`，還要填 **`CWA_API_KEY`**：
  到[中央氣象署開放資料平台](https://opendata.cwa.gov.tw/)免費註冊會員，登入後到「會員中心」→「授權碼認證」取得授權碼。

## 設定檔

`config.json`：

- `regions`：預報要分哪些區、每區有哪些縣市。
- `todayForecastCronTime`、`tomorrowForecastCronTime`、`typhoonCheckCronTime`：發布時間（cron 格式）。
- `forecastTitle`、`typhoonTitle`、顏色等。
- `weatherChannelId` 是舊版的單一伺服器設定，不用填，現在用 `/nanoka-setup` 設定。

## 隱私

成員的加入時間、暱稱和身分組變動紀錄存在 `data/history.json`，只有管理員能用 `/nanoka-lookup` 查。這是你伺服器成員的資料，請妥善保管，不要公開。

## 授權

MIT
