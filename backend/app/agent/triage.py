"""Deterministic checks shared by plan generation, chat and duplex speech."""
import re

_NEGATED = re.compile(
    r"(?:没有|并无|不存在|没|无|不)(?:明显|感觉|觉得|再|怎么|那么|太|一点也)?"
    r"(?:疼痛|刺痛|发麻|麻木|红肿|抽筋|痉挛|疼|痛|麻|肿|不适|不舒服|累)"
)
_DANGER = re.compile(
    r"疼|痛|发麻|麻木|麻了|麻感|麻麻|(?:手|指|腕|掌|臂|还|是|点|很|有些)麻(?!烦|醉)|"
    r"抽筋|痉挛|红肿|肿胀|头晕|发晕|恶心|受不了|不舒服|不适(?:感|$|[，。！,])|太累|没力气|非常累|呼吸困难"
)
ACTIVITY_LIMIT = re.compile(r"术后|骨折|禁止|不能弯|不能伸|医嘱|限制活动")
STOP = re.compile(r"^(?:请|先)?停[吧啊下了。！!]*$|停一下|停下来|别练了|先停|暂停训练|停止训练|快停|暂停一下|^暂停[吧。！!]*$")
CARE = re.compile(r"热敷|泡手|温水|按摩|穴位|冷敷|冰敷|晨僵|僵硬")
PAUSE_REPLY = "请先停止练习，让手好好放松休息一下，千万别硬撑哦。如果这种不适持续、加重或反复出现，记得及时就医咨询。"
CARE_REPLY = "如果平时没有发麻、红肿或伤口，温水轻柔放松前记得先确认水温不超过40℃；要是感觉比较迟钝，一定要请家人帮忙试温防烫伤。具体是否适合热敷或按摩，也可以顺便问问你的康复老师。"


def has_pain_or_spasm_signal(text: str) -> bool:
    return bool(_DANGER.search(_NEGATED.sub("", re.sub(r"\s+", "", text or ""))))


def has_observation(assessment) -> bool:
    if not assessment:
        return False
    sources = assessment.dataHonesty.sourcesUsed
    return bool(sources) and set(sources) <= {"vision_front", "vision_rear"} and any(assessment.fingerRom)


def limits(text: str) -> tuple[int | None, int | None]:
    """Explicit single-finger restriction and a time budget, not a prescribed dose."""
    finger = re.search(r"(?:只(?:能|想|要)?|单独|仅)(?:练习?|训练)?(?:左手|右手)?(拇指|食指|中指|无名指|小指)", text)
    minutes = re.search(r"(?<![\d一二两三四五六七八九十])(\d{1,3}|[一二三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])\s*分钟", text)
    value = None
    if minutes:
        raw = minutes[1].replace("两", "二").translate(str.maketrans("一二三四五六七八九", "123456789"))
        left, sep, right = raw.partition("十")
        value = int(left or 1) * 10 + int(right or 0) if sep else int(raw)
    return (("拇指", "食指", "中指", "无名指", "小指").index(finger[1]) if finger else None, value)
