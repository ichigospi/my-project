import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-helpers";
import { loadFormRules, saveFormRules, loadVoiceSamples, saveVoiceSamples } from "@/lib/voice-store";
import { seedFormRules, VOICE_SLOTS, type FormRule, type VoiceSample } from "@/lib/voice-types";

// 面B（文の形のルール・声の見本）
// GET ?channelId= → { rules, samples }
// POST { channelId, action: "saveRules", rules } / { action: "resetRules" } / { action: "adoptSample", sample } / { action: "removeSample", slot }
export async function GET(request: NextRequest) {
  try {
    const auth = await requireAuth();
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const channelId = request.nextUrl.searchParams.get("channelId") || "";
    const [rules, samples] = await Promise.all([loadFormRules(channelId), loadVoiceSamples(channelId)]);
    return NextResponse.json({ rules, samples });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireAuth("admin");
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const body = await request.json();
    const channelId = String(body.channelId || "");
    const action = String(body.action || "");
    if (action === "saveRules") {
      const rules = (Array.isArray(body.rules) ? body.rules : []) as FormRule[];
      const clean = rules.filter((r) => r && typeof r.rule === "string" && r.rule.trim()).map((r, i) => ({
        id: String(r.id || `fr${i + 1}`), no: Number(r.no) || i + 1, rule: String(r.rule).trim(), bad: String(r.bad || "").trim(), good: String(r.good || "").trim(), enabled: r.enabled !== false,
      }));
      await saveFormRules(channelId, clean);
      return NextResponse.json({ ok: true, rules: clean });
    }
    if (action === "resetRules") {
      const rules = seedFormRules();
      await saveFormRules(channelId, rules);
      return NextResponse.json({ ok: true, rules });
    }
    if (action === "adoptSample") {
      const s = body.sample as VoiceSample;
      if (!s || !VOICE_SLOTS.includes(s.slot) || !String(s.text || "").trim()) return NextResponse.json({ error: "sample が不正です" }, { status: 400 });
      const samples = (await loadVoiceSamples(channelId)).filter((x) => x.slot !== s.slot);
      samples.push({ slot: s.slot, text: String(s.text).trim().slice(0, 1200), projectId: s.projectId, projectTitle: s.projectTitle, adoptedAt: new Date().toISOString() });
      await saveVoiceSamples(channelId, samples);
      return NextResponse.json({ ok: true, samples });
    }
    if (action === "removeSample") {
      const slot = String(body.slot || "");
      const samples = (await loadVoiceSamples(channelId)).filter((x) => x.slot !== slot);
      await saveVoiceSamples(channelId, samples);
      return NextResponse.json({ ok: true, samples });
    }
    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
