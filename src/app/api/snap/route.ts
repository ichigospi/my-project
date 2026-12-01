import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { SNAP_NAME_KEY, isDateKey, parseAmount, type SnapDay } from "@/lib/snap";

const MAX_AMOUNT = Number.MAX_SAFE_INTEGER; // 約9000兆円

function toDay(row: { date: string; today: bigint; month: bigint; total: bigint }): SnapDay {
  return { date: row.date, today: Number(row.today), month: Number(row.month), total: Number(row.total) };
}

function toBigInt(value: unknown, field: string): bigint {
  const n = parseAmount(value);
  if (!Number.isFinite(n)) throw new Error(`${field} は数値で入力してください`);
  if (n > MAX_AMOUNT) throw new Error(`${field} が大きすぎます`);
  return BigInt(n);
}

async function getName(): Promise<string> {
  const row = await prisma.appSetting.findUnique({ where: { key: SNAP_NAME_KEY } });
  return row?.value ?? "";
}

// 表示名と全記録（日付の降順）
export async function GET() {
  try {
    const [name, rows] = await Promise.all([
      getName(),
      prisma.salesSnap.findMany({ orderBy: { date: "desc" } }),
    ]);
    return NextResponse.json({ name, days: rows.map(toDay) });
  } catch (e) {
    console.error("GET /api/snap error:", e);
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// 1日分を保存（同じ日付があれば上書き）
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    if (!isDateKey(body.date)) {
      return NextResponse.json({ error: "date は YYYY-MM-DD で指定してください" }, { status: 400 });
    }
    let data: { today: bigint; month: bigint; total: bigint };
    try {
      data = {
        today: toBigInt(body.today ?? 0, "今日の売上"),
        month: toBigInt(body.month ?? 0, "総売上"),
        total: toBigInt(body.total ?? 0, "累計売上"),
      };
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
    }

    const row = await prisma.salesSnap.upsert({
      where: { date: body.date },
      create: { date: body.date, ...data },
      update: data,
    });
    return NextResponse.json(toDay(row));
  } catch (e) {
    console.error("POST /api/snap error:", e);
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// 表示名を保存
export async function PUT(request: NextRequest) {
  try {
    const body = await request.json();
    if (typeof body.name !== "string") {
      return NextResponse.json({ error: "name は文字列で指定してください" }, { status: 400 });
    }
    const name = body.name.trim().slice(0, 40);
    await prisma.appSetting.upsert({
      where: { key: SNAP_NAME_KEY },
      create: { key: SNAP_NAME_KEY, value: name },
      update: { value: name },
    });
    return NextResponse.json({ name });
  } catch (e) {
    console.error("PUT /api/snap error:", e);
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// 1日分を削除
export async function DELETE(request: NextRequest) {
  try {
    const { date } = await request.json();
    if (!isDateKey(date)) {
      return NextResponse.json({ error: "date は YYYY-MM-DD で指定してください" }, { status: 400 });
    }
    await prisma.salesSnap.deleteMany({ where: { date } });
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("DELETE /api/snap error:", e);
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
