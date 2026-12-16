export const CACHE_WARMING_MODES = ["off", "streaming", "idle"] as const;
export type CacheWarmingMode = typeof CACHE_WARMING_MODES[number];
