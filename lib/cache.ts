export function cache<T>(ttl: number, limit = 100) {
  type Snapshot = {
    data: T;
    fetchedAt: string;
    stale: boolean;
    source: string;
  };
  const entries = new Map<string, Snapshot>();
  const pending = new Map<string, Promise<Snapshot>>();
  return async (key: string, load: () => Promise<T>) => {
    const previous = entries.get(key);
    if (previous && Date.now() - Date.parse(previous.fetchedAt) < ttl)
      return previous;
    const running = pending.get(key);
    if (running) return running;
    const result = Promise.resolve()
      .then(load)
      .then((data) => {
        const value = {
          data,
          fetchedAt: new Date().toISOString(),
          stale: false,
          source: "GMOコイン",
        };
        entries.delete(key);
        entries.set(key, value);
        if (entries.size > limit) entries.delete(entries.keys().next().value!);
        return value;
      })
      .catch((error) => {
        if (previous) return { ...previous, stale: true };
        throw error;
      })
      .finally(() => pending.delete(key));
    pending.set(key, result);
    return result;
  };
}
