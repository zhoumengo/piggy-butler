import type { SafeStorage } from "electron";
import type { AiProfile } from "../../shared/types";

export type CryptoAdapter = Pick<SafeStorage, "isEncryptionAvailable" | "encryptString" | "decryptString">;

export function maskApiKey(key: string): string {
  if (!key) return "";
  const prefix = key.startsWith("sk-") ? "sk-" : "";
  const suffix = key.length - prefix.length > 4 ? key.slice(-4) : "";
  return prefix + "****" + suffix;
}

export class SecretStore {
  constructor(private readonly crypto: CryptoAdapter = (require("electron") as typeof import("electron")).safeStorage) {}

  private requireEncryption(): void {
    if (!this.crypto.isEncryptionAvailable()) throw new Error("系统密钥加密服务不可用");
  }

  encrypt(key: string): string {
    if (!key) return "";
    this.requireEncryption();
    try { return this.crypto.encryptString(key).toString("base64"); }
    catch { throw new Error("系统无法加密 API Key，请检查系统密钥服务"); }
  }

  decrypt(encoded: string): string {
    if (!encoded) return "";
    this.requireEncryption();
    try { return this.crypto.decryptString(Buffer.from(encoded, "base64")); }
    catch { throw new Error("无法解密已保存的 API Key，请在设置中重新填写"); }
  }

  maskSecret(encoded: string): string {
    // A key protected by another OS account can still be listed, replaced or cleared.
    try { return maskApiKey(this.decrypt(encoded)); }
    catch { return "****"; }
  }

  describe(encoded: string): Pick<AiProfile, "hasApiKey" | "apiKeyMask"> {
    return { hasApiKey: Boolean(encoded), apiKeyMask: this.maskSecret(encoded) };
  }
}
