// 面B（文の形のルール・声の見本）のサーバー保存。チャンネルごとに1組。
import { prisma } from "@/lib/prisma";
import { seedFormRules, VOICE_SLOTS, type FormRule, type VoiceSample } from "@/lib/voice-types";

const rulesKey = (channelId: string) => `form_rules_${channelId || "default"}`;
const samplesKey = (channelId: string) => `voice_samples_${channelId || "default"}`;

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const row = await prisma.appSetting.findUnique({ where: { key } });
    return row?.value ? (JSON.parse(row.value) as T) : fallback;
  } catch { return fallback; }
}
async function writeJson(key: string, value: unknown): Promise<void> {
  const v = JSON.stringify(value);
  await prisma.appSetting.upsert({ where: { key }, update: { value: v }, create: { key, value: v } });
}

export async function loadFormRules(channelId: string): Promise<FormRule[]> {
  const list = await readJson<FormRule[] | null>(rulesKey(channelId), null);
  if (!Array.isArray(list) || list.length === 0) return seedFormRules();
  return list.filter((r) => r && typeof r.rule === "string");
}
export async function saveFormRules(channelId: string, rules: FormRule[]): Promise<void> {
  await writeJson(rulesKey(channelId), rules.slice(0, 30));
}

export async function loadVoiceSamples(channelId: string): Promise<VoiceSample[]> {
  const list = await readJson<VoiceSample[]>(samplesKey(channelId), []);
  return Array.isArray(list) ? list.filter((s) => s && VOICE_SLOTS.includes(s.slot) && typeof s.text === "string" && s.text.trim()) : [];
}
export async function saveVoiceSamples(channelId: string, samples: VoiceSample[]): Promise<void> {
  // 枠ごとに1本（差し替え制）
  const bySlot = new Map<string, VoiceSample>();
  for (const s of samples) bySlot.set(s.slot, s);
  await writeJson(samplesKey(channelId), Array.from(bySlot.values()));
}
