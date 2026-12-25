# 隱私權政策 / Privacy Policy

最後更新 / Last updated: 2026-12-25

適用於 CycleEagleEye 的 Garmin Connect IQ 資料欄位、Karoo 3 擴充、網頁與主辦人桌面程式。
Applies to the CycleEagleEye Garmin Connect IQ data field, the Karoo 3 extension, the web app and the host's desktop app.

## 中文

**誰拿到你的資料**
CycleEagleEye 是開源、自架的軟體。開發者沒有營運任何中央伺服器，也收不到你的資料。你的資料只會送到**你所參加約騎的主辦人自己架設的伺服器**（你在車錶設定裡填的伺服器網址）。

**收集哪些資料**
只有在你輸入配對碼、加入某場約騎之後，車錶才會上傳：
- 位置（經緯度、海拔、方向）、速度、時間
- 心率、功率、踏頻（有連接感測器才有；你可以在加入時選擇不分享心率與功率給其他人）
- 你在聊天室送出的訊息與你在加入頁填的暱稱

沒有配對時，資料欄位只在車錶上顯示本機數據，不會上傳任何東西。

**用途**
這些資料只用來讓同一場約騎的車友、親友在觀戰室看到即時位置與數據、產生排名與騎乘紀錄，以及主辦人產生的紀念影片。不會用於廣告，也不含任何第三方追蹤或分析工具。觀戰室與騎乘頁的地圖由 OpenStreetMap、Cesium 等地圖服務提供，載入地圖時你的瀏覽器會直接連到這些服務。

**檢查更新（只有主辦人的 Mac 桌面程式）**
程式啟動時與每 24 小時，會向 GitHub Releases 讀取版本資訊；按下「立即更新」才下載安裝檔。不會傳送帳號、活動、車手或任何使用者資料；和一般下載一樣，GitHub 看得到你的 IP 位址與程式版本。可以在「設定」頁關閉自動檢查。

**下載影片工具（只有主辦人的 Mac 桌面程式）**
第一次啟動時（以及工具缺少或損壞時），程式會向 npm registry（registry.npmjs.org）下載產生紀念影片用的工具。不會傳送任何使用者資料；和一般下載一樣，對方看得到你的 IP 位址。

**保護機制**
- 活動結束時間一到，伺服器就停止接收位置。
- 車手可以隱藏起點、終點附近 300 公尺的軌跡，以及設定隱私區。
- 不分享心率與功率時，伺服器不會把這兩項送給其他人。

**保存與刪除**
資料存放在主辦人的電腦上，保存多久由主辦人決定。想刪除你的資料，請聯絡該場約騎的主辦人；車手也可以在騎乘頁按「退出活動」，伺服器會刪除你在這場活動的車手紀錄。

**聯絡**
對這份政策或軟體有疑問：https://github.com/lottoGT/CycleEagleEye/issues

## English

**Who receives your data**
CycleEagleEye is open-source, self-hosted software. The developer does not run any central server and never receives your data. Your data is sent only to the **server run by the host of the ride you join** (the server URL you enter in the device settings).

**What is collected**
Only after you enter a pairing code and join a ride, the device uploads:
- Position (latitude, longitude, altitude, heading), speed and time
- Heart rate, power and cadence (only if sensors are connected; you can choose not to share heart rate and power with others when joining)
- Chat messages you send and the nickname you enter on the join page

Without pairing, the data field only shows on-device data and uploads nothing.

**How it is used**
Only to show live position and metrics to riders, friends and family of the same ride, to produce rankings and ride logs, and for the recap video the host may create. It is not used for advertising, and the software contains no third-party tracking or analytics. Maps in the spectator and ride pages are loaded from map providers such as OpenStreetMap and Cesium, so your browser connects to them directly.

**Update checks (host's Mac desktop app only)**
At launch and every 24 hours, the app reads version information from GitHub Releases. The installer is downloaded only after you click "Update now". No account, ride, rider or other user data is sent; as with any download, GitHub can see your IP address and the app version. You can turn off automatic checks on the Settings page.

**Video tools download (host's Mac desktop app only)**
On first launch (and again if the tools are missing or damaged), the app downloads the tools used to make recap videos from the npm registry (registry.npmjs.org). No user data is sent; as with any download, the registry can see your IP address.

**Safeguards**
- The server stops accepting positions as soon as the ride's end time is reached.
- Riders can hide the track within 300 m of the start and finish, and set privacy zones.
- If you choose not to share heart rate and power, the server does not send them to anyone else.

**Retention and deletion**
Data is stored on the host's own computer, and the host decides how long it is kept. To have your data deleted, contact the host of that ride; riders can also tap "Leave ride" on the ride page, which deletes their rider record for that ride from the server.

**Contact**
Questions about this policy or the software: https://github.com/lottoGT/CycleEagleEye/issues
