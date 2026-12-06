"""Pre-synthesize static Bailian (longanlingxin_v3.1) coach MP3 clips into web-twin/public/audio/coach/.

Calls the live backend `/api/agent/tts` serially (with gentle pacing to respect QPS)
so every bundled offline coaching clip shares the exact same warm human voice as cloud replies.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

import httpx

REPO_ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = REPO_ROOT / "web-twin" / "public" / "audio" / "coach"
DEFAULT_TTS_URL = "http://134.175.40.66/handrehab/api/agent/tts"

CLIPS: list[tuple[str, str]] = [
    ("emergency_stop", "感觉到不舒服请马上停下来，把手自然放平休息，安全第一。"),
    ("wait_moment", "好的，您稍等。"),
    ("cmd_reset", "好的，已为您重置本轮计数，我们重新开始。"),
    ("cmd_resume", "好的，我们继续按舒适的节奏练习。"),
    ("cmd_switch_left", "好的，已为您切换到左手。"),
    ("cmd_switch_right", "好的，已为您切换到右手。"),
    ("cmd_mode_extension", "好的，已为您切换到五指伸展练习。"),
    ("cmd_mode_pinch", "好的，已为您切换到拇指对指练习。"),
    ("cmd_ghost_on", "已为您打开半透明示范手，跟着节奏来。"),
    ("cmd_ghost_off", "好的，已关闭示范手。"),
    ("cmd_flip_camera", "好的，已为您切换摄像头。"),
    ("cmd_toggle_pip", "好的，已为您调整右上角画面小窗。"),
    ("cmd_finish_report", "好的，马上为您整理本次五维康复报告。"),
    ("cmd_pause_companion", "好的，实时陪伴已暂停，需要时再点开启。"),
    ("intro_assess", "欢迎开始手部评估，请前臂轻靠桌面，慢慢握拳再完全张开，重复三次。"),
    ("intro_extension", "我们开始五指伸展训练，请放稳手腕，慢慢握紧再完全张开，不痛优先。"),
    ("intro_pinch", "现在开始拇指对指练习，用拇指依次轻触其余四指指腹，保持一秒再松开。"),
    ("encourage_almost", "很好，已经快到位了，再多伸展一点点，加油！"),
    ("warn_wrist", "手腕放稳在桌面上，尽量只用手指发力哦。"),
    ("warn_wrong_hand", "当前检测到另一只手，请换回目标手继续练习哦。"),
    ("rep_good", "做得真稳，节奏保持得很好，继续加油！"),
    ("set_great_all", "前面这组做得非常棒，五指都很均衡，继续保持这个节奏！"),
    ("set_boost_0", "前面这组做得不错，下一组请大拇指再多努努力哦！"),
    ("set_boost_1", "前面这组做得不错，下一组请食指再多努努力哦！"),
    ("set_boost_2", "前面这组做得不错，下一组请中指再多努努力哦！"),
    ("set_boost_3", "前面这组做得不错，下一组请无名指再多努努力哦！"),
    ("set_boost_4", "前面这组做得不错，下一组请小指再多努努力哦！"),
    ("pinch_wrong_1", "捏错手指啦，现在请用大拇指轻触食指哦。"),
    ("pinch_wrong_2", "捏错手指啦，现在请用大拇指轻触中指哦。"),
    ("pinch_wrong_3", "捏错手指啦，现在请用大拇指轻触无名指哦。"),
    ("pinch_wrong_4", "捏错手指啦，现在请用大拇指轻触小指哦。"),
    ("pinch_next_2", "食指完成了，接下来请用大拇指轻触中指。"),
    ("pinch_next_3", "中指完成了，接下来请用大拇指轻触无名指。"),
    ("pinch_next_4", "无名指完成了，最后请用大拇指轻触小指。"),
    ("stage_done_ext", "五指伸展已完成，做得很好！您可以保存本次记录，或者点击下方继续拇指对指练习。"),
    ("stage_done_pinch", "拇指对指已完成，真棒！您可以保存本次记录，或者点击下方继续抓取苹果游戏。"),
    ("stage_done_all", "今天的康复训练已经全部完成，做得非常棒！您可以保存查看报告，或者再继续训练一轮哦。"),
    ("orchard_intro", "欢迎来到果园丰收，请把掌心对准红苹果，握拳抓住再张开手放进果篮！"),
    ("orchard_grab", "抓住啦！现在慢慢张开手掌放进果篮。"),
    ("orchard_drop", "太棒了，稳稳落进果篮，继续摘下一颗吧！"),
]


def main() -> int:
    url = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_TTS_URL
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    total_bytes = 0

    with httpx.Client(timeout=25.0) as client:
        for idx, (clip_id, text) in enumerate(CLIPS, 1):
            out_file = OUT_DIR / f"{clip_id}.mp3"
            if out_file.exists() and out_file.stat().st_size > 1000:
                total_bytes += out_file.stat().st_size
                print(f"[{idx:02d}/{len(CLIPS)}] SKIP {clip_id}.mp3 ({out_file.stat().st_size} B)")
                continue

            for attempt in range(3):
                resp = client.post(url, json={"text": text})
                if resp.status_code == 200 and len(resp.content) > 500:
                    out_file.write_bytes(resp.content)
                    total_bytes += len(resp.content)
                    print(f"[{idx:02d}/{len(CLIPS)}] OK   {clip_id}.mp3 ({len(resp.content)} B)")
                    break
                print(f"[{idx:02d}/{len(CLIPS)}] RETRY {clip_id} status={resp.status_code} attempt={attempt + 1}")
                time.sleep(1.2)
            else:
                print(f"FAILED to synthesize {clip_id}")
                return 1
            time.sleep(0.55)

    print(f"Done: {len(CLIPS)} clips, total {total_bytes / 1024:.1f} KB in {OUT_DIR}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
