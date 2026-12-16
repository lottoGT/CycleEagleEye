/**
 * Remotion 進入點：apps/server 的影片產生器用 @remotion/bundler 打包這個檔案。
 * 授權：Remotion 不是 OSI 開源授權。個人、3 人以內的公司、非營利組織可以免費使用；
 * 4 人以上的公司要自行取得 Remotion Company License（https://remotion.dev/license）。
 */
import { registerRoot } from 'remotion';
import { RemotionRoot } from './Root.js';

registerRoot(RemotionRoot);
