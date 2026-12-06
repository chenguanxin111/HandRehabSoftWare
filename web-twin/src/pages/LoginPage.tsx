/**
 * 适老化轻量登录页（预设三名康复用户：patient01 / patient02 / patient03，默认密码 123456）：
 * - 优先向云服务器 `POST /api/auth/login` 校验，断网时无缝走本地离线兜底校验；
 * - 底部提供一键填入快捷账号胶囊，方便演示与老年用户免繁琐输入。
 */

import { useState, type FormEvent } from "react";
import { Eye, EyeOff, Loader2, Lock, ShieldCheck, User } from "lucide-react";

import { loginWithBackend } from "../adapters/backendClient";
import { HandIllustration } from "../components/HandIllustration";
import {
  PRESET_ACCOUNTS,
  saveAuthSession,
  verifyOfflineAccount,
  type AuthSession,
} from "../storage/authStore";

export function LoginPage({
  onLoggedIn,
}: {
  onLoggedIn: (session: AuthSession) => void;
}) {
  const [username, setUsername] = useState("patient01");
  const [password, setPassword] = useState("");
  const [showPwd, setShowPwd] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const performLogin = async (rawUser: string, rawPwd: string) => {
    const u = rawUser.trim();
    if (!u || !rawPwd) {
      setError("请输入账号和密码");
      return;
    }
    setSubmitting(true);
    setError(null);

    const cloud = await loginWithBackend(u, rawPwd);
    if (cloud.ok) {
      const session: AuthSession = {
        token: cloud.token,
        user: cloud.user,
        loginMode: "cloud",
        loggedInAt: Date.now(),
      };
      saveAuthSession(session);
      setSubmitting(false);
      onLoggedIn(session);
      return;
    }

    if (cloud.reason === "invalid_credentials") {
      setSubmitting(false);
      setError(cloud.message);
      return;
    }

    // 离线/未连云端时兜底校验预设账号，确保单机演示永不锁死
    const offlineUser = verifyOfflineAccount(u, rawPwd);
    setSubmitting(false);
    if (!offlineUser) {
      setError("账号或密码错误，请核对后重试");
      return;
    }
    const offlineSession: AuthSession = {
      token: `offline_${offlineUser.userId}_${Date.now()}`,
      user: offlineUser,
      loginMode: "offline",
      loggedInAt: Date.now(),
    };
    saveAuthSession(offlineSession);
    onLoggedIn(offlineSession);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void performLogin(username, password);
  };

  return (
    <div className="login-page">
      <div className="login-hero">
        <div className="login-hand-badge" aria-hidden="true">
          <HandIllustration hand="right" highlightFinger={null} size={76} />
        </div>
        <h1>AI 绕指柔</h1>
        <p>居家手部数字孪生康复助手</p>
      </div>

      <form className="login-card" onSubmit={handleSubmit}>
        <h2>用户登录</h2>
        <p className="login-sub">不同账号的左右手评估、训练档案与 AI 对话独立保存</p>

        <label className="login-field">
          <span>账号</span>
          <div className="login-input-wrap">
            <User size={18} className="login-input-icon" />
            <input
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => {
                setUsername(e.target.value);
                setError(null);
              }}
              placeholder="请输入 patient01 / 02 / 03"
              disabled={submitting}
            />
          </div>
        </label>

        <label className="login-field">
          <span>密码</span>
          <div className="login-input-wrap">
            <Lock size={18} className="login-input-icon" />
            <input
              type={showPwd ? "text" : "password"}
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setError(null);
              }}
              placeholder="请输入密码"
              disabled={submitting}
            />
            <button
              type="button"
              className="login-eye-btn"
              aria-label={showPwd ? "隐藏密码" : "显示密码"}
              onClick={() => setShowPwd((v) => !v)}
            >
              {showPwd ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
        </label>

        {error && (
          <div className="login-error" role="alert">
            {error}
          </div>
        )}

        <button
          type="submit"
          className="p1-btn p1-btn-primary login-submit"
          disabled={submitting}
        >
          {submitting && <Loader2 size={18} className="p5a-spin" />}
          <span>{submitting ? "正在登录…" : "进入康复训练"}</span>
        </button>

        <div className="login-preset-box">
          <span className="login-preset-label">一键填入演示账号（默认密码 123456）</span>
          <div className="login-preset-row">
            {PRESET_ACCOUNTS.map((acc) => (
              <button
                key={acc.userId}
                type="button"
                className={`login-preset-chip ${username.trim().toLowerCase() === acc.username ? "is-active" : ""}`}
                disabled={submitting}
                onClick={() => {
                  setUsername(acc.username);
                  setPassword(acc.defaultPassword);
                  setError(null);
                }}
              >
                <strong>{acc.username}</strong>
                <span>{acc.displayName}</span>
              </button>
            ))}
          </div>
        </div>
      </form>

      <p className="login-footer-note">
        <ShieldCheck size={14} />
        本系统仅用于居家康复辅助训练，不构成医疗诊断
      </p>
    </div>
  );
}
