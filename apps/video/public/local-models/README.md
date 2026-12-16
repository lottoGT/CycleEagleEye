# 本機模型覆蓋（C 方案）

這個資料夾放使用者本機下載的免費 3D 模型（`.glb`），用來覆蓋預設的程式產生（procedural）建築、地標或小動物素材。  
本資料夾除了 `.gitignore` 與本 `README.md` 之外，所有檔案都不會進 git。

## 使用方式

1. 將 `.glb` 模型放到這個資料夾（例如 `wuling-monument.glb`），檔名或 `manifest.json` 裡的 `id` 需對應 `apps/video/src/painted/assets/` 素材庫裡的 `AssetDefinition.id`。
2. 在這個資料夾建立 `manifest.json`，記錄每個本機模型的對應 id、檔名、來源網址與授權：

```json
{
  "models": [
    {
      "id": "wuling-monument",
      "file": "wuling-monument.glb",
      "sourceUrl": "https://example.com/models/wuling",
      "license": "CC0 1.0"
    }
  ]
}
```

3. 執行渲染腳本時，Node 端會讀取這個資料夾並把可用的本機模型清單以 inputProps 傳進 Remotion：
   - 找得到對應的本機 `.glb` 時，`LocalOverride` 會用 Three.js 內建的 `GLTFLoader` 載入，並自動對齊到底面中心 `(0, 0, 0)` 與該素材的目標高度 `heightM`。
   - 沒有對應的本機模型（或載入失敗）時，會自動退回專案內建的程式產生版本。

## 注意事項

- 請勿在公開分享的影片中使用含受保護商標或限制商業／再散布的模型。
- 本資料夾內的所有 `.glb` 與 `manifest.json` 已被 `.gitignore` 忽略，不會被 commit。
