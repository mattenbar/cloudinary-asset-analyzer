/**
 * Page scanner: URL validation, Jina Reader fetch, media asset extraction.
 */

import { classifyAssetUrl, detectCloudinaryClientSideHelper, hasCloudinaryDeliveryPath } from "./detect.js";
import {
  analyzeAsset,
  buildExecutiveNarrative,
  buildGeneralSuggestions,
  buildThemeSummary,
  duplicateDerivativesFinding,
  sortFindingsForWalkthrough
} from "./recommendations.js";
import { isFormatAuto, isQualityAuto, summarizeTransforms, tryParseCloudinaryUrl } from "./parse-url.js";

export const DOMAIN_READER_ORIGIN = "https://r.jina.ai/";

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
  if (!/^https?:$/.test(pageUrl.protocol)) throw new Error("Only public http or https website addresses can be scanned.");
  if (pageUrl.username || pageUrl.password) throw new Error("Addresses with usernames or passwords can’t be scanned.");
  if (isPrivatePageHostname(pageUrl.hostname)) throw new Error("Private or local network addresses can’t be scanned.");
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
      ? new Error("Too many requests right now. Wait a minute and try again.")
      : new Error("We couldn’t load this page automatically (it may block scanners). Try another public URL.");
    error.status = response.status;
    throw error;
  }

  const payload = await response.json();
  if (!payload?.data) throw new Error("We got only part of the page. Try again, or use a simpler public URL.");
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
    const error = new Error("We couldn’t fully read the page’s HTML, so some details may be incomplete.");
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

const mergeHtmlContext = (existing, next) => {
  if (!next) return existing || null;
  if (!existing) return { ...next };
  const merged = { ...existing };
  // Prefer richer img context over meta/css; keep earliest domOrder.
  const preferNextTag = (next.tag === "img" && existing.tag !== "img")
    || (next.tag === "video" && existing.tag === "meta");
  if (preferNextTag) {
    Object.assign(merged, next);
  }
  if (typeof existing.domOrder === "number" && typeof next.domOrder === "number") {
    merged.domOrder = Math.min(existing.domOrder, next.domOrder);
  } else {
    merged.domOrder = existing.domOrder ?? next.domOrder ?? null;
  }
  merged.hasSrcset = Boolean(existing.hasSrcset || next.hasSrcset);
  merged.hasSizes = Boolean(existing.hasSizes || next.hasSizes);
  merged.inPicture = Boolean(existing.inPicture || next.inPicture);
  if (next.loading && !existing.loading) merged.loading = next.loading;
  if (next.fetchPriority && !existing.fetchPriority) merged.fetchPriority = next.fetchPriority;
  if (next.seoKind && !existing.seoKind) merged.seoKind = next.seoKind;
  if (preferNextTag || existing.alt == null) {
    if ("alt" in next) merged.alt = next.alt;
    if ("altMissing" in next) merged.altMissing = next.altMissing;
  }
  if (next.attrWidth != null && existing.attrWidth == null) merged.attrWidth = next.attrWidth;
  if (next.attrHeight != null && existing.attrHeight == null) merged.attrHeight = next.attrHeight;
  if (preferNextTag) merged.tag = next.tag;
  return merged;
};

const readNumericAttr = (element, name) => {
  const raw = element.getAttribute(name);
  if (!raw) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
};

const buildImgHtmlContext = (image, domOrder) => {
  const hasAltAttr = image.hasAttribute("alt");
  const alt = hasAltAttr ? image.getAttribute("alt") : null;
  return {
    loading: image.getAttribute("loading"),
    fetchPriority: image.getAttribute("fetchpriority") || image.getAttribute("fetchPriority"),
    alt,
    altMissing: !hasAltAttr,
    hasSrcset: Boolean(image.getAttribute("srcset") || image.getAttribute("data-srcset")),
    hasSizes: Boolean(image.getAttribute("sizes")),
    attrWidth: readNumericAttr(image, "width"),
    attrHeight: readNumericAttr(image, "height"),
    inPicture: Boolean(image.closest("picture")),
    seoKind: null,
    domOrder,
    tag: "img"
  };
};

