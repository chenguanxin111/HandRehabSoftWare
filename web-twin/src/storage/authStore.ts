/**
 * 轻量多用户登录与存储隔离（patient01 / patient02 / patient03，默认密码 123456）：
 * - 登录态持久化到 `localStorage`，支持云端验证与离线兜底验证；
 * - 提供 `scopedStorageKey(baseKey)` 为不同患者的档案、基线、处方与 AI 对话做严格分仓隔离。
 */

const AUTH_SESSION_KEY = "handrehab2027.auth.v1";
const LEGACY_MIGRATED_KEY = "handrehab2027.legacy_migrated_p01.v1";

const LEGACY_KEYS_TO_PATIENT01: readonly string[] = [
  "handrehab.m3.reports",
  "handrehab.m3.prescription",
  "handrehab.m3.prescription.left",
  "handrehab.m3.prescription.right",
  "handrehab.m2.baseline",
  "handrehab.m2.baseline.left",
  "handrehab.m2.baseline.right",
  "handrehab.m2.practice_done",
  "handrehab.m3.active_hand",
  "handrehab2027.chat_threads.v1",
  "handrehab2027.chat_active.v1",
];

export interface AuthUserProfile {
  userId: string;
  username: string;
  displayName: string;
  role: "patient" | "reviewer" | "demo_reviewer";
}

export interface AuthSession {
  token: string;
  user: AuthUserProfile;
  loginMode: "cloud" | "offline";
  loggedInAt: number;
}

export interface PresetAccount {
  userId: string;
  username: string;
  displayName: string;
  defaultPassword: string;
}

export const PRESET_ACCOUNTS: readonly PresetAccount[] = [
  {
    userId: "patient01",
    username: "patient01",
    displayName: "康复用户 01",
    defaultPassword: "123456",
  },
  {
    userId: "patient02",
    username: "patient02",
    displayName: "康复用户 02",
    defaultPassword: "123456",
  },
  {
    userId: "patient03",
    username: "patient03",
    displayName: "康复用户 03",
    defaultPassword: "123456",
  },
];

export function loadAuthSession(): AuthSession | null {
  try {
    const raw = window.localStorage.getItem(AUTH_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthSession>;
    if (!parsed?.user?.userId || typeof parsed.token !== "string") return null;
    return parsed as AuthSession;
  } catch {
    return null;
  }
}

export function saveAuthSession(session: AuthSession): void {
  try {
    window.localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
  } catch {
    // ignore storage errors
  }
}

export function clearAuthSession(): void {
  try {
    window.localStorage.removeItem(AUTH_SESSION_KEY);
  } catch {
    // ignore storage errors
  }
}

/** 返回当前登录用户的 userId；未登录或单测环境回落 `default_user`。 */
export function getActiveUserId(): string {
  return loadAuthSession()?.user.userId ?? "default_user";
}

/** 按当前登录用户隔离本地存储键（单测未登录时保持原键兼容旧用例）。 */
export function scopedStorageKey(baseKey: string): string {
  const uid = getActiveUserId();
  if (!uid || uid === "default_user") return baseKey;
  return `${baseKey}.u_${uid}`;
}

/**
 * 将引入登录前的单机历史康复数据（档案、左右手基线、采纳处方、AI 对话）
 * 一次性幂等迁移至 `patient01` 分仓下，不覆盖已有新记录，也不污染 patient02/03。
 */
export function migrateLegacyDataToPatient01(): boolean {
  try {
    const ls = window.localStorage;
    if (ls.getItem(LEGACY_MIGRATED_KEY) === "1") return false;
    let moved = false;
    for (const baseKey of LEGACY_KEYS_TO_PATIENT01) {
      const legacyVal = ls.getItem(baseKey);
      if (legacyVal === null) continue;
      const targetKey = `${baseKey}.u_patient01`;
      const existingTarget = ls.getItem(targetKey);
      if (existingTarget === null) {
        ls.setItem(targetKey, legacyVal);
        moved = true;
      } else if (
        baseKey === "handrehab.m3.reports" ||
        baseKey === "handrehab2027.chat_threads.v1"
      ) {
        // 数组类数据按主键去重合并，保留旧数据同时不丢 patient01 刚产生的新数据
        try {
          const oldArr = JSON.parse(legacyVal) as Array<Record<string, unknown>>;
          const newArr = JSON.parse(existingTarget) as Array<Record<string, unknown>>;
          if (Array.isArray(oldArr) && Array.isArray(newArr)) {
            const idField = baseKey === "handrehab.m3.reports" ? "sessionId" : "id";
            const seen = new Set(newArr.map((x) => String(x[idField] ?? "")));
            const merged = [
              ...newArr,
              ...oldArr.filter((x) => !seen.has(String(x[idField] ?? ""))),
            ];
            ls.setItem(targetKey, JSON.stringify(merged));
            moved = true;
          }
        } catch {
          // ignore malformed json
        }
      }
    }
    ls.setItem(LEGACY_MIGRATED_KEY, "1");
    return moved;
  } catch {
    return false;
  }
}

/** 无网/后端不可达时的本地预设账号校验（patient01/02/03，密码 123456）。 */
export function verifyOfflineAccount(
  username: string,
  password: string
): AuthUserProfile | null {
  const uname = username.trim().toLowerCase();
  const match = PRESET_ACCOUNTS.find(
    (item) => item.username.toLowerCase() === uname && item.defaultPassword === password
  );
  if (!match) return null;
  return {
    userId: match.userId,
    username: match.username,
    displayName: match.displayName,
    role: "patient",
  };
}

// In-flight work belongs to one login, even when the same user signs in again.
export function captureLogin() {
  const initial = loadAuthSession();
  return () => {
    const current = loadAuthSession();
    return current?.user.userId === initial?.user.userId &&
      current?.token === initial?.token && current?.loginMode === initial?.loginMode &&
      current?.loggedInAt === initial?.loggedInAt;
  };
}
