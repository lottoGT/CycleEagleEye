import { register } from 'tsx/esm/api';

// 讓 Electron 主行程可直接載入指向 .ts 原始碼的 @cgel/shared workspace
register();
await import('./main.js');
