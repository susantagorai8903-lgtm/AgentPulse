import { NextResponse } from "next/server";
import { fetchFeedStateFromDb } from "@/lib/dbMapper";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const data = await fetchFeedStateFromDb();
    return NextResponse.json({
      ...data,
      storage: "postgresql+pgvector",
    });
  } catch (err) {
    console.error("[GET /api/v1/feed] Error:", err);
    return NextResponse.json(
      { error: "Failed to load feed from PostgreSQL database." },
      { status: 500 }
    );
  }
}
