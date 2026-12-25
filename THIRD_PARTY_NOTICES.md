# Third-Party Notices / 第三方軟體授權聲明

本文件由 `scripts/package-mac/generate-notices.ts` 依 CycleEagleEye 0.1.0 實際打進 Mac 安裝包（`.dmg`）的檔案查證產生。
本專案自身程式碼採 MIT 授權（見 `LICENSE`），改寫自上游 `gods-eye-view` 的部分保留原 MIT 授權（見 `LICENSE.gods-eye-view`）。

## 1. 內建原生執行環境與外部工具

| 元件 | 版本 | 授權（依實際檔案查證） | 授權全文／原始位置 |
|---|---|---|---|
| Electron | 45.6.1 | MIT（Chromium 與內含第三方見另檔） | 安裝包 `Contents/Resources/licenses/LICENSE.electron` 與 `LICENSES.chromium.html`；https://github.com/electron/electron |
| OpenJDK Runtime（Homebrew，jlink 精簡模組：`java.base`） | 21.0.13.0.3 | GPL-2.0-only WITH Classpath-exception-2.0 | 安裝包 `Contents/Resources/jre/legal/java.base/`（含 ADDITIONAL_LICENSE_INFO、ASSEMBLY_EXCEPTION、LICENSE、aes.md、asm.md、c-libutl.md、cldr.md、icu.md、public_suffix.md、siphash.md、unicode.md）；https://openjdk.org |
| BRouter | 1.7.10 | MIT（已查證上游 tag `v1.7.10` `LICENSE`） | https://github.com/abrensch/brouter/blob/v1.7.10/LICENSE（brouter-all.jar 內含 META-INF/maven/com.google.protobuf/protobuf-java/pom.properties（3.12.2），上游發行壓縮檔另列 osmosis-osm-binary-0.48.3.jar；jar 與發行 zip 內未附獨立 LICENSE 檔；protobuf-java 的 BSD-3-Clause 全文見第 6 節。） |
| Remotion（`remotion`、`@remotion/renderer`） | 4.0.551 | SEE LICENSE IN LICENSE.md（Source-available 自訂授權；個人、3 人以內公司與非營利免費，4 人以上營利公司須購授權） | 下方附錄全文與安裝包 `Contents/Resources/licenses/LICENSE.remotion.md`；https://www.remotion.dev/license |
| Chrome Headless Shell（Remotion 官方建置） | 158.0.8127.2-remotion-v3 | Chromium / BSD-3-Clause 及多項第三方授權（見內附檔） | 安裝包 `Contents/Resources/video-pack/chrome-headless-shell/LICENSE.headless_shell`；https://www.remotion.dev/docs/chromium |
| libffmpeg.dylib（Electron 內附；Chrome Headless Shell 的媒體解碼程式編在它的執行檔裡） | 隨上述元件 | Chromium 的媒體解碼函式庫（LGPL 等，見兩者的授權檔）。這是 Chromium 的一部分，**和下面第 2 節的 FFmpeg 工具不是同一個東西** | 安裝包 `Contents/Resources/licenses/LICENSES.chromium.html` 與 `Contents/Resources/video-pack/chrome-headless-shell/LICENSE.headless_shell` |

## 2. FFmpeg 工具：不隨安裝包發布

產生紀念影片用的 `ffmpeg`、`ffprobe`、`libav*.dylib` 與 `remotion` 執行檔來自 npm 套件 `@remotion/compositor-darwin-arm64` 4.0.551。本專案發布的安裝包與影片製作套件**都不含**這些檔案：使用者的電腦第一次開啟 App 時，直接從 npm 官方網址下載並驗證 sha512 後使用。

- 套件頁：https://www.npmjs.com/package/@remotion/compositor-darwin-arm64
- 下載網址：https://registry.npmjs.org/@remotion/compositor-darwin-arm64/-/compositor-darwin-arm64-4.0.551.tgz
- 授權：見套件內的 `LICENSE.md`（Remotion 授權）與 FFmpeg 授權說明 https://ffmpeg.org/legal.html

