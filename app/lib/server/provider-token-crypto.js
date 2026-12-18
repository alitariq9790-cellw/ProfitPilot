const encoder = new TextEncoder();
const decoder = new TextDecoder();

function keyFromHex(hex) {
  if (typeof hex !== "string" || !/^[a-f0-9]{64}$/i.test(hex)) {
    throw new Error("Token encryption key must be a 32-byte hexadecimal value.");
  }
  const bytes = new Uint8Array(hex.match(/.{2}/g).map((part) => Number.parseInt(part, 16)));
  return globalThis.crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function toHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex) {
  if (typeof hex !== "string" || hex.length % 2 !== 0 || !/^[a-f0-9]*$/i.test(hex)) {
    throw new Error("Malformed encrypted token.");
  }
  return new Uint8Array(hex.match(/.{2}/g)?.map((part) => Number.parseInt(part, 16)) || []);
}

/** Preserves the existing Ads token storage format: iv:tag:ciphertext (hex). */
export async function encryptAdsToken(value, keyHex) {
  if (typeof value !== "string") throw new TypeError("Token must be a string.");
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await keyFromHex(keyHex);
  const sealed = new Uint8Array(await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv, tagLength: 128 }, key, encoder.encode(value)
  ));
  const tag = sealed.slice(-16);
  const ciphertext = sealed.slice(0, -16);
  return [toHex(iv), toHex(tag), toHex(ciphertext)].join(":");
}

export async function decryptAdsToken(value, keyHex) {
  if (typeof value !== "string") throw new Error("Encrypted Ads token expected.");
  const parts = value.split(":");
  if (parts.length !== 3) throw new Error("Malformed encrypted Ads token.");
  const [ivHex, tagHex, ciphertextHex] = parts;
  const iv = fromHex(ivHex);
  const tag = fromHex(tagHex);
  const ciphertext = fromHex(ciphertextHex);
  if (iv.length !== 12 || tag.length !== 16) throw new Error("Malformed Ads token IV or authentication tag.");
  const sealed = new Uint8Array(ciphertext.length + tag.length);
  sealed.set(ciphertext);
  sealed.set(tag, ciphertext.length);
  const key = await keyFromHex(keyHex);
  const plaintext = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv, tagLength: 128 }, key, sealed
  );
  return decoder.decode(plaintext);
}
