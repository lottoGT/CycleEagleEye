/**
 * 瀏覽器端照片前處理：依 EXIF Orientation 轉正、縮放長邊至 RECAP_PHOTO_MAX_EDGE_PX、
 * 透過 canvas 重編碼為不含 EXIF 的 JPEG，並確保檔案不超過 RECAP_PHOTO_MAX_BYTES。
 */
import { RECAP_PHOTO_MAX_BYTES, RECAP_PHOTO_MAX_EDGE_PX } from '@cgel/shared';
import { parseExifFromJpeg, type ExifData } from './exif.js';

export interface ResizedDimensions {
  targetW: number;
  targetH: number;
  /** Orientation 5–8 會對調原本的寬與高 */
  swapped: boolean;
  scale: number;
}

export interface CanvasOrientationTransform {
  /** ctx.setTransform(a, b, c, d, e, f) */
  matrix: [number, number, number, number, number, number];
  /** drawImage 時繪製的寬高（轉正前的座標系） */
  drawW: number;
  drawH: number;
}

export interface PreparedPhoto {
  blob: Blob;
  width: number;
  height: number;
  exif: ExifData;
  /** 給前端顯示預覽用的 Object URL（需由呼叫端釋放或交給清理函式） */
  previewUrl: string;
}

const DEFAULT_JPEG_QUALITY = 0.85;
const FALLBACK_QUALITIES = [DEFAULT_JPEG_QUALITY, 0.72, 0.58, 0.45] as const;

/** 純函式：依原始像素尺寸、EXIF Orientation 與長邊上限計算輸出尺寸 */
export function computeResizedDimensions(
  width: number,
  height: number,
  orientation = 1,
  maxEdgePx = RECAP_PHOTO_MAX_EDGE_PX,
): ResizedDimensions {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('無效的圖片尺寸');
  }
  const swapped = orientation >= 5 && orientation <= 8;
  const visW = swapped ? height : width;
  const visH = swapped ? width : height;
  const longest = Math.max(visW, visH);
  const scale = longest > maxEdgePx ? maxEdgePx / longest : 1;
  return {
    targetW: Math.max(1, Math.round(visW * scale)),
    targetH: Math.max(1, Math.round(visH * scale)),
    swapped,
    scale,
  };
}

/** 純函式：計算各 EXIF Orientation 對應的 2D canvas 變換矩陣與 drawImage 尺寸 */
export function orientationTransform(
  orientation: number,
  targetW: number,
  targetH: number,
): CanvasOrientationTransform {
  switch (orientation) {
    case 2:
      return { matrix: [-1, 0, 0, 1, targetW, 0], drawW: targetW, drawH: targetH };
    case 3:
      return { matrix: [-1, 0, 0, -1, targetW, targetH], drawW: targetW, drawH: targetH };
    case 4:
      return { matrix: [1, 0, 0, -1, 0, targetH], drawW: targetW, drawH: targetH };
    case 5:
      return { matrix: [0, 1, 1, 0, 0, 0], drawW: targetH, drawH: targetW };
    case 6:
      return { matrix: [0, 1, -1, 0, targetW, 0], drawW: targetH, drawH: targetW };
    case 7:
      return { matrix: [0, -1, -1, 0, targetW, targetH], drawW: targetH, drawH: targetW };
    case 8:
      return { matrix: [0, -1, 1, 0, 0, targetH], drawW: targetH, drawH: targetW };
    default:
      return { matrix: [1, 0, 0, 1, 0, 0], drawW: targetW, drawH: targetH };
  }
}

export class InvalidPhotoFileError extends Error {
  constructor(message = '這不是有效的照片檔案，請選擇 JPEG 圖片。') {
    super(message);
    this.name = 'InvalidPhotoFileError';
  }
}

interface DecodedSource {
  width: number;
  height: number;
  /** true 代表解碼後已是未旋轉的原始像素，需要套用 exif.orientation；false 代表瀏覽器已自動轉正 */
  needsManualOrientation: boolean;
  draw: (ctx: CanvasRenderingContext2D, drawW: number, drawH: number) => void;
  close: () => void;
}

async function decodeImageSource(file: File): Promise<DecodedSource> {
  if (typeof createImageBitmap === 'function') {
    try {
      // 預設 imageOrientation 'from-image'：現代瀏覽器（Chrome 81+、Safari 13.1+、Firefox 77+）解碼時已依 EXIF 轉正。
      // 不用 'none'：規格已移除該值，部分瀏覽器把它當成 'from-image'，再手動轉一次會轉兩次。
      const bmp = await createImageBitmap(file);
      return {
        width: bmp.width,
        height: bmp.height,
        needsManualOrientation: false,
        draw: (ctx, w, h) => ctx.drawImage(bmp, 0, 0, w, h),
        close: () => bmp.close(),
      };
    } catch {
      // 某些舊瀏覽器不支援 imageOrientation 選項，退回 <img> 解碼（瀏覽器通常已套用 EXIF 方向）
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new InvalidPhotoFileError());
      el.src = url;
    });
    return {
      width: img.naturalWidth,
      height: img.naturalHeight,
      needsManualOrientation: false,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      close: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    if (err instanceof InvalidPhotoFileError) throw err;
    throw new InvalidPhotoFileError();
  }
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new InvalidPhotoFileError('無法壓縮這張照片。'));
        else resolve(blob);
      },
      'image/jpeg',
      quality,
    );
  });
}

/**
 * 讀取檔案 EXIF，縮圖並依 Orientation 轉正後轉成不含 EXIF 的 JPEG Blob。
 * 非 JPEG 或 HEIC 無法讀出 EXIF 時仍會嘗試解碼縮圖並交由使用者點地圖；完全無法解碼時拋出 InvalidPhotoFileError。
 */
export async function preparePhotoForUpload(file: File): Promise<PreparedPhoto> {
  const buffer = await file.arrayBuffer();
  const exif = parseExifFromJpeg(buffer);
  const source = await decodeImageSource(file);

  try {
    const orientation = source.needsManualOrientation ? exif.orientation : 1;
    let maxEdge = RECAP_PHOTO_MAX_EDGE_PX;

    for (let scaleStep = 0; scaleStep < 3; scaleStep++) {
      const { targetW, targetH } = computeResizedDimensions(source.width, source.height, orientation, maxEdge);
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('瀏覽器不支援畫布壓縮');

      const tf = orientationTransform(orientation, targetW, targetH);
      ctx.setTransform(...tf.matrix);
      source.draw(ctx, tf.drawW, tf.drawH);

      for (const quality of FALLBACK_QUALITIES) {
        const blob = await canvasToJpegBlob(canvas, quality);
        if (blob.size <= RECAP_PHOTO_MAX_BYTES) {
          return {
            blob,
            width: targetW,
            height: targetH,
            exif,
            previewUrl: URL.createObjectURL(blob),
          };
        }
      }
      maxEdge = Math.round(maxEdge * 0.72);
    }

    throw new Error('檔案太大，壓縮後仍超過 3 MB 上限。');
  } finally {
    source.close();
  }
}