## 3. 字型與靜態資源

- 經掃描 `apps/web/public`、`apps/video/public`、`assets`，本安裝包**未打包任何第三方字型檔案**（介面與紀念影片僅使用作業系統內建字型，如 `system-ui`、`-apple-system`、`PingFang TC`、`Noto Sans TC`、`ui-monospace`）。
- `apps/web/public/avatars/` 與 `assets/app-icon/` 為本專案自製素材，隨本專案採 MIT 授權。

## 4. 打包進安裝包的 npm 執行時期套件（共 74 個）

來源標記：`server`（esbuild 打包進 `Resources/server/index.mjs`）、`web`（Vite 打包進 `Resources/web`）、`video-template`（打包進 `Resources/video-pack/site`）、`video-pack-runtime`（放入 `Resources/video-pack/node_modules`）。

| 套件名稱 | 版本 | 授權（package.json） | 打包來源 | 原始位置 |
|---|---|---|---|---|
| `@babel/runtime` | 7.29.15 | MIT | video-template | https://github.com/babel/babel |
| `@cesium/core` | 0.1.1 | Apache-2.0 | web | https://github.com/CesiumGS/cesium |
| `@cesium/engine` | 26.5.0 | Apache-2.0 | web | https://github.com/CesiumGS/cesium |
| `@cesium/gltf` | 0.1.1 | Apache-2.0 | web | https://github.com/CesiumGS/cesium |
| `@cesium/wasm-splats` | 0.1.0-alpha.2 | Apache-2.0 | web | https://github.com/CesiumGS/cesium-wasm-utils |
| `@cesium/widgets` | 16.3.1 | Apache-2.0 | web | https://github.com/CesiumGS/cesium |
| `@hono/node-server` | 2.1.8 | MIT | server | https://github.com/honojs/node-server |
| `@react-three/fiber` | 9.8.2 | MIT | video-template | https://github.com/pmndrs/react-three-fiber |
| `@remotion/licensing` | 4.0.551 | MIT | video-pack-runtime | https://github.com/remotion-dev/remotion/tree/main/packages/licensing |
| `@remotion/renderer` | 4.0.551 | SEE LICENSE IN LICENSE.md | video-pack-runtime | https://github.com/remotion-dev/remotion/tree/main/packages/renderer |
| `@remotion/streaming` | 4.0.551 | MIT | video-pack-runtime | https://github.com/remotion-dev/remotion/tree/main/packages/streaming |
| `@remotion/three` | 4.0.551 | MIT | video-template | https://github.com/remotion-dev/remotion/tree/main/packages/three |
| `@spz-loader/core` | 0.3.1 | Apache-2.0 | web | https://github.com/drumath2237/spz-loader |
| `@tweenjs/tween.js` | 25.0.0 | MIT | web | https://github.com/tweenjs/tween.js |
| `@types/react-reconciler` | 0.28.9 | MIT | video-template | https://github.com/DefinitelyTyped/DefinitelyTyped |
| `@types/webxr` | 0.5.24 | MIT | video-template | https://github.com/DefinitelyTyped/DefinitelyTyped |
| `@zip.js/zip.js` | 2.25.0 | BSD-3-Clause | web | https://github.com/gildas-lormeau/zip.js |
| `autolinker` | 4.1.5 | MIT | web | https://github.com/gregjacobs/Autolinker.js |
| `base64-js` | 1.5.1 | MIT | video-template | https://github.com/beatgammit/base64-js |
| `bitmap-sdf` | 1.0.4 | MIT | web | https://github.com/dfcreative/bitmap-sdf |
| `buffer` | 6.0.3 | MIT | video-template | https://github.com/feross/buffer |
| `cesium` | 1.147.0 | Apache-2.0 | web | https://github.com/CesiumGS/cesium |
| `commander` | 2.20.3 | MIT | web | https://github.com/tj/commander.js |
| `cross-spawn` | 7.1.2 | MIT | video-pack-runtime | https://github.com/moxystudio/node-cross-spawn |
| `dompurify` | 3.5.2 | (MPL-2.0 OR Apache-2.0) | web | https://github.com/cure53/DOMPurify |
| `draco3d` | 1.5.7 | Apache-2.0 | web | https://github.com/google/draco |
| `earcut` | 3.0.2 | ISC | web | https://github.com/mapbox/earcut |
| `execa` | 5.1.1 | MIT | video-pack-runtime | https://github.com/sindresorhus/execa |
| `get-stream` | 6.0.1 | MIT | video-pack-runtime | https://github.com/sindresorhus/get-stream |
| `grapheme-splitter` | 1.0.4 | MIT | web | https://github.com/orling/grapheme-splitter |
| `hono` | 4.13.28 | MIT | server | https://github.com/honojs/hono |
| `human-signals` | 2.1.0 | Apache-2.0 | video-pack-runtime | https://github.com/ehmicky/human-signals |
| `ieee754` | 1.2.1 | BSD-3-Clause | video-template | https://github.com/feross/ieee754 |
| `is-stream` | 2.0.1 | MIT | video-pack-runtime | https://github.com/sindresorhus/is-stream |
| `isexe` | 2.0.0 | ISC | video-pack-runtime | https://github.com/isaacs/isexe |
| `its-fine` | 2.1.1 | MIT | video-template | https://github.com/pmndrs/its-fine |
| `jsep` | 1.6.0 | MIT | web | https://github.com/EricSmekens/jsep |
| `kdbush` | 4.1.0 | ISC | web | https://github.com/mourner/kdbush |
| `ktx-parse` | 2.0.0 | MIT | web | https://github.com/donmccurdy/ktx-parse |
| `leaflet` | 1.9.4 | BSD-2-Clause | web | https://github.com/Leaflet/Leaflet |
| `lerc` | 2.0.0 | Apache-2.0 | web | https://github.com/Esri/lerc |
| `long` | 5.3.2 | Apache-2.0 | web | https://github.com/dcodeIO/long.js |
| `merge-stream` | 2.0.0 | MIT | video-pack-runtime | https://github.com/grncdr/merge-stream |
| `mersenne-twister` | 1.1.0 | MIT | web | https://github.com/boo1ean/mersenne-twister |
| `meshoptimizer` | 1.3.0 | MIT | web | https://github.com/zeux/meshoptimizer |
| `mimic-fn` | 2.1.0 | MIT | video-pack-runtime | https://github.com/sindresorhus/mimic-fn |
| `nosleep.js` | 0.12.0 | MIT | web | https://github.com/richtr/NoSleep.js |
| `npm-run-path` | 4.0.1 | MIT | video-pack-runtime | https://github.com/sindresorhus/npm-run-path |
| `onetime` | 5.1.2 | MIT | video-pack-runtime | https://github.com/sindresorhus/onetime |
| `pako` | 3.0.3 | (MIT AND Zlib) | web | https://github.com/nodeca/pako |
| `path-key` | 3.1.1 | MIT | video-pack-runtime | https://github.com/sindresorhus/path-key |
| `protobufjs` | 8.8.1 | BSD-3-Clause | web | https://github.com/protobufjs/protobuf.js |
| `quickselect` | 3.0.0 | ISC | web | https://github.com/mourner/quickselect |
| `rbush` | 4.0.1 | MIT | web | https://github.com/mourner/rbush |
| `react` | 19.3.1 | MIT | web, video-template, video-pack-runtime | https://github.com/react/react |
| `react-dom` | 19.3.1 | MIT | web, video-template, video-pack-runtime | https://github.com/react/react |
| `react-use-measure` | 2.1.7 | MIT | video-template | https://github.com/pmndrs/react-use-measure |
| `remotion` | 4.0.551 | SEE LICENSE IN LICENSE.md | video-template, video-pack-runtime | https://github.com/remotion-dev/remotion/tree/main/packages/core |
| `scheduler` | 0.28.0 | MIT | web, video-template, video-pack-runtime | https://github.com/react/react |
| `shebang-command` | 2.0.0 | MIT | video-pack-runtime | https://github.com/kevva/shebang-command |
| `shebang-regex` | 3.0.0 | MIT | video-pack-runtime | https://github.com/sindresorhus/shebang-regex |
| `signal-exit` | 3.0.7 | ISC | video-pack-runtime | https://github.com/tapjs/signal-exit |
| `source-map` | 0.8.0 | BSD-3-Clause | video-pack-runtime | https://github.com/mozilla/source-map |
| `strip-final-newline` | 2.0.0 | MIT | video-pack-runtime | https://github.com/sindresorhus/strip-final-newline |
| `suspend-react` | 0.1.3 | MIT | video-template | https://github.com/pmndrs/suspend-react |
| `three` | 0.187.0 | MIT | video-template | https://github.com/mrdoob/three.js |
| `topojson-client` | 3.1.0 | ISC | web | https://github.com/topojson/topojson-client |
| `tslib` | 2.9.1 | 0BSD | web | https://github.com/Microsoft/tslib |
| `urijs` | 1.19.11 | MIT | web | https://github.com/medialize/URI.js |
| `use-sync-external-store` | 1.7.0 | MIT | video-template | https://github.com/react/react |
| `which` | 2.0.2 | ISC | video-pack-runtime | https://github.com/isaacs/node-which |
| `ws` | 8.23.0 | MIT | server, video-pack-runtime | https://github.com/websockets/ws |
| `zod` | 4.6.7 | MIT | server | https://github.com/colinhacks/zod |
| `zustand` | 5.1.0 | MIT | video-template | https://github.com/pmndrs/zustand |

