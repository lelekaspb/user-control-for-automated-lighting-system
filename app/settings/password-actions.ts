"use server";

import { timingSafeEqual } from "node:crypto";
import { headers } from "next/headers";
import {
  clearLoginFailures, createSession, getDeviceKey, isLoginBlocked,
  recordLoginFailure, requireCommandAccess,
} from "@/lib/auth";
import { authenticateDevice } from "@/lib/device-auth";
import { publishMqttCommand } from "@/lib/mqtt-command";
import { createPasswordChangePayload, PASSWORD_CHANGE_TOPIC } from "@/lib/password-change";

export async function changeAccessPassword(current: string, next: string, confirmation: string) {
  const denied = await requireCommandAccess();
  if (denied) return denied;
  if (typeof current !== "string" || typeof next !== "string" || typeof confirmation !== "string" ||
      current.includes("\0") || next.includes("\0") ||
      Buffer.byteLength(current) < 8 || Buffer.byteLength(current) > 64 ||
      Buffer.byteLength(next) < 8 || Buffer.byteLength(next) > 64) {
    return { ok: false, error: "Passwords must be 8–64 characters. Some characters, such as accented letters and emoji, count as more than one." };
  }
  if (next !== confirmation) return { ok: false, error: "The new passwords do not match." };
  if (current === next) return { ok: false, error: "Choose a different new password." };
  if (!/^(mqtts|wss):\/\//i.test(process.env.MQTT_URL ?? "")) {
    return { ok: false, error: "A secure connection to the device service is required. Contact your system administrator." };
  }

  const client = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() || "local";
  if (isLoginBlocked(client)) return { ok: false, error: "Too many failed attempts. Try again in 15 minutes." };

  let currentKey: Buffer | null;
  try {
    currentKey = await authenticateDevice(current);
  } catch {
    console.error("[auth] Could not verify current access password");
    return { ok: false, error: "Could not reach the device. Your password has not been changed." };
  }
  if (!currentKey) {
    recordLoginFailure(client);
    return { ok: false, error: "The current password is incorrect." };
  }
  clearLoginFailures(client);
  try {
    try {
      const sessionKey = await getDeviceKey();
      const matches = sessionKey.length === currentKey.length && timingSafeEqual(sessionKey, currentKey);
      sessionKey.fill(0);
      if (!matches) {
        return { ok: false, error: "Your session is out of date. Log in again before changing your password." };
      }
    } catch {
      return { ok: false, error: "Your session is unavailable. Log in again before changing your password." };
    }

    const uncertain = "The change could not be confirmed. Your password may have changed; try logging in with the new password, then the old one if needed.";
    try {
      const payload = createPasswordChangePayload(next, currentKey);
      await publishMqttCommand(PASSWORD_CHANGE_TOPIC, payload, false, { connectTimeout: 10000, reconnectPeriod: 0 });
      for (let attempt = 0; attempt < 5; attempt++) {
        if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 750));
        const newKey = await authenticateDevice(next);
        if (newKey) {
          try {
            await createSession(newKey);
          } catch {
            console.error("[auth] Could not update session after password change");
            return { ok: false, error: "Your password changed, but your session could not be updated. Log in with your new password." };
          } finally {
            newKey.fill(0);
          }
          return { ok: true };
        }
      }
      return { ok: false, error: uncertain };
    } catch {
      console.error("[auth] Password change could not be confirmed");
      return { ok: false, error: uncertain };
    }
  } finally {
    currentKey.fill(0);
  }
}
