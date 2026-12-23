import { readImage } from "./platform";

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  avif: "image/avif",
  ico: "image/x-icon",
};

// Keep recent pictures in memory so typing does not reload them. Older ones
// are released, otherwise a long session would slowly use more memory.
const MAX_CACHED = 60;
const cache = new Map<string, string>();

export function cachedImage(path: string): string | undefined {
  return cache.get(path);
}

export async function loadImage(path: string): Promise<string | null> {
  const existing = cache.get(path);
  if (existing) return existing;
  const bytes = await readImage(path);
  if (!bytes) return null;
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  const address = URL.createObjectURL(
    new Blob([bytes], { type: TYPES[extension] ?? "" }),
  );
  cache.set(path, address);
  if (cache.size > MAX_CACHED) {
    const [oldest, oldAddress] = cache.entries().next().value!;
    cache.delete(oldest);
    URL.revokeObjectURL(oldAddress);
  }
  return address;
}

/** Pictures may have been edited elsewhere, so forget them on refresh. */
export function forgetImages() {
  for (const address of cache.values()) URL.revokeObjectURL(address);
  cache.clear();
}
