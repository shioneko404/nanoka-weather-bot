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

- **特權 Intent**：要開「**Server Members Intent**」（記錄成員加入、改暱稱、身分組變動）；要用聊天功能再加開 Message Content Intent。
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

## 聊天（選用）

填了 Gemini API 金鑰，奈葉香就能在你指定的伺服器聊天：有人 @奈葉香 或回覆她的訊息時，她會參考頻道最近的對話（6 小時內、最多 15 則），用原作的個性回話。

- 人設在 `chat/persona.md`；白名單外、今天額滿、忙不過來時的固定台詞在 `chat/lines.json`。想改口吻直接改這兩個檔。
- 角色只聊故事裡的事：回覆裡出現「伺服器」「機器人」「程式」「AI」這類幕後的詞時，會請模型改寫一次，改不掉就把那幾句拿掉（清單在 `lib/witchChat.js` 的 `META_RE`）。
- 金鑰到 [Google AI Studio](https://aistudio.google.com/apikey) 申請，填在 `.env` 的 `GEMINI_CHAT_API_KEY`（其他選項看 `.env.example`）。預設模型 `gemini-3.5-flash-lite`，2026 年 12 月實測一則大約 0.001 美元。
- 只在 `WITCH_CHAT_GUILDS` 列出的伺服器聊天，每個伺服器每天最多 `WITCH_CHAT_DAILY_CAP` 句（預設 100）。其他伺服器 @她只會回一句「這裡沒開放」，不會呼叫 AI、不會花錢。
- 要到 Developer Portal → Bot 打開 **Message Content Intent**（沒填金鑰就不需要）。
- 同時架好幾隻魔女、想讓她們共用每日上限和白名單，就填 `WITCH_CHAT_REDIS_URL`。白名單會改存在 Redis 的 `wc:guilds`，可以用 [典獄長](https://github.com/shioneko404/warden-guide-bot) 的 `/聊天開關` 管理。
- **劇透模式**：預設只知道官方公開的五個魔法（諾亞、亞里沙、雪莉、漢娜、梅露露），其他人的魔法會裝作不知道或帶過。`WITCH_CHAT_SPOILER_GUILDS` 列出的伺服器（或填 `all`）、`WITCH_CHAT_SPOILER_CHANNELS` 列出的頻道會知道全部人的魔法；有填 Redis 時改用典獄長的 `/劇透模式` 切換，可以整個伺服器開，也可以只開某些頻道（討論串跟著上層頻道；選分類的話，底下的頻道都算）。人設裡以 `[劇透]` 開頭的行只在劇透模式出現、`[不劇透]` 開頭的只在一般模式出現。
- **個別伺服器的上限**：有填 Redis 時，可以用典獄長的 `/聊天上限` 替某個伺服器另外設定每天幾句（存在 `wc:caps`），馬上生效；沒設定的伺服器用 `WITCH_CHAT_DAILY_CAP`。
- **分段補充**：預設每天的句數一次給完。`WITCH_CHAT_RESETS` 設成 1 以上的話，每天的句數會平均分成（次數＋1）段（例如每天 200 句、補 3 次 → 每段 50 句），一段用完後過 `WITCH_CHAT_RESET_HOURS` 小時（預設 3）才補下一段，最後一段用完就等隔天（台灣時間 0 點換日）。用完時魔女會說幾點再來（台詞在 `chat/lines.json` 的 `capReachedSoon`，`{time}` 會換成時間）。有填 Redis 時，可以用典獄長的 `/聊天上限`「分段重置」替個別伺服器另外設定（存在 `wc:refill`）。
- **魔女化**：人設裡有 `【魔女化的導火線】` 的魔女，在每個伺服器有一個魔女化數值，大家說的話一起累積（模型回話時順便評這句話踩到她導火線的程度，沒人刺激時慢慢退）。超過門檻就魔女化：改用 `【魔女化之後】` 的樣子說話，並把說了最後那句話的人禁言 1 分鐘（機器人要有「禁言成員（Timeout Members）」權限；管理員和伺服器擁有者禁言不了）。`chat/config.json` 設了 `"healer": true` 的魔女（梅露露）會在 1～2 分鐘後出來治好她；梅露露不在那個伺服器的話，10 分鐘後自己恢復。魔女之間的通知要靠 Redis（`WITCH_CHAT_REDIS_URL`）。
- 聊天內容會送到 Google Gemini。用免費方案的話，Google 可能拿這些內容改進產品，記得在你的隱私權政策寫清楚。

## 授權

MIT
