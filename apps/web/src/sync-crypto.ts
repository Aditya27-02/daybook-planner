import {
  PAIRING_ALPHABET,
  PAIRING_CODE_LENGTH,
  formatPairingCode,
  normalizePairingCode,
} from "@daybook/core";

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + "=".repeat(padLen));
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function generateVaultKeyBase64(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function importVaultKey(keyBase64: string): Promise<CryptoKey> {
  const raw = base64UrlToBytes(keyBase64);
  if (raw.byteLength !== 32) {
    throw new Error("Encryption key must be 32 bytes (AES-256).");
  }
  return crypto.subtle.importKey(
    "raw",
    raw,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptJson(
  key: CryptoKey,
  payload: unknown,
): Promise<{ iv: string; ciphertext: string }> {
  const ivBytes = new Uint8Array(12);
  crypto.getRandomValues(ivBytes);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: ivBytes },
    key,
    plaintext,
  );
  return {
    iv: bytesToBase64Url(ivBytes),
    ciphertext: bytesToBase64Url(new Uint8Array(encrypted)),
  };
}

export async function decryptJson<T>(
  key: CryptoKey,
  iv: string,
  ciphertext: string,
): Promise<T> {
  const ivBytes = base64UrlToBytes(iv);
  const dataBytes = base64UrlToBytes(ciphertext);
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: ivBytes },
    key,
    dataBytes,
  );
  const text = new TextDecoder().decode(decrypted);
  return JSON.parse(text) as T;
}

export async function sha256Hex(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

export function generatePairingCode(): string {
  const len = PAIRING_ALPHABET.length;
  const maxByte = 256 - (256 % len);
  let code = "";
  while (code.length < PAIRING_CODE_LENGTH) {
    const buf = new Uint8Array(16);
    crypto.getRandomValues(buf);
    for (const byte of buf) {
      if (byte >= maxByte) continue;
      code += PAIRING_ALPHABET[byte % len];
      if (code.length === PAIRING_CODE_LENGTH) break;
    }
  }
  return formatPairingCode(code);
}

const PAIRING_KDF_ITERATIONS = 310_000;

async function derivePairingKey(
  normalizedCode: string,
  salt: Uint8Array<ArrayBuffer>,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`daybook-pair:${normalizedCode}`),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations: PAIRING_KDF_ITERATIONS,
      hash: "SHA-256",
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function wrapKeyWithPairingCode(
  keyBase64: string,
  vaultId: string,
  code: string,
): Promise<{ codeHash: string; salt: string; iv: string; wrappedKey: string }> {
  const normalized = normalizePairingCode(code);
  const saltBytes = new Uint8Array(new ArrayBuffer(16));
  crypto.getRandomValues(saltBytes);
  const wrappingKey = await derivePairingKey(normalized, saltBytes);
  const { iv, ciphertext } = await encryptJson(wrappingKey, {
    vaultId,
    keyBase64,
  });
  const codeHash = await pairingCodeHash(normalized);
  return {
    codeHash,
    salt: bytesToBase64Url(saltBytes),
    iv,
    wrappedKey: ciphertext,
  };
}

/**
 * Lookup hash the server stores. It is stretched too: a fast hash here would let
 * anyone holding the database guess the code and then unwrap the vault key.
 */
export async function pairingCodeHash(code: string): Promise<string> {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(normalizePairingCode(code)),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: new TextEncoder().encode("daybook-pair-lookup-v2"),
      iterations: PAIRING_KDF_ITERATIONS,
      hash: "SHA-256",
    },
    material,
    256,
  );
  return Array.from(new Uint8Array(bits), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export async function unwrapKeyWithPairingCode(
  code: string,
  salt: string,
  iv: string,
  wrappedKey: string,
): Promise<{ vaultId: string; keyBase64: string }> {
  const normalized = normalizePairingCode(code);
  const saltBytes = base64UrlToBytes(salt);
  const wrappingKey = await derivePairingKey(normalized, saltBytes);
  const payload = await decryptJson<{ vaultId: string; keyBase64: string }>(
    wrappingKey,
    iv,
    wrappedKey,
  );
  if (!payload?.vaultId || !payload?.keyBase64) {
    throw new Error("Could not unwrap pairing key.");
  }
  return payload;
}

export async function encodeRecoveryCode(
  vaultId: string,
  keyBase64: string,
): Promise<string> {
  const check = (await sha256Hex(`daybook-rec:${vaultId}:${keyBase64}`)).slice(
    0,
    8,
  );
  return `DBK1.${vaultId}.${keyBase64}.${check}`;
}

export async function decodeRecoveryCode(
  input: string,
): Promise<{ vaultId: string; keyBase64: string }> {
  const trimmed = input.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 4 || parts[0] !== "DBK1") {
    throw new Error(
      "Recovery code format is invalid. Expected a code starting with DBK1.",
    );
  }
  const [, vaultId, keyBase64, check] = parts;
  if (!vaultId || !keyBase64 || !/^[0-9a-f]{8}$/i.test(check)) {
    throw new Error("Recovery code is incomplete or damaged.");
  }
  const expected = (
    await sha256Hex(`daybook-rec:${vaultId}:${keyBase64}`)
  ).slice(0, 8);
  if (expected.toLowerCase() !== check.toLowerCase()) {
    throw new Error("Recovery code checksum failed. Check for a typo.");
  }
  // Ensure key parses cleanly as 32 bytes
  await importVaultKey(keyBase64);
  return { vaultId, keyBase64 };
}
