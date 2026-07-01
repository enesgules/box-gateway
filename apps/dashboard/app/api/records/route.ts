import { NextResponse } from "next/server";
import { getStore } from "../../../lib/store";

export const dynamic = "force-dynamic";

export async function GET() {
  const records = await getStore().listRecords(100);
  return NextResponse.json({ records });
}
