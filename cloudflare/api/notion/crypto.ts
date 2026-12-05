import { NOTION_ERROR_CODES } from "../../../shared/notion.ts";
import { NotionError } from "./errors.ts";

/**
 * 令牌加密：AES-GCM 256（WebCrypto）。密钥是 Worker secret NOTION_TOKEN_KEY（32 字节，base64）。
 * 密文格式 `v1.<iv>.<ciphertext>`（base64url）；附加认证数据（AAD）绑定用户和用途，
 * 把别人的密文拷到自己那一行或把 access 当 refresh 用都会解密失败。
 */

const VERSION = "v1";

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const normal = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normal + "=".repeat((4 - (normal.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function importKey(rawKey: string | undefined): Promise<CryptoKey> {
  let bytes: Uint8Array<ArrayBuffer> | null = null;
  try { bytes = rawKey ? fromBase64(rawKey.trim()) : null; } catch { bytes = null; }
  if (!bytes || bytes.length !== 32) throw new NotionError(NOTION_ERROR_CODES.notConfigured, "NOTION_TOKEN_KEY must be 32 bytes, base64");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptSecret(rawKey: string | undefined, plaintext: string, aad: string): Promise<string> {
  const key = await importKey(rawKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aad) }, key, new TextEncoder().encode(plaintext));
  return `${VERSION}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(sealed))}`;
}

export async function decryptSecret(rawKey: string | undefined, payload: string, aad: string): Promise<string> {
  const key = await importKey(rawKey);
  const [version, iv, sealed] = payload.split(".");
  if (version !== VERSION || !iv || !sealed) throw new NotionError(NOTION_ERROR_CODES.notConfigured, "unreadable token payload");
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv), additionalData: new TextEncoder().encode(aad) }, key, fromBase64(sealed));
    return new TextDecoder().decode(plain);
  } catch (cause) {
    throw new NotionError(NOTION_ERROR_CODES.notConfigured, "token payload could not be decrypted", { cause });
  }
}

/** 随机 URL 安全字符串（state、PKCE verifier）。 */
export function randomToken(byteLength = 32): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

/** PKCE S256：BASE64URL(SHA-256(verifier))。 */
export async function pkceChallenge(verifier: string): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}