## 5. CesiumJS 內含第三方程式庫（摘自 `node_modules/cesium/ThirdParty.json`，共 23 項）

CesiumJS 完整授權全文見安裝包 `Contents/Resources/licenses/LICENSE.cesium.md`（或 `node_modules/cesium/LICENSE.md`）。

| 名稱 | 版本 | 授權 | 來源／備註 |
|---|---|---|---|
| @tweenjs/tween.js | 25.0.0 | MIT | https://www.npmjs.com/package/@tweenjs/tween.js |
| @zip.js/zip.js | 2.24.0 | BSD-3-Clause | https://www.npmjs.com/package/@zip.js/zip.js |
| autolinker | 4.1.5 | MIT | https://www.npmjs.com/package/autolinker |
| basis_universal | 1.15 | Apache-2.0 | https://github.com/BinomialLLC/basis_universal |
| bitmap-sdf | 1.0.4 | MIT | https://www.npmjs.com/package/bitmap-sdf |
| dompurify | 3.4.17 | Apache-2.0 | https://www.npmjs.com/package/dompurify；dompurify is available as both MPL-2.0 OR Apache-2.0 |
| draco3d | 1.5.7 | Apache-2.0 | https://www.npmjs.com/package/draco3d |
| earcut | 3.0.2 | ISC | https://www.npmjs.com/package/earcut |
| grapheme-splitter | 1.0.4 | MIT | https://www.npmjs.com/package/grapheme-splitter |
| jsep | 1.6.0 | MIT | https://www.npmjs.com/package/jsep |
| kdbush | 4.1.0 | ISC | https://www.npmjs.com/package/kdbush |
| Knockout | 3.5.1 | MIT | https://knockoutjs.com/ |
| Knockout ES5 plugin | 0.4.6 | MIT | https://github.com/SteveSanderson/knockout-es5 |
| ktx-parse | 2.0.0 | MIT | https://www.npmjs.com/package/ktx-parse |
| lerc | 2.0.0 | Apache-2.0 | https://www.npmjs.com/package/lerc |
| mersenne-twister | 1.1.0 | MIT | https://www.npmjs.com/package/mersenne-twister |
| meshoptimizer | 1.3.0 | MIT | https://www.npmjs.com/package/meshoptimizer |
| nosleep.js | 0.12.0 | MIT | https://www.npmjs.com/package/nosleep.js |
| pako | 3.0.3 | MIT | https://www.npmjs.com/package/pako；pako is MIT, and its dependency zlib is attributed separately |
| protobufjs | 8.8.1 | BSD-3-Clause | https://www.npmjs.com/package/protobufjs |
| rbush | 4.0.1 | MIT | https://www.npmjs.com/package/rbush |
| topojson-client | 3.1.0 | ISC | https://www.npmjs.com/package/topojson-client |
| urijs | 1.19.11 | MIT | https://www.npmjs.com/package/urijs |

