import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';

/** 所有 REST 錯誤都用 ApiError 格式：{ error: { code, message, details? } } */
export function apiError(
  c: Context,
  status: ContentfulStatusCode,
  code: string,
  message: string,
  details?: unknown,
) {
  return c.json({ error: { code, message, ...(details === undefined ? {} : { details }) } }, status);
}

/** 解析並驗證 JSON body；失敗時回傳已組好的 400 回應 */
export async function readJson<T extends z.ZodType>(
  c: Context,
  schema: T,
): Promise<{ ok: true; data: z.infer<T> } | { ok: false; response: Response }> {
  let raw: unknown;
  try {
    // 空 body 視為 {}，讓全部欄位都有預設值的請求可以不帶 body
    const text = await c.req.text();
    raw = text.trim() === '' ? {} : JSON.parse(text);
  } catch {
    return { ok: false, response: apiError(c, 400, 'bad_request', 'body 必須是 JSON') };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, response: apiError(c, 400, 'bad_request', '欄位格式錯誤', parsed.error.issues) };
  }
  return { ok: true, data: parsed.data };
}

/** Authorization: Bearer <token> */
export function bearerToken(c: Context): string | null {
  const h = c.req.header('authorization');
  const m = h?.match(/^Bearer\s+(\S+)$/i);
  return m?.[1] ?? null;
}

/** 路徑參數。路徑字串來自 API 的函式（型別是 string），Hono 推不出參數名稱，所以在這裡收斂型別 */
export function pathParam(c: Context, name: string): string {
  return c.req.param(name) ?? '';
}
