/**
 * Page scanner: URL validation, Jina Reader fetch, media asset extraction.
 */

import { classifyAssetUrl, detectCloudinaryClientSideHelper, hasCloudinaryDeliveryPath } from "./detect.js";
import { analyzeAsset } from "./recommendations.js";
import { summarizeTransforms, tryParseCloudinaryUrl } from "./parse-url.js";

export const DOMAIN_READER_ORIGIN = "https://r.jina.ai/";

export const SAMPLE_SCAN_PAGES = [
  {
    label: "Cloudinary image optimization",
    url: "https://cloudinary.com/documentation/image_optimization"
  },
  {
    label: "Cloudinary responsive images",
    url: "https://cloudinary.com/documentation/responsive_images"
  },
  {
    label: "Cloudinary homepage",
    url: "https://cloudinary.com/"
  }
];

const LAZY_ATTRS = [
  "src",
  "data-src",
  "data-lazy-src",
  "data-original",
  "data-srcset",
  "srcset",
  "poster",
  "data-poster"
];

const isPrivateIpv4Parts = (ipv4) =>
  ipv4[0] === 0
  || ipv4[0] === 10
  || ipv4[0] === 127
  || (ipv4[0] === 169 && ipv4[1] === 254)
  || (ipv4[0] === 172 && ipv4[1] >= 16 && ipv4[1] <= 31)
  || (ipv4[0] === 192 && ipv4[1] === 168);

const parseIpv4Hostname = (hostname) => {
  const ipv4 = hostname.split(".").map(Number);
  if (ipv4.length !== 4 || ipv4.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return ipv4;
};

const parseIpv4MappedIpv6 = (hostname) => {
  const dotted = hostname.match(/^::ffff:((?:\d{1,3}\.){3}\d{1,3})$/i);
  if (dotted) return parseIpv4Hostname(dotted[1]);
  const hex = hostname.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (!hex) return null;
  const high = Number.parseInt(hex[1], 16);
  const low = Number.parseInt(hex[2], 16);
  if (!Number.isInteger(high) || !Number.isInteger(low)) return null;
  return [(high >> 8) & 255, high & 255, (low >> 8) & 255, low & 255];
};

export const isPrivatePageHostname = (rawHostname) => {
  const hostname = rawHostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal")) return true;
  if (hostname === "::1") return true;
  const mappedIpv4 = parseIpv4MappedIpv6(hostname);
  if (mappedIpv4) return isPrivateIpv4Parts(mappedIpv4);
  if (hostname.includes(":")) {
    if (/^f[cd][0-9a-f]{2}:/i.test(hostname) || /^fe80:/i.test(hostname)) return true;
  }
  const ipv4 = parseIpv4Hostname(hostname);
  if (!ipv4) return false;
  return isPrivateIpv4Parts(ipv4);
};

export const normalizePageUrl = (rawValue) => {
  const trimmed = rawValue.trim();
  if (!trimmed) throw new Error("Enter the public webpage URL you want to scan.");
  const withProtocol = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let pageUrl;
  try {
    pageUrl = new URL(withProtocol);
  } catch {
    throw new Error("Enter a complete webpage URL, such as https://www.example.com/page.");
  }
  if (!/^https?:$/.test(pageUrl.protocol)) throw new Error("Only public HTTP or HTTPS webpages can be scanned.");
  if (pageUrl.username || pageUrl.password) throw new Error("URLs containing usernames or passwords are not accepted.");
  if (isPrivatePageHostname(pageUrl.hostname)) throw new Error("Private and local network addresses cannot be scanned.");
  pageUrl.hash = "";
  return pageUrl;
};

export const getCanonicalPageUrl = (readerData, fallbackUrl) => {
  const canonicalCandidates = [
    ...Object.keys(readerData?.external?.canonical || {}),
    readerData?.metadata?.["og:url"]
  ].filter(Boolean);

  for (const candidate of canonicalCandidates) {
    try {
      return normalizePageUrl(candidate);
    } catch {
      // Ignore missing, malformed, or non-public canonical metadata.
    }
  }
  return fallbackUrl;
};

export const fetchReaderData = async (pageUrl, { metadataOnly = false, signal, fetchImpl = fetch } = {}) => {
  const response = await fetchImpl(`${DOMAIN_READER_ORIGIN}${pageUrl.href}`, {
    headers: metadataOnly
      ? {
          Accept: "application/json",
          "X-No-Cache": "true",
          "X-Engine": "curl",
          "X-Respond-Timing": "html",
          "X-Timeout": "8"
        }
      : {
          Accept: "application/json",
          "X-No-Cache": "true",
          "X-Engine": "browser",
          "X-Respond-Timing": "network-idle",
          "X-Respond-With": "markdown+frontmatter",
          "X-With-Images-Summary": "all",
          "X-Timeout": "20"
        },
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal
  });

  if (!response.ok) {
    const error = response.status === 429
      ? new Error("The page reader rate limit was reached. Wait a minute and try again.")
      : new Error(`The page reader returned HTTP ${response.status}. This page may block automated access.`);
    error.status = response.status;
    throw error;
  }

  const payload = await response.json();
  if (!payload?.data) throw new Error("The page reader returned an incomplete browser snapshot.");
  return payload.data;
};

export const fetchReaderHtml = async (pageUrl, { signal, fetchImpl = fetch } = {}) => {
  const response = await fetchImpl(`${DOMAIN_READER_ORIGIN}${pageUrl.href}`, {
    headers: {
      Accept: "application/json",
      "X-No-Cache": "true",
      "X-Engine": "curl",
      "X-Respond-With": "html",
      "X-Timeout": "8"
    },
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal
  });
  if (!response.ok) {
    const error = new Error(`The HTML pass returned HTTP ${response.status}, so HTML extraction may be incomplete.`);
    error.status = response.status;
    throw error;
  }
  const payload = await response.json();
  return payload?.data?.html || payload?.data?.content || "";
};

export const stripMarkdownUrlDelimiter = (candidate) => {
  let parenthesisDepth = 0;
  for (let index = 0; index < candidate.length; index += 1) {
    if (candidate[index] === "(") parenthesisDepth += 1;
    else if (candidate[index] === ")") {
      if (parenthesisDepth === 0) return candidate.slice(0, index);
      parenthesisDepth -= 1;
    }
  }
  return candidate;
};

export const normalizeScrapedAssetUrl = (rawUrl, pageUrl) => {
  try {
    const url = new URL(rawUrl, pageUrl);
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
};

export const extractSrcsetUrls = (srcset) => {
  if (!srcset) return [];
  const urls = [];
  const seen = new Set();
  const push = (url) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    urls.push(url);
  };
  // Common srcset: url 1x, url 2x OR url 360w
  const parts = srcset.split(",");
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    push(trimmed.split(/\s+/)[0]);
  }
  const matcher = /((?:https?:)?\/\/\S+?)(?=\s+\d+(?:\.\d+)?[wx](?:\s*,|$))/gi;
  let match;
  while ((match = matcher.exec(srcset))) push(match[1]);
  return urls;
};

