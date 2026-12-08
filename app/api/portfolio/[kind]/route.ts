import { portfolio } from "../../../../lib/portfolio/server";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(
  request: Request,
  ctx: { params: Promise<{ kind: string }> },
) {
  return portfolio(request, (await ctx.params).kind);
}
export const POST = GET;
