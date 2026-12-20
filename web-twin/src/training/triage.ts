/** Keep in sync with backend triage.py via protocol/samples/rehab-v2/risk.json. */
export function hasDiscomfort(text: string): boolean {
  const actual = text.replace(/\s+/g, "").replace(
    /(?:没有|并无|不存在|没|无|不)(?:明显|感觉|觉得|再|怎么|那么|太|一点也)?(?:疼痛|刺痛|发麻|麻木|红肿|抽筋|痉挛|疼|痛|麻|肿|不适|不舒服|累)/g, ""
  );
  return /疼|痛|发麻|麻木|麻了|麻感|麻麻|(?:手|指|腕|掌|臂|还|是|点|很|有些)麻(?!烦|醉)|抽筋|痉挛|红肿|肿胀|头晕|发晕|恶心|受不了|不舒服|不适(?:感|$|[，。！,])|太累|没力气|非常累|呼吸困难/.test(actual);
}
export const wantsPause = (text: string) =>
  /^(?:请|先)?停[吧啊下了。！!]*$|停一下|停下来|别练了|先停|暂停训练|停止训练|快停|暂停一下|^暂停[吧。！!]*$/.test(text.trim());
export const careQuestion = (text: string) => /热敷|泡手|温水|按摩|穴位|冷敷|冰敷|晨僵|僵硬/.test(text);
export const pauseReply = "请先停止练习，让手好好放松休息一下，千万别硬撑哦。如果这种不适持续、加重或反复出现，记得及时就医咨询。";
export const careReply = "如果平时没有发麻、红肿或伤口，温水轻柔放松前记得先确认水温不超过40℃；要是感觉比较迟钝，一定要请家人帮忙试温防烫伤。具体是否适合热敷或按摩，也可以顺便问问你的康复老师。";