const collectCssUrls = (cssText) => {
  const urls = [];
  const matcher = /url\(\s*['"]?([^'")]+)['"]?\s*\)/gi;
  let match;
  while ((match = matcher.exec(cssText || ""))) {
    const candidate = match[1].trim();
    if (candidate && !candidate.startsWith("data:")) urls.push(candidate);
  }
  return urls;
};

const looksLikeMediaUrl = (href) => {
  if (!href || href.startsWith("data:")) return true;
  if (hasCloudinaryDeliveryPath(href)) return true;
  return /\.(avif|gif|jpe?g|png|svg|webp|bmp|ico|mp4|webm|ogg|mov|m4v)(?:$|\?)/i.test(href);
};

const guessMediaType = (url, hint = "image") => {
  if (hint === "video") return "video";
  if (/\.(mp4|webm|ogg|mov|m4v)(?:$|\?)/i.test(url)) return "video";
  if (/\/video\//.test(url)) return "video";
  return "image";
};

const addCandidate = (map, rawUrl, pageUrl, meta) => {
  const normalized = normalizeScrapedAssetUrl(rawUrl, pageUrl);
  if (!normalized) return;
  if (/^javascript:/i.test(normalized)) return;
  if (!map.has(normalized)) {
    map.set(normalized, {
      url: normalized,
      mediaType: guessMediaType(normalized, meta.mediaType),
      source: meta.source,
      pageIndex: meta.pageIndex
    });
  }
};

export const extractMediaAssetsFromHtml = (html, pageUrl) => {
  const assets = new Map();
  if (!html) return assets;

  if (typeof DOMParser === "undefined") {
    // Node / fallback: regex pull of likely URLs
    const candidates = html.match(/(?:https?:)?\/\/[^\s<>"'`\\]+/gi) || [];
    candidates.forEach((candidate, pageIndex) => {
      const cleaned = stripMarkdownUrlDelimiter(candidate).replace(/[\]}>.,;]+$/g, "");
      const absolute = cleaned.startsWith("//") ? `https:${cleaned}` : cleaned;
      if (looksLikeMediaUrl(absolute) || hasCloudinaryDeliveryPath(absolute)) {
        addCandidate(assets, absolute, pageUrl, { mediaType: "image", source: "text", pageIndex });
      }
    });
    return assets;
  }

  const doc = new DOMParser().parseFromString(html, "text/html");
  let pageIndex = 0;

  doc.querySelectorAll("img").forEach((image) => {
    const sources = [
      ...LAZY_ATTRS.flatMap((attr) => {
        const value = image.getAttribute(attr);
        if (!value) return [];
        if (attr.includes("srcset")) return extractSrcsetUrls(value);
        return [value];
      }),
      ...[...(image.closest("picture")?.querySelectorAll("source") || [])].flatMap((source) => [
        ...extractSrcsetUrls(source.getAttribute("srcset") || ""),
        source.getAttribute("src"),
        source.getAttribute("data-src")
      ].filter(Boolean))
    ];
    sources.forEach((source) => {
      addCandidate(assets, source, pageUrl, { mediaType: "image", source: "img", pageIndex });
      pageIndex += 1;
    });
  });

  doc.querySelectorAll("video").forEach((video) => {
    const sources = [
      video.getAttribute("src"),
      video.getAttribute("data-src"),
      video.getAttribute("poster"),
      video.getAttribute("data-poster"),
      ...[...video.querySelectorAll("source")].flatMap((source) => [
        source.getAttribute("src"),
        source.getAttribute("data-src")
      ].filter(Boolean))
    ].filter(Boolean);
    sources.forEach((source) => {
      const isPoster = source === video.getAttribute("poster") || source === video.getAttribute("data-poster");
      addCandidate(assets, source, pageUrl, {
        mediaType: isPoster ? "image" : "video",
        source: isPoster ? "poster" : "video",
        pageIndex
      });
      pageIndex += 1;
    });
  });

  doc.querySelectorAll("meta[property='og:image'], meta[name='twitter:image'], meta[property='og:image:url'], meta[property='og:video'], meta[property='og:video:url']").forEach((meta) => {
    const content = meta.getAttribute("content");
    if (!content) return;
    const isVideo = (meta.getAttribute("property") || "").includes("video");
    addCandidate(assets, content, pageUrl, {
      mediaType: isVideo ? "video" : "image",
      source: "meta",
      pageIndex
    });
    pageIndex += 1;
  });

  doc.querySelectorAll("[style]").forEach((element) => {
    collectCssUrls(element.getAttribute("style")).forEach((source) => {
      if (looksLikeMediaUrl(source)) {
        addCandidate(assets, source, pageUrl, { mediaType: "image", source: "css-inline", pageIndex });
        pageIndex += 1;
      }
    });
  });

  doc.querySelectorAll("style").forEach((styleTag) => {
    collectCssUrls(styleTag.textContent || "").forEach((source) => {
      if (looksLikeMediaUrl(source)) {
        addCandidate(assets, source, pageUrl, { mediaType: "image", source: "css-block", pageIndex });
        pageIndex += 1;
      }
    });
  });

  return assets;
};

export const extractMediaUrlsFromReaderContent = (content, pageUrl) => {
  const assets = new Map();
  if (!content) return assets;
  const normalized = content
    .replace(/\\\//g, "/")
    .replace(/&amp;|&#38;|&#x26;/gi, "&")
    .replace(/&quot;|&#34;|&#x22;/gi, '"');
  const candidates = normalized.match(/(?:https?:)?\/\/[^\s<>"'`\\]+/gi) || [];
  candidates.forEach((candidate, pageIndex) => {
    const cleaned = stripMarkdownUrlDelimiter(candidate).replace(/[\]}>.,;]+$/g, "");
    const absolute = cleaned.startsWith("//") ? `https:${cleaned}` : cleaned;
    if (looksLikeMediaUrl(absolute) || hasCloudinaryDeliveryPath(absolute)) {
      addCandidate(assets, absolute, pageUrl, { mediaType: "image", source: "reader", pageIndex });
    }
  });
  // Images summary entries may be plain paths
  return assets;
};

export const buildAnalyzedAssets = (mediaMap, { helperStatus = "unknown" } = {}) => {
  const assets = [...mediaMap.values()].map((item, foundOrder) => {
    const classification = classifyAssetUrl(item.url, { helperStatus });
    const base = { ...item, classification, foundOrder };
    const analysis = analyzeAsset(base);
    const parsed = analysis.parsed || tryParseCloudinaryUrl(item.url);
    return {
      ...base,
      analysis,
      hostname: (() => {
        try { return new URL(item.url).hostname; } catch { return ""; }
      })(),
      transformSummary: parsed ? summarizeTransforms(parsed.tokens) : "—",
      resourceType: parsed?.resourceType || item.mediaType,
      deliveryType: parsed?.deliveryType || null,
      cloudName: parsed?.cloudName || null
    };
  });

  return assets.sort((a, b) => b.analysis.score - a.analysis.score || a.foundOrder - b.foundOrder);
};

export const summarizeAssets = (assets) => {
  const total = assets.length;
  const cloudinary = assets.filter((a) => a.classification === "cloudinary").length;
  const customOrigin = assets.filter((a) => a.classification === "custom_origin").length;
  const other = assets.filter((a) => a.classification === "other").length;
  const data = assets.filter((a) => a.classification === "data").length;
  const withRecommendations = assets.filter((a) =>
    a.analysis.findings.some((f) => f.severity === "error" || f.severity === "warning")
  ).length;
  const issueCount = assets.reduce((sum, asset) =>
    sum + asset.analysis.findings.filter((f) => f.severity === "error" || f.severity === "warning").length, 0);

  return {
    total,
    cloudinary,
    customOrigin,
    other,
    data,
    withRecommendations,
    issueCount,
    cloudinaryPercent: total ? Math.round(((cloudinary + customOrigin) / total) * 100) : 0
  };
};

/**
 * Full page scan orchestrating metadata → HTML → analysis.
 */
export const scanPage = async (rawPageUrl, { signal, fetchImpl = fetch, onStatus } = {}) => {
  const pageUrl = normalizePageUrl(rawPageUrl);
  onStatus?.("Resolving page metadata…");
  let readerMeta;
  try {
    readerMeta = await fetchReaderData(pageUrl, { metadataOnly: true, signal, fetchImpl });
  } catch (error) {
    // Continue with the provided URL if metadata-only fails.
    readerMeta = null;
    if (error.status === 429) throw error;
  }

  const canonical = readerMeta ? getCanonicalPageUrl(readerMeta, pageUrl) : pageUrl;
  onStatus?.("Rendering page and collecting media…");
  const readerData = await fetchReaderData(canonical, { metadataOnly: false, signal, fetchImpl });

  onStatus?.("Fetching HTML for element extraction…");
  let pageHtml = "";
  let htmlUnavailableReason = "";
  try {
    pageHtml = await fetchReaderHtml(canonical, { signal, fetchImpl });
  } catch (error) {
    htmlUnavailableReason = error.message;
  }

  const helper = detectCloudinaryClientSideHelper(pageHtml, { unavailableReason: htmlUnavailableReason });
  const fromHtml = extractMediaAssetsFromHtml(pageHtml, canonical);
  const fromContent = extractMediaUrlsFromReaderContent(
    `${readerData.content || ""}\n${JSON.stringify(readerData.images || {})}`,
    canonical
  );

  const merged = new Map([...fromContent, ...fromHtml]);
  // Prefer HTML metadata when both present
  fromHtml.forEach((value, key) => merged.set(key, value));

  const assets = buildAnalyzedAssets(merged, { helperStatus: helper.status });
  const summary = summarizeAssets(assets);

  return {
    pageUrl: canonical.href,
    requestedUrl: pageUrl.href,
    helper,
    assets,
    summary,
    scannedAt: new Date().toISOString()
  };
};
