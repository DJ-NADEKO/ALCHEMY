import { marketResponse } from "../../../lib/api";
export const GET = (request: Request) => marketResponse("health", request);
