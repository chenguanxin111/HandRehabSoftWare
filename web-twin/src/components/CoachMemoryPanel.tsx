import { choices } from "../storage/coachPreferences";
import { memoryLabel, reasons, updateMemory, type CoachMemory } from "../storage/coachMemory";
import { handLabelZh } from "../training/baselineStore";
import type { TrainingHand } from "../types/protocol";
import { isOfflineOnlySession } from "../adapters/backendClient";

export function CoachMemoryPanel({ hand, memory }: {hand: TrainingHand; memory: CoachMemory}) {
  return <section className="coach-memory" aria-label="记忆设置">
    <div className="coach-memory-heading">
      <strong>{handLabelZh(hand)} · 个人记忆</strong>
      <label><input type="checkbox" checked={memory.enabled} onChange={e =>
        updateMemory(hand,e.target.checked ? "enable" : "disable")} />允许记忆</label>
    </div>
    <small>仅保存你确认的选项。关闭会清空这只手的偏好，聊天记录单独管理。不会自动增加训练量。</small>
    {memory.enabled && <>
      <label>常用时间
        <select aria-label="常用时间" value={memory.minutes ?? ""} onChange={e =>
          updateMemory(hand,{minutes:Number(e.target.value) || null,source:"settings"})}>
          <option value="">每次询问</option>
          {choices.map(n => <option key={n} value={n}>{n} 分钟</option>)}
        </select>
      </label>
      <label>偏好玩法
        <select aria-label="偏好玩法" value={memory.view ?? ""} onChange={e =>
          updateMemory(hand,{view:(e.target.value || null) as CoachMemory["view"],source:"settings"})}>
          <option value="">不指定</option><option value="guided">安静跟练</option><option value="table_tennis">掌控乒乓</option>
        </select>
      </label>
      <label>上次遇到的问题
        <select aria-label="上次遇到的问题" value={memory.reason ?? ""} onChange={e =>
          updateMemory(hand,{reason:(e.target.value || null) as CoachMemory["reason"],source:"feedback"})}>
          <option value="">不记录</option>
          {Object.entries(reasons).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      {memoryLabel(memory) && <div className="coach-memory-heading"><small>{memoryLabel(memory)}<br/>
        {memory.source === "chat" ? "对话确认" : memory.source === "feedback" ? "主动反馈" : "个人设置"}
        {memory.updatedAt > 0 && " · " + new Date(memory.updatedAt).toLocaleDateString("zh-CN")}</small>
        <button type="button" onClick={()=>updateMemory(hand,"clear")}>清除记忆</button></div>}
    </>}
    <small role="status">{isOfflineOnlySession() ? "离线账号 · 仅本机" : memory.dirty ? "本机已更新，等待云端同步" : memory.revision ? "已与云端同步" : "未保存到云端"}</small>
  </section>;
}
