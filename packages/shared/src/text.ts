/**
 * UTF-8 編解碼。TextEncoder / TextDecoder 在瀏覽器與 Node 都是全域物件，
 * 但 shared 的 tsconfig 只有 ES lib，所以在這裡宣告最小的型別。
 */
declare const TextEncoder: new () => { encode(input: string): Uint8Array };
declare const TextDecoder: new (label?: string) => { decode(input: Uint8Array): string };

export const utf8Encode = (s: string): Uint8Array => new TextEncoder().encode(s);
export const utf8Decode = (b: Uint8Array): string => new TextDecoder('utf-8').decode(b);
