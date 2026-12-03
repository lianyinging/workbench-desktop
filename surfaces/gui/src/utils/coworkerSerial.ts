/**
 * Map opc_coworker.coworker_id (auto-increment) ↔ opaque serial like CW24A7K3M9.
 *
 * Deterministic + reversible (support can decode). Not a cryptographic secret —
 * just hides sequential primary keys from the product UI.
 */

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford-ish, 32 chars
const BODY_LEN = 8;
const MASK = (1n << 40n) - 1n; // 8 × 5 bits
/** Odd multiplier so it has an inverse mod 2^40. */
const PRIME = 0x7f4a7c15n;
const PRIME_INV = 0xe29937733dn;
const XOR = 0x5a3c9e17dn;

function encodeBody(id: number): string {
  if (!Number.isFinite(id) || id <= 0 || !Number.isSafeInteger(id)) {
    throw new Error("coworkerId must be a positive safe integer");
  }
  let x = BigInt(id) & MASK;
  x = (x * PRIME) & MASK;
  x ^= XOR;
  let out = "";
  for (let i = 0; i < BODY_LEN; i++) {
    out = ALPHABET[Number(x & 31n)] + out;
    x >>= 5n;
  }
  return out;
}

function decodeBody(body: string): number {
  const raw = body.trim().toUpperCase();
  if (raw.length !== BODY_LEN) {
    throw new Error("invalid coworker serial body length");
  }
  let x = 0n;
  for (const ch of raw) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error("invalid coworker serial character");
    x = (x << 5n) | BigInt(idx);
  }
  x = (x ^ XOR) & MASK;
  x = (x * PRIME_INV) & MASK;
  const n = Number(x);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new Error("decoded coworkerId out of range");
  }
  return n;
}

/** coworkerId → CW24A7K3M9 */
export function encodeCoworkerSerial(coworkerId: number): string {
  return `CW${encodeBody(coworkerId)}`;
}

/** CW24A7K3M9 → coworkerId */
export function decodeCoworkerSerial(serial: string): number {
  const s = serial.trim().toUpperCase();
  if (!s.startsWith("CW")) {
    throw new Error("coworker serial must start with CW");
  }
  return decodeBody(s.slice(2));
}
