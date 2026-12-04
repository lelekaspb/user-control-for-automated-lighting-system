import { createCipheriv, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

export const PASSWORD_CHANGE_TOPIC = "esp32/auth/change";

export function createPasswordChangePayload(password: string, currentKey: Buffer): string {
  const salt = randomBytes(16);
  const newKey = pbkdf2Sync(password, salt, 10000, 32, "sha256");
  const nonce = randomBytes(12);
  const wrappingKey = createHmac("sha256", currentKey).update(`${PASSWORD_CHANGE_TOPIC}|key`).digest();
  const cipher = createCipheriv("aes-256-gcm", wrappingKey, nonce);
  cipher.setAAD(Buffer.from(PASSWORD_CHANGE_TOPIC));
  const plaintext = Buffer.concat([salt, newKey]);
  try {
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([nonce, encrypted, cipher.getAuthTag()]).toString("base64");
  } finally {
    newKey.fill(0);
    plaintext.fill(0);
    wrappingKey.fill(0);
  }
}
