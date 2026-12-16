# Poly Haven 本機素材目錄（CC0）

這個資料夾用來存放寫實黃昏風紀念片（`realistic3d-prototype`）所需的 [Poly Haven](https://polyhaven.com) CC0 素材（HDRI、地形與柏油貼圖、樹木與灌木 GLTF 模型），以及自動產生的 `manifest.json`。

所有下載檔案都已由 `.gitignore` 忽略，**不會進 git**。

## 下載方式

在 repo 根目錄執行：

```bash
npm run fetch:polyhaven -w @cgel/video
```

或直接執行：

```bash
npx tsx apps/video/scripts/fetch-polyhaven.ts
```

- 預設解析度為 1k–2k，總大小控制在 300 MB 內（目前約 80 MB）。
- 若未執行下載，模板會自動退回程式產生的純色／程序化貼圖與幾何版本，不會中斷或報錯。
- 所有素材授權皆為 **CC0 1.0 Public Domain**；你也可以到 [polyhaven.com](https://polyhaven.com) 尋找更多素材替換。
