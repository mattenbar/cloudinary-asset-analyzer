/**
 * Resource Timing helpers and byte formatters.
 */

export const formatBytes = (bytes) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "Unavailable";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) {
    const kilobytes = bytes / 1024;
    return `${kilobytes >= 100 ? Math.round(kilobytes) : kilobytes.toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

export const formatSavings = (currentBytes, optimizedBytes) => {
  if (!Number.isFinite(currentBytes) || currentBytes <= 0) return "—";
  if (!Number.isFinite(optimizedBytes) || optimizedBytes <= 0) return "—";
  const delta = currentBytes - optimizedBytes;
  if (delta === 0) return "Same size";
  const percent = Math.round((delta / currentBytes) * 100);
  if (delta > 0) return `−${formatBytes(delta)} (${percent}%)`;
  return `+${formatBytes(Math.abs(delta))} (${Math.abs(percent)}%)`;
};

export const getResourceDetails = (url, performanceLike = globalThis.performance) => {
  const entries = typeof performanceLike?.getEntriesByName === "function"
    ? performanceLike.getEntriesByName(url)
    : [];
  const encodedBodySizes = entries.map((entry) => entry.encodedBodySize).filter((value) => value > 0);
  const transferSizes = entries.map((entry) => entry.transferSize).filter((value) => value > 0);
  const contentInfo = entries
    .flatMap((entry) => [...(entry.serverTiming || [])])
    .filter((timing) => timing.name === "content-info" && timing.description)
    .at(-1);
  const description = contentInfo?.description || "";
  const responseBytes = Number(description.match(/(?:^|,)bytes=(\d+)/)?.[1]) || 0;
  const hasTimingBody = encodedBodySizes.length > 0;
  const bytes = hasTimingBody ? Math.max(...encodedBodySizes) : responseBytes;
  const transferBytes = transferSizes.length ? Math.max(...transferSizes) : 0;
  const wasCached = hasTimingBody && transferBytes === 0;

  return { bytes, transferBytes, wasCached };
};

const waitForImage = (image) => new Promise((resolve) => {
  if (image.complete && image.naturalWidth > 0) {
    resolve(true);
    return;
  }
  const done = (ok) => {
    image.removeEventListener("load", onLoad);
    image.removeEventListener("error", onError);
    resolve(ok);
  };
  const onLoad = () => done(true);
  const onError = () => done(false);
  image.addEventListener("load", onLoad, { once: true });
  image.addEventListener("error", onError, { once: true });
});

/**
 * Measure delivered bytes for a public URL.
 * Prefer Resource Timing / Cloudinary content-info; fall back to CORS fetch blob size.
 * Cache stores in-flight Promises, then replaces them with resolved result objects.
 */
export const measureUrlBytes = async (url, { fetchImpl = fetch, cache = new Map() } = {}) => {
  if (!url || url.startsWith("data:")) return { bytes: 0, unavailable: true, reason: "Unsupported URL" };
  if (cache.has(url)) {
    const cached = cache.get(url);
    return typeof cached?.then === "function" ? cached : Promise.resolve(cached);
  }

  const resultPromise = (async () => {
    try {
      if (typeof document !== "undefined") {
        const image = new Image();
        image.crossOrigin = "anonymous";
        image.decoding = "async";
        image.src = url;
        const loaded = await waitForImage(image);
        if (loaded) {
          const details = getResourceDetails(url);
          if (details.bytes > 0) {
            return { bytes: details.bytes, unavailable: false, wasCached: details.wasCached };
          }
        }
      }

      const response = await fetchImpl(url, {
        method: "GET",
        mode: "cors",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer"
      });
      if (!response.ok) {
        return { bytes: 0, unavailable: true, reason: `HTTP ${response.status}` };
      }
      const blob = await response.blob();
      if (blob.size > 0) return { bytes: blob.size, unavailable: false };
      return { bytes: 0, unavailable: true, reason: "Empty response" };
    } catch {
      return { bytes: 0, unavailable: true, reason: "Blocked or unreachable" };
    }
  })();

  const tracked = resultPromise.then((result) => {
    cache.set(url, result);
    return result;
  });
  cache.set(url, tracked);
  return tracked;
};

export const measureUrlsInBatches = async (urls, {
  concurrency = 4,
  onProgress,
  fetchImpl = fetch,
  cache = new Map()
} = {}) => {
  const unique = [...new Set(urls.filter(Boolean))];
  const results = new Map();
  let completed = 0;

  for (let index = 0; index < unique.length; index += concurrency) {
    const batch = unique.slice(index, index + concurrency);
    const measured = await Promise.all(batch.map(async (url) => {
      const result = await measureUrlBytes(url, { fetchImpl, cache });
      return [url, result];
    }));
    measured.forEach(([url, result]) => {
      results.set(url, result);
      completed += 1;
      onProgress?.({ completed, total: unique.length, url, result });
    });
  }

  return results;
};
