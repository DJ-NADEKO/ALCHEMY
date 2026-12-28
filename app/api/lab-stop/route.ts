import { admin } from "../../../lib/session";
import { executionGate } from "../../../lib/portfolio/execution-server";
import { stopRequest } from "../../../lib/portfolio/lab-relay";
export const GET = (req: Request) => stopRequest(req, admin, executionGate);
export const POST = GET;
