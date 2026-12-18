const PREFIX = "enc:v1:";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function hexToBytes(hex) {
  if (typeof hex !== "string" || hex.length % 2 !== 0 || !/^[a-f0-9]*$/i.test(hex)) {
    throw new Error("Invalid hexadecimal value.");
  }
  return Uint8Array.from(hex.match(/.{2}/g) || [], (byte) => Number.parseInt(byte, 16));
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function getAesKey(secret) {
  if (typeof secret !== "string" || !/^[a-f0-9]{64}$/i.test(secret)) {
    throw new Error("APP_ENCRYPTION_KEY must be a 32-byte hexadecimal value.");
  }
  return globalThis.crypto.subtle.importKey(
    "raw",
    hexToBytes(secret),
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Encrypts a token using Web Crypto AES-256-GCM.
 * Output intentionally preserves the existing enc:v1 storage format:
 * enc:v1:<12-byte-IV-hex>:<16-byte-auth-tag-hex>:<ciphertext-hex>
 */
export async function encryptSecret(value, secret) {
  if (typeof value !== "string") throw new TypeError("Secret value must be a string.");
  if (value.startsWith(PREFIX)) return value;

  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await getAesKey(secret);
  const sealed = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      { name: "AES-GCM", iv, tagLength: 128 },
      key,
      encoder.encode(value)
    )
  );

  const tag = sealed.slice(sealed.length - 16);
  const ciphertext = sealed.slice(0, sealed.length - 16);
  return `${PREFIX}${bytesToHex(iv)}:${bytesToHex(tag)}:${bytesToHex(ciphertext)}`;
}

/**
 * Decrypts both existing Node-crypto enc:v1 values and values written by
 * encryptSecret. Web Crypto uses the same AES-GCM algorithm and tag format.
 */
export async function decryptSecret(value, secret) {
  if (typeof value !== "string" || !value.startsWith(PREFIX)) {
    throw new Error("Encrypted enc:v1 secret expected.");
  }

  const parts = value.split(":");
  if (parts.length !== 5) throw new Error("Malformed encrypted secret.");

  const [, version, ivHex, tagHex, ciphertextHex] = parts;
  if (version !== "v1") throw new Error("Unsupported encrypted secret version.");

  const iv = hexToBytes(ivHex);
  const tag = hexToBytes(tagHex);
  const ciphertext = hexToBytes(ciphertextHex);
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error("Malformed AES-GCM IV or authentication tag.");
  }

  const sealed = new Uint8Array(ciphertext.length + tag.length);
  sealed.set(ciphertext, 0);
  sealed.set(tag, ciphertext.length);

  const key = await getAesKey(secret);
  const plaintext = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv, tagLength: 128 },
    key,
    sealed
  );
  return decoder.decode(plaintext);
}
