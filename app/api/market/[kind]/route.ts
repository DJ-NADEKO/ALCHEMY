import { marketResponse } from "../../../../lib/api";
export async function GET(
  request: Request,
  context: { params: Promise<{ kind: string }> },
) {
  return marketResponse((await context.params).kind, request);
}