const addCandidate = (map, rawUrl, pageUrl, meta) => {
  const normalized = normalizeScrapedAssetUrl(rawUrl, pageUrl);
  if (!normalized) return;
  if (/^javascript:/i.test(normalized)) return;
  const htmlContext = meta.htmlContext || null;
  if (!map.has(normalized)) {
    map.set(normalized, {
      url: normalized,
      mediaType: guessMediaType(normalized, meta.mediaType),
      source: meta.source,
      pageIndex: meta.pageIndex,
      htmlContext
    });
    return;
  }
  const existing = map.get(normalized);
  existing.htmlContext = mergeHtmlContext(existing.htmlContext, htmlContext);
  if (meta.source === "img" || meta.source === "video") {
    existing.source = meta.source;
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
  let imgDomOrder = 0;

  doc.querySelectorAll("img").forEach((image) => {
    const htmlContext = buildImgHtmlContext(image, imgDomOrder);
    imgDomOrder += 1;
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
      addCandidate(assets, source, pageUrl, {
        mediaType: "image",
        source: "img",
        pageIndex,
        htmlContext
      });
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
        pageIndex,
        htmlContext: {
          loading: video.getAttribute("loading"),
          fetchPriority: video.getAttribute("fetchpriority") || video.getAttribute("fetchPriority"),
          alt: null,
          altMissing: false,
          hasSrcset: false,
          hasSizes: false,
          attrWidth: readNumericAttr(video, "width"),
          attrHeight: readNumericAttr(video, "height"),
          inPicture: false,
          seoKind: null,
          domOrder: null,
          tag: isPoster ? "poster" : "video"
        }
      });
      pageIndex += 1;
    });
  });

  doc.querySelectorAll("meta[property='og:image'], meta[name='twitter:image'], meta[property='og:image:url'], meta[property='og:video'], meta[property='og:video:url']").forEach((meta) => {
    const content = meta.getAttribute("content");
    if (!content) return;
    const property = meta.getAttribute("property") || meta.getAttribute("name") || "";
    const isVideo = property.includes("video");
    let seoKind = "og:image";
    if (property.includes("twitter:image")) seoKind = "twitter:image";
    else if (property.includes("og:video")) seoKind = "og:video";
    else if (property.includes("og:image")) seoKind = "og:image";
    addCandidate(assets, content, pageUrl, {
      mediaType: isVideo ? "video" : "image",
      source: "meta",
      pageIndex,
      htmlContext: {
        loading: null,
        fetchPriority: null,
        alt: null,
        altMissing: false,
        hasSrcset: false,
        hasSizes: false,
        attrWidth: null,
        attrHeight: null,
        inPicture: false,
        seoKind,
        domOrder: null,
        tag: "meta"
      }
    });
    pageIndex += 1;
  });

  doc.querySelectorAll("[style]").forEach((element) => {
    collectCssUrls(element.getAttribute("style")).forEach((source) => {
      if (looksLikeMediaUrl(source)) {
        addCandidate(assets, source, pageUrl, {
          mediaType: "image",
          source: "css-inline",
          pageIndex,
          htmlContext: {
            loading: null,
            fetchPriority: null,
            alt: null,
            altMissing: false,
            hasSrcset: false,
            hasSizes: false,
            attrWidth: null,
            attrHeight: null,
            inPicture: false,
            seoKind: null,
            domOrder: null,
            tag: "css"
          }
        });
        pageIndex += 1;
      }
    });
  });

  doc.querySelectorAll("style").forEach((styleTag) => {
    collectCssUrls(styleTag.textContent || "").forEach((source) => {
      if (looksLikeMediaUrl(source)) {
        addCandidate(assets, source, pageUrl, {
          mediaType: "image",
          source: "css-block",
          pageIndex,
          htmlContext: {
            loading: null,
            fetchPriority: null,
            alt: null,
            altMissing: false,
            hasSrcset: false,
            hasSizes: false,
            attrWidth: null,
            attrHeight: null,
            inPicture: false,
            seoKind: null,
            domOrder: null,
            tag: "css"
          }
        });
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

export const applyCrossAssetFindings = (assets) => {
  const groups = new Map();
  assets.forEach((asset) => {
    if (asset.classification !== "cloudinary" && asset.classification !== "custom_origin") return;
    const key = asset.analysis.publicIdKey;
    if (!key) return;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(asset);
  });

  groups.forEach((group) => {
    if (group.length < 2) return;
    const transforms = new Set(group.map((asset) => asset.transformSummary || ""));
    if (transforms.size < 2) return;
    group.forEach((asset) => {
      const already = asset.analysis.findings.some((item) => item.code === "duplicate_derivatives");
      if (already) return;
      asset.analysis.findings = sortFindingsForWalkthrough([
        ...asset.analysis.findings,
        duplicateDerivativesFinding(group.length)
      ]);
    });
  });
  return assets;
};

export const buildAnalyzedAssets = (mediaMap, { helperStatus = "unknown" } = {}) => {
  const isAnalyzable = (classification) =>
    classification === "cloudinary" || classification === "custom_origin";

  const assets = [...mediaMap.values()].map((item, foundOrder) => {
    const classification = classifyAssetUrl(item.url, { helperStatus });
    const base = { ...item, classification, foundOrder };
    const analysis = isAnalyzable(classification)
      ? analyzeAsset(base, { helperStatus })
      : {
        parsed: null,
        findings: [],
        suggestedUrl: null,
        originalUrl: null,
        score: 0,
        canRewrite: false,
        publicIdKey: null
      };
    const parsed = analysis.parsed || (isAnalyzable(classification) ? tryParseCloudinaryUrl(item.url) : null);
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

  applyCrossAssetFindings(assets);
  return assets.sort((a, b) => {
    const aRank = isAnalyzable(a.classification) ? 1 : 0;
    const bRank = isAnalyzable(b.classification) ? 1 : 0;
    if (bRank !== aRank) return bRank - aRank;
    return b.analysis.score - a.analysis.score || a.foundOrder - b.foundOrder;
  });
};

export const summarizeAssets = (assets, { helper } = {}) => {
  const total = assets.length;
  const cloudinary = assets.filter((a) => a.classification === "cloudinary").length;
  const customOrigin = assets.filter((a) => a.classification === "custom_origin").length;
  const other = assets.filter((a) => a.classification === "other").length;
  const data = assets.filter((a) => a.classification === "data").length;
  const listed = assets.filter((a) => a.classification === "cloudinary" || a.classification === "custom_origin");
  const withRecommendations = listed.filter((a) =>
    a.analysis.findings.some((f) => f.severity === "error" || f.severity === "warning")
  ).length;
  const winsCount = listed.filter((a) =>
    !a.analysis.findings.some((f) => f.severity === "error" || f.severity === "warning")
  ).length;
  const issueCount = listed.reduce((sum, asset) =>
    sum + asset.analysis.findings.filter((f) => f.severity === "error" || f.severity === "warning").length, 0);
  const withAutoFormat = listed.filter((asset) => {
    const tokens = asset.analysis.parsed?.tokens || [];
    return tokens.some(isFormatAuto) || tokens.some(isQualityAuto);
  }).length;
  const themes = buildThemeSummary(assets);
  const narrative = buildExecutiveNarrative({
    listedCount: listed.length,
    winsCount,
    themes,
    withAutoFormat
  });
  const generalSuggestions = buildGeneralSuggestions({
    helper,
    total,
    other,
    cloudinary,
    customOrigin,
    withAutoFormat,
    themes,
    assets
  });

  return {
    total,
    cloudinary,
    customOrigin,
    other,
    data,
    withRecommendations,
    winsCount,
    optimizedCount: winsCount,
    issueCount,
    themes,
    narrative,
    generalSuggestions,
    withAutoFormat,
    cloudinaryPercent: total ? Math.round(((cloudinary + customOrigin) / total) * 100) : 0
  };
};

/**
 * Full page scan orchestrating metadata → HTML → analysis.
 */
export const scanPage = async (rawPageUrl, { signal, fetchImpl = fetch, onStatus } = {}) => {
  const pageUrl = normalizePageUrl(rawPageUrl);
  onStatus?.("Looking up the page…", { step: "lookup" });
  let readerMeta;
  try {
    readerMeta = await fetchReaderData(pageUrl, { metadataOnly: true, signal, fetchImpl });
  } catch (error) {
    // Continue with the provided URL if metadata-only fails.
    readerMeta = null;
    if (error.status === 429) throw error;
  }

  const canonical = readerMeta ? getCanonicalPageUrl(readerMeta, pageUrl) : pageUrl;
  onStatus?.("Loading the page and finding images…", { step: "load" });
  const readerData = await fetchReaderData(canonical, { metadataOnly: false, signal, fetchImpl });

  onStatus?.("Reading the page’s image tags…", { step: "html" });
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

  onStatus?.("Scoring recommendations…", { step: "analyze" });
  const assets = buildAnalyzedAssets(merged, { helperStatus: helper.status });
  const summary = summarizeAssets(assets, { helper });

  return {
    pageUrl: canonical.href,
    requestedUrl: pageUrl.href,
    helper,
    assets,
    summary,
    scannedAt: new Date().toISOString()
  };
};
