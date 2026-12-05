/**
 * LAN QR Pairing Modal.
 * Fetches `GET /api/pairing/info` and renders a scannable QR code so the
 * Android capture device can connect to the same WebSocket room over LAN.
 */

import { useCallback, useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Copy, Check, RefreshCw, X, Wifi } from "lucide-react";

import type { PairingInfo } from "../types/protocol";

export interface PairingModalProps {
  open: boolean;
  currentRoomId: string;
  onClose: () => void;
  onSelectRoom: (roomId: string) => void;
}

export function PairingModal({
  open,
  currentRoomId,
  onClose,
  onSelectRoom,
}: PairingModalProps) {
  const [info, setInfo] = useState<PairingInfo | null>(null);
  const [customRoom, setCustomRoom] = useState(currentRoomId);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const fetchPairing = useCallback(async (roomParam?: string) => {
    setLoading(true);
    setError(null);
    try {
      const query = roomParam
        ? `?roomId=${encodeURIComponent(roomParam)}`
        : "";
      const resp = await fetch(`./api/pairing/info${query}`);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as PairingInfo;
      setInfo(data);
      setCustomRoom(data.roomId);
    } catch (err) {
      setError(
        err instanceof Error
          ? `无法连接后端配对服务 (${err.message})，请确认 FastAPI 已启动。`
          : "无法连接后端配对服务。"
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void fetchPairing(currentRoomId);
    }
  }, [open, currentRoomId, fetchPairing]);

  if (!open) return null;

  const handleCopy = async () => {
    if (!info) return;
    try {
      await navigator.clipboard.writeText(info.wsDeviceUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const handleApplyRoom = () => {
    const trimmed = customRoom.trim();
    if (!trimmed) return;
    onSelectRoom(trimmed);
    void fetchPairing(trimmed);
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="局域网扫码配对"
    >
      <div className="modal-card">
        <div className="modal-header">
          <div className="modal-title-group">
            <Wifi size={18} className="accent-teal" />
            <h3>多端局域网配对二维码</h3>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            <X size={18} />
          </button>
        </div>

        <p className="modal-subtitle">
          手机端打开 AI 绕指柔扫码，或使用 CLI 模拟发包器连接到同一房间号即可实时同步 3D 虚拟手。
        </p>

        <div className="room-input-row">
          <input
            type="text"
            className="text-input"
            value={customRoom}
            onChange={(e) => setCustomRoom(e.target.value)}
            placeholder="例如 DEMO 或 ROOM-4821"
          />
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleApplyRoom}
            disabled={loading}
          >
            切换房间
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void fetchPairing()}
            disabled={loading}
            title="生成新随机房间号"
          >
            <RefreshCw size={15} />
          </button>
        </div>

        {error && <div className="alert-warn">{error}</div>}

        {info && (
          <div className="pairing-body">
            <div className="qr-frame">
              <QRCodeSVG
                value={info.qrPayload}
                size={188}
                level="M"
                bgColor="#ffffff"
                fgColor="#0f172a"
              />
            </div>

            <div className="pairing-meta">
              <div className="meta-row">
                <span className="meta-label">当前房间</span>
                <strong className="mono-badge">{info.roomId}</strong>
              </div>
              <div className="meta-row">
                <span className="meta-label">采集端推流</span>
                <code className="url-code">{info.wsDeviceUrl}</code>
              </div>
              <div className="meta-row">
                <span className="meta-label">展示端订阅</span>
                <code className="url-code">{info.wsViewerUrl}</code>
              </div>
              <div className="pairing-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void handleCopy()}
                >
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  {copied ? "已复制推流地址" : "复制推流 URL"}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    onSelectRoom(info.roomId);
                    onClose();
                  }}
                >
                  订阅此房间
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
