// 用專案裡的 Electron 把 icon.svg 畫成 1024×1024 透明背景 PNG（不需要另外安裝 ImageMagick 等工具）。
//   npx electron assets/app-icon/render-png.cjs <icon.svg> <輸出.png>
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const [svgPath, outPath] = process.argv.slice(-2).map((p) => path.resolve(p));
// 不要寫進使用者的 ~/Library/Application Support/Electron
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-icon-electron-')));
app.disableHardwareAcceleration();
app.dock?.hide();

app.whenReady().then(async () => {
  const svg = fs.readFileSync(svgPath, 'utf8');
  const win = new BrowserWindow({
    width: 1024,
    height: 1024,
    show: false,
    frame: false,
    transparent: true,
    useContentSize: true,
    webPreferences: { offscreen: true, javascript: false },
  });
  win.webContents.setZoomFactor(1);
  const html = `<!doctype html><html><head><style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block;width:1024px;height:1024px}</style></head><body>${svg.replace(/<\?xml[^>]*>/, '')}</body></html>`;
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  await new Promise((r) => setTimeout(r, 300));
  let image = await win.webContents.capturePage();
  const { width } = image.getSize();
  if (width !== 1024) image = image.resize({ width: 1024, height: 1024, quality: 'best' });
  fs.writeFileSync(outPath, image.toPNG());
  console.log(`已寫入 ${outPath}（${image.getSize().width}×${image.getSize().height}）`);
  app.exit(0);
});