## 6. 授權全文附錄

### Electron (45.6.1) — MIT

```text
Copyright (c) Electron contributors
Copyright (c) 2013-2020 GitHub Inc.

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### protobuf-java 3.12.2（BRouter 的 brouter-all.jar 內含）— BSD-3-Clause

來源：https://raw.githubusercontent.com/protocolbuffers/protobuf/v3.12.2/LICENSE

```text
Copyright 2008 Google Inc.  All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

    * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
    * Neither the name of Google Inc. nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

Code generated by the Protocol Buffer compiler is owned by the owner
of the input file used when generating it.  This code is not
standalone and requires a support library to be linked with it.  This
support library is itself covered by the above license.
```

### Remotion (4.0.551) — SEE LICENSE IN LICENSE.md

```text
# Remotion License

In Remotion 5.0, the license will slightly change. [View the changes here](https://github.com/remotion-dev/remotion/pull/3750).

---

Depending on the type of your legal entity, you are granted permission to use Remotion for your project. Individuals and small companies are allowed to use Remotion to create videos for free (even commercial), while a company license is required for for-profit organizations of a certain size. This two-tier system was designed to ensure funding for this project while still allowing the source code to be available and the program to be free for most. Read below for the exact terms of use.

- [Free License](#free-license)
- [Company License](#company-license)

## Free License

Copyright © 2026 [Remotion](https://www.remotion.dev)

### Eligibility

You are eligible to use Remotion for free if you are:

- an individual
- a for-profit organization with up to 3 employees
- a non-profit or not-for-profit organization
- evaluating whether Remotion is a good fit, and are not yet using it in a commercial way

### Allowed use cases

Permission is hereby granted, free of charge, to any person eligible for the "Free License", to use the software non-commercially or commercially for the purpose of creating videos and images and to modify the software to their own liking, for the purpose of fulfilling their custom use case or to contribute bug fixes or improvements back to Remotion.

### Disallowed use cases

It is not allowed to copy or modify Remotion code for the purpose of selling, renting, licensing, relicensing, or sublicensing your own derivate of Remotion.

### Warranty notice

The software is provided "as is", without warranty of any kind, express or implied, including but not limited to the warranties of merchantability, fitness for a particular purpose, and non-infringement. In no event shall the author or copyright holders be liable for any claim, damages or other liability, whether in an action of contract, tort or otherwise, arising from, out of or in connection with the software or the use or other dealings in the software.

### Support

Support is provided on a best-we-can-do basis via GitHub Issues and Discord.

## Company License

You are required to obtain a Company License to use Remotion if you are not within the group of entities eligible for a Free License. This license will enable you to use Remotion for the allowed use cases specified in the Free License, and give you access to prioritized support (read the [Support Policy](https://www.remotion.dev/docs/support)).

Visit [remotion.dev](https://www.remotion.dev/docs/license/pricing) for pricing and to buy a license.

### FAQs

Are you not sure whether you need a Company License because of an edge case? Here are some [frequently asked questions](https://www.remotion.dev/docs/license/faq).
```

### 各 npm 套件授權原文位置

上述 74 個執行時期 npm 套件之完整授權原文皆隨 Mac 安裝包一併產生並附錄於 `Contents/Resources/licenses/THIRD_PARTY_NOTICES.md`（打包指令傳入 `--include-npm-texts`），亦可透過第 4 節所列各套件原始位置或本機 `node_modules/<套件>/LICENSE*` 查閱。
