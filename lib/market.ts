import "server-only";
import { gmo } from "./gmo";
import { persist } from "./store";
import { createMarketService } from "./market-service";
export const market = createMarketService(gmo(), persist);
