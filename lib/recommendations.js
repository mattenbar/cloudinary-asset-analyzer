/**
 * Best-practice recommendations and suggested delivery URLs.
 * Findings are written for CSM walkthroughs and non-technical customers.
 */

import { DEMO_FETCH_CLOUD } from "./detect.js";
import {
  buildOriginalDeliveryUrl,
  hasSizingTransform,
  isDprAuto,
  isDprToken,
  isFillLikeCrop,
  isFormatAuto,
  isFormatToken,
  isGravityToken,
  isHeightAutoToken,
  isNamedTransformToken,
  isNumericWidthToken,
  isQualityAuto,
  isQualityToken,
  isStreamingProfileToken,
  isWidthAutoToken,
  normalizeOptimizationOrder,
  numericWidthFromTokens,
  publicIdKey,
  rebuildDeliveryUrl,
  tryParseCloudinaryUrl
} from "./parse-url.js";

export const IMPACT = {
  SPEED: "speed",
  BANDWIDTH: "bandwidth",
  VISUAL: "visual",
  VIDEO: "video",
  ACCESSIBILITY: "accessibility"
};

export const FIX_OWNER = {
  DEVELOPER: "developer",
  MARKETER: "marketer",
  EITHER: "either"
};

const IMPACT_PRIORITY = {
  [IMPACT.SPEED]: 0,
  [IMPACT.BANDWIDTH]: 1,
  [IMPACT.VIDEO]: 2,
  [IMPACT.VISUAL]: 3,
  [IMPACT.ACCESSIBILITY]: 4
};

const SEVERITY_PRIORITY = { error: 0, warning: 1, info: 2 };

const THEME_LABELS = {
  no_resize: "Images delivered at full original size",
  missing_f_auto: "Not using automatic modern formats",
  missing_q_auto: "Not using automatic quality",
  hardcoded_format: "Hard-coded image formats",
  hardcoded_quality: "Hard-coded quality settings",
  large_fixed_width: "Very large fixed widths",
  gif_as_image: "Animated GIFs as images",
  png_photo_candidate: "Large PNG files",
  no_transforms: "No delivery optimizations",
  fetch_unoptimized: "Fetched remotes without optimization",
  crop_no_gravity: "Crops without smart focus",
  h_auto: "Unsupported automatic height",
  lazy_lcp_risk: "Lazy-loading early (hero) images",
  missing_responsive_markup: "Missing responsive srcset/sizes",
  fixed_dpr: "Fixed screen density settings",
  missing_client_hints_path: "No responsive delivery helper",
  video_optimization: "Unoptimized video delivery",
  video_no_streaming: "Progressive video instead of adaptive streaming",
  missing_alt: "Missing image descriptions (alt text)",
  duplicate_derivatives: "Same asset delivered many ways",
  not_cloudinary: "Media not on Cloudinary"
};

export const impactLabel = (impact) => {
  if (impact === IMPACT.SPEED) return "Speed";
  if (impact === IMPACT.BANDWIDTH) return "Bandwidth / cost";
  if (impact === IMPACT.VISUAL) return "Visual quality";
  if (impact === IMPACT.VIDEO) return "Video";
  if (impact === IMPACT.ACCESSIBILITY) return "Accessibility / SEO";
  return impact || "";
};

export const fixOwnerLabel = (owner) => {
  if (owner === FIX_OWNER.DEVELOPER) return "Usually a developer";
  if (owner === FIX_OWNER.MARKETER) return "Often fixable in Cloudinary Console or page settings";
  if (owner === FIX_OWNER.EITHER) return "Developer or Console";
  return owner || "";
};

export const themeLabelForCode = (code) => THEME_LABELS[code] || code;

export const finding = (severity, code, title, why, action, {
  docsUrl = "",
  message,
  impact = IMPACT.BANDWIDTH,
  fixOwner = FIX_OWNER.DEVELOPER
} = {}) => ({
  severity,
  code,
  title,
  why,
  action,
  impact,
  fixOwner,
  message: message || title,
  docsUrl
});

export const sortFindingsForWalkthrough = (findings = []) => [...findings].sort((a, b) => {
  const sev = (SEVERITY_PRIORITY[a.severity] ?? 9) - (SEVERITY_PRIORITY[b.severity] ?? 9);
  if (sev !== 0) return sev;
  const impact = (IMPACT_PRIORITY[a.impact] ?? 9) - (IMPACT_PRIORITY[b.impact] ?? 9);
  if (impact !== 0) return impact;
  return String(a.code).localeCompare(String(b.code));
});

const hasAny = (tokens, predicate) => tokens.some(predicate);

const assetLooksLikeGif = (parsed) => {
  const id = (parsed.assetSegments || []).join("/").toLowerCase();
  if (/\.gif(?:$|\?)/i.test(id)) return true;
  return hasAny(parsed.tokens, (token) => /^f_gif(?:$|:)/i.test(token));
};

const assetLooksLikePng = (parsed) => {
  const id = (parsed.assetSegments || []).join("/").toLowerCase();
  if (/\.png(?:$|\?)/i.test(id)) return true;
  return hasAny(parsed.tokens, (token) => /^f_png(?:$|:)/i.test(token));
};

const looksLikeProgressiveVideo = (parsed) => {
  if (parsed.resourceType !== "video") return false;
  if (hasAny(parsed.tokens, isStreamingProfileToken)) return false;
  const id = (parsed.assetSegments || []).join("/").toLowerCase();
  return /\.(mp4|webm|mov|m4v|ogg)(?:$|\?)/i.test(id) || !/\.m3u8(?:$|\?)/i.test(id);
};

/**
 * Build suggested transformation segments: strip h_auto, fix dpr, replace hardcoded f/q,
 * add g_auto for fill-like crops without gravity, end with f_auto/q_auto.
 */
export const buildSuggestedSegments = (transformationSegments, { addGravityAuto = false } = {}) => {
  let segments = transformationSegments
    .map((segment) => segment
      .split(",")
      .filter((token) => !isHeightAutoToken(token))
      .map((token) => {
        if (isDprToken(token) && !isDprAuto(token)) return "dpr_auto";
        if (isFormatToken(token) && !isFormatAuto(token)) return null;
        if (isQualityToken(token) && !isQualityAuto(token)) return null;
        return token;
      })
      .filter(Boolean)
      .join(","))
    .filter(Boolean);

  if (addGravityAuto) {
    let inserted = false;
    segments = segments.map((segment) => {
      const tokens = segment.split(",").filter(Boolean);
      if (inserted) return segment;
      if (tokens.some(isGravityToken)) {
        inserted = true;
        return segment;
      }
      if (tokens.some(isFillLikeCrop)) {
        inserted = true;
        return [...tokens, "g_auto"].join(",");
      }
      return segment;
    });
    if (!inserted) {
      segments = ["g_auto", ...segments];
    }
  }

  return normalizeOptimizationOrder(segments);
};

const DEMO_HIGH_SIGNAL = new Set([
  "no_resize",
  "hardcoded_format",
  "hardcoded_quality",
  "crop_no_gravity",
  "gif_as_image",
  "video_no_streaming",
  "lazy_lcp_risk",
  "missing_responsive_markup",
  "large_fixed_width",
  "h_auto",
  "fixed_dpr",
  "no_transforms",
  "fetch_unoptimized"
]);

export const analyzeCloudinaryAsset = (url, {
  htmlContext = null,
  helperStatus = "unknown"
} = {}) => {
  const parsed = tryParseCloudinaryUrl(url);
  if (!parsed) {
    return {
      parsed: null,
      findings: [finding(
        "info",
        "unparsed",
        "This Cloudinary link couldn’t be read",
        "It looks related to Cloudinary, but the analyzer doesn’t recognize this URL pattern.",
        "Check the URL in your browser or Cloudinary Console, or ask a developer if your account uses a custom CDN format.",
        { impact: IMPACT.BANDWIDTH, fixOwner: FIX_OWNER.EITHER }
      )],
      suggestedUrl: null,
      originalUrl: null,
      score: 10,
      canRewrite: false
    };
  }

  const findings = [];
  const { tokens, resourceType, deliveryType, isSigned, transformationSegments } = parsed;
  const canRewrite = !isSigned;
  const needsGravity = hasAny(tokens, isFillLikeCrop) && !hasAny(tokens, isGravityToken);
  const hasFAuto = hasAny(tokens, isFormatAuto);
  const hasQAuto = hasAny(tokens, isQualityAuto);
  const hasHardcodedFormat = hasAny(tokens, (token) => isFormatToken(token) && !isFormatAuto(token));
  const hasHardcodedQuality = hasAny(tokens, (token) => isQualityToken(token) && !isQualityAuto(token));
  const widthValue = numericWidthFromTokens(tokens);
  const attrWidth = htmlContext?.attrWidth ?? null;
  const effectiveWidth = widthValue || attrWidth;

  if (isSigned) {
    findings.push(finding(
      "info",
      "signed",
      "This link is locked for security",
      "The URL uses private or signed delivery, so this tool can’t safely rewrite it.",
      "Open the asset in the Cloudinary Console, or have a developer regenerate a signed URL after applying optimizations.",
      { impact: IMPACT.BANDWIDTH, fixOwner: FIX_OWNER.EITHER }
    ));
  }

  if (resourceType === "image" && !hasSizingTransform(tokens) && !hasAny(tokens, isNamedTransformToken)) {
    findings.push(finding(
      "warning",
      "no_resize",
      "This image may be larger than the page needs",
      "The full original file is being delivered without a width, height, or crop. Visitors often download a much larger image than the layout shows.",
      "Ask a developer to add a width limit or responsive sizing (for example c_limit with a sensible width, or responsive width with sizes on the page).",
      {
        impact: IMPACT.BANDWIDTH,
        fixOwner: FIX_OWNER.DEVELOPER,
        docsUrl: "https://cloudinary.com/documentation/responsive_images"
      }
    ));
  }

  if (hasHardcodedFormat) {
    findings.push(finding(
      "warning",
      "hardcoded_format",
      "The image format is locked to an older setting",
      "A fixed format (like JPEG or PNG) can prevent browsers from receiving smaller modern formats when they support them.",
      "Replace the fixed format with automatic format selection (f_auto) so each browser gets an efficient format.",
      {
        impact: IMPACT.BANDWIDTH,
        fixOwner: FIX_OWNER.DEVELOPER,
        docsUrl: "https://cloudinary.com/documentation/image_optimization#automatic_format_selection_f_auto"
      }
    ));
  }

  if (hasHardcodedQuality) {
    findings.push(finding(
      "warning",
      "hardcoded_quality",
      "Image quality is locked to a fixed number",
      "A fixed quality value may send more data than needed for how sharp the image looks on screen.",
      "Switch to automatic quality (q_auto) so Cloudinary picks an efficient quality level.",
      {
        impact: IMPACT.BANDWIDTH,
        fixOwner: FIX_OWNER.DEVELOPER,
        docsUrl: "https://cloudinary.com/documentation/image_optimization#automatic_quality_and_encoding_settings"
      }
    ));
  }

  if (needsGravity) {
    findings.push(finding(
      "warning",
      "crop_no_gravity",
      "This crop may cut off important parts of the image",
      "The URL crops or fills a frame without telling Cloudinary what to keep in focus, so faces or products can get clipped—especially on mobile.",
      "Add automatic gravity (g_auto) next to the crop so Cloudinary keeps the subject in frame.",
      {
        impact: IMPACT.VISUAL,
        fixOwner: FIX_OWNER.EITHER,
        docsUrl: "https://cloudinary.com/documentation/image_transformations#automatic_cropping"
      }
    ));
  }

  if (resourceType === "image" && assetLooksLikeGif(parsed)) {
    findings.push(finding(
      "warning",
      "gif_as_image",
      "An animated GIF may be using more data than needed",
      "Animated GIFs are often much larger than an optimized video of the same motion, which slows the page and burns bandwidth.",
      "Ask a developer about delivering this motion as a short optimized video (or converting GIF delivery) while keeping a similar look.",
      {
        impact: IMPACT.BANDWIDTH,
        fixOwner: FIX_OWNER.DEVELOPER,
        docsUrl: "https://cloudinary.com/documentation/video_manipulation_and_delivery#converting_animated_images_to_video"
      }
    ));
  }

  if (resourceType === "image" && assetLooksLikePng(parsed) && effectiveWidth >= 800) {
    findings.push(finding(
      "info",
      "png_photo_candidate",
      "This looks like a large PNG",
      "Large PNGs are common for screenshots or photos that would be much smaller as a modern format with automatic quality.",
      "Confirm PNG is required (for example transparency). If not, use automatic format and quality so visitors get a smaller file.",
      { impact: IMPACT.BANDWIDTH, fixOwner: FIX_OWNER.EITHER }
    ));
  }

  if (resourceType === "video" && looksLikeProgressiveVideo(parsed)) {
    findings.push(finding(
      "warning",
      "video_no_streaming",
      "Video may start slower than it needs to",
      "A single progressive video file makes every viewer wait on the same download path. Adaptive streaming usually starts sooner and adapts to their connection.",
      "Ask a developer to enable an adaptive streaming profile (sp_…) for this video when your Cloudinary plan supports it.",
      {
        impact: IMPACT.VIDEO,
        fixOwner: FIX_OWNER.DEVELOPER,
        docsUrl: "https://cloudinary.com/documentation/video_manipulation_and_delivery#adaptive_bitrate_streaming"
      }
    ));
  }

  if (deliveryType === "fetch") {
    findings.push(finding(
      "info",
      "fetch_hygiene",
      "This file is pulled from another website",
      "Cloudinary is fetching a remote file. That is powerful, but remote sources should be intentional for reliability and security.",
      "Confirm with your team that this remote source is expected and that your Cloudinary fetch allowlist matches your policy.",
      {
        impact: IMPACT.BANDWIDTH,
        fixOwner: FIX_OWNER.EITHER,
        docsUrl: "https://cloudinary.com/documentation/fetch_remote_images"
      }
    ));
  }

  const largeFixedWidth = tokens.find((token) => {
    if (!isNumericWidthToken(token)) return false;
    return Number(token.slice(2)) >= 800;
  });
  if (
    largeFixedWidth
    && !hasAny(tokens, isWidthAutoToken)
    && helperStatus === "missing"
  ) {
    findings.push(finding(
      "info",
      "missing_client_hints_path",
      "Responsive delivery tools were not detected on this page",
      "Large fixed widths without responsive helpers can mean every device downloads the same oversized image.",
      "A developer can add responsive markup (srcset/sizes) or Cloudinary’s browser helper for automatic widths.",
      {
        impact: IMPACT.SPEED,
        fixOwner: FIX_OWNER.DEVELOPER,
        docsUrl: "https://cloudinary.com/documentation/responsive_images"
      }
    ));
  }

  // Format / quality: demote to info when stronger findings already cover the theme.
  const strongerFormatQuality = hasHardcodedFormat || hasHardcodedQuality
    || findings.some((item) => DEMO_HIGH_SIGNAL.has(item.code) && item.severity !== "info");

  if (!hasFAuto && !hasHardcodedFormat) {
    findings.push(finding(
      strongerFormatQuality ? "info" : "warning",
      "missing_f_auto",
      "Browsers may not get the smallest modern format",
      "Without automatic format selection, visitors can receive larger JPEG or PNG files even when WebP or AVIF would look the same.",
      "Add automatic format selection (f_auto) at the end of the delivery URL.",
      {
        impact: IMPACT.BANDWIDTH,
        fixOwner: FIX_OWNER.DEVELOPER,
        docsUrl: "https://cloudinary.com/documentation/image_optimization#automatic_format_selection_f_auto"
      }
    ));
  }
  if (!hasQAuto && !hasHardcodedQuality) {
    findings.push(finding(
      strongerFormatQuality ? "info" : "warning",
      "missing_q_auto",
      "Image quality isn’t optimized automatically",
      "Without automatic quality, files may be heavier than what people can see on screen.",
      "Add automatic quality (q_auto) at the end of the delivery URL.",
      {
        impact: IMPACT.BANDWIDTH,
        fixOwner: FIX_OWNER.DEVELOPER,
        docsUrl: "https://cloudinary.com/documentation/image_optimization#automatic_quality_and_encoding_settings"
      }
    ));
  }

  if (hasFAuto || hasQAuto) {
    const normalized = normalizeOptimizationOrder(transformationSegments);
    if (normalized.join("/") !== transformationSegments.join("/")) {
      findings.push(finding(
        "warning",
        "optimize_order",
        "Format and quality settings should come last",
        "Automatic format and quality work more reliably (and cache better) when they come after resizing and cropping.",
        "Keep size and crop settings first; end the URL with automatic format and quality (f_auto / q_auto).",
        { impact: IMPACT.BANDWIDTH, fixOwner: FIX_OWNER.DEVELOPER }
      ));
    }
  }

  if (hasAny(tokens, isHeightAutoToken)) {
    findings.push(finding(
      "error",
      "h_auto",
      "This height setting isn’t supported",
      "Cloudinary doesn’t support automatic height (h_auto), so this URL may break or look wrong.",
      "Remove h_auto. Size with a proportional crop or width, and let the page set height with CSS.",
      {
        impact: IMPACT.VISUAL,
        fixOwner: FIX_OWNER.DEVELOPER,
        docsUrl: "https://cloudinary.com/documentation/transformation_reference#h_height"
      }
    ));
  }

  const fixedDpr = tokens.find((token) => isDprToken(token) && !isDprAuto(token));
  if (fixedDpr) {
    findings.push(finding(
      "warning",
      "fixed_dpr",
      "Screen sharpness is locked to one device type",
      "A fixed density setting can send images that are too big on normal screens or too soft on high-resolution phones.",
      "Switch to automatic density (dpr_auto) so each device gets the right sharpness without extra weight.",
      {
        impact: IMPACT.SPEED,
        fixOwner: FIX_OWNER.DEVELOPER,
        docsUrl: "https://cloudinary.com/documentation/responsive_server_side_client_hints#automatic_pixel_density_detection"
      }
    ));
  }

  const veryLargeWidth = tokens.find((token) => {
    if (!isNumericWidthToken(token)) return false;
    return Number(token.slice(2)) >= 2000;
  });
  if (veryLargeWidth && !hasAny(tokens, isWidthAutoToken)) {
    findings.push(finding(
      "warning",
      "large_fixed_width",
      "This image asks for a very large width",
      "The URL requests a width that may be far bigger than the page shows, so visitors download more than they need.",
      "Cap width to what the layout needs, or use responsive width with correct sizes on the image tag.",
      {
        impact: IMPACT.BANDWIDTH,
        fixOwner: FIX_OWNER.DEVELOPER,
        docsUrl: "https://cloudinary.com/documentation/responsive_images"
      }
    ));
  }

  if (deliveryType === "fetch" && !hasFAuto && !hasQAuto && !hasHardcodedFormat && !hasHardcodedQuality) {
    findings.push(finding(
      "warning",
      "fetch_unoptimized",
      "This remote file isn’t optimized yet",
      "Cloudinary is pulling a remote file but not applying automatic format or quality, so it mostly forwards the original size.",
      "Add automatic format and quality (f_auto, q_auto) to the fetch URL.",
      { impact: IMPACT.BANDWIDTH, fixOwner: FIX_OWNER.DEVELOPER }
    ));
  }

  if (resourceType === "video" && (!hasFAuto || !hasQAuto)) {
    findings.push(finding(
      strongerFormatQuality ? "info" : "warning",
      "video_optimization",
      "Video format and quality can be tightened",
      "Unoptimized video formats and quality settings increase startup time and data use for viewers.",
      "When your setup allows it, enable automatic format and quality (f_auto, q_auto) on the video URL.",
      {
        impact: IMPACT.VIDEO,
        fixOwner: FIX_OWNER.DEVELOPER,
        docsUrl: "https://cloudinary.com/documentation/video_optimization"
      }
    ));
  }

  if (hasAny(tokens, isNamedTransformToken)) {
    findings.push(finding(
      "info",
      "named_transformation",
      "This URL uses a saved setting preset",
      "The real delivery settings are stored under a named preset, so some optimizations may be inside that preset rather than visible in the URL.",
      "In the Cloudinary Console, open that named transformation and confirm it includes the optimizations you want.",
      { impact: IMPACT.BANDWIDTH, fixOwner: FIX_OWNER.MARKETER }
    ));
  }

  if (!tokens.length && resourceType === "image" && deliveryType === "upload") {
    findings.push(finding(
      "warning",
      "no_transforms",
      "No optimizations on this delivery link",
      "The full original file is being delivered without automatic format, quality, or resizing.",
      "At least add automatic format and quality (f_auto, q_auto). Also consider limiting width for the layout.",
      { impact: IMPACT.BANDWIDTH, fixOwner: FIX_OWNER.DEVELOPER }
    ));
  }

  // HTML-aware findings
  if (htmlContext?.tag === "img") {
    const loading = (htmlContext.loading || "").toLowerCase();
    if (loading === "lazy" && typeof htmlContext.domOrder === "number" && htmlContext.domOrder < 2) {
      findings.push(finding(
        "warning",
        "lazy_lcp_risk",
        "An early image is set to load late",
        "Lazy-loading a hero or above-the-fold image can delay the main visual and hurt page-speed scores.",
        "Remove lazy loading from the first important images (or set loading to eager) so the main picture can appear quickly.",
        { impact: IMPACT.SPEED, fixOwner: FIX_OWNER.DEVELOPER }
      ));
    }

    const largeDelivery = (widthValue !== null && widthValue >= 800)
      || !hasSizingTransform(tokens)
      || (veryLargeWidth != null);
    if (
      largeDelivery
      && !htmlContext.hasSrcset
      && !htmlContext.hasSizes
    ) {
      findings.push(finding(
        "warning",
        "missing_responsive_markup",
        "The page doesn’t offer different image sizes",
        "Without srcset or sizes, every screen may download the same large image—even phones on slower networks.",
        "Ask a developer to add responsive image markup (srcset and sizes), or Cloudinary responsive delivery.",
        {
          impact: IMPACT.SPEED,
          fixOwner: FIX_OWNER.DEVELOPER,
          docsUrl: "https://cloudinary.com/documentation/responsive_images"
        }
      ));
    }

    if (htmlContext.altMissing || htmlContext.alt === "") {
      findings.push(finding(
        "info",
        "missing_alt",
        "This image is missing a description",
        "Alt text helps people using screen readers and improves how search and accessibility tools understand the page.",
        "Add a short, meaningful alt attribute that describes the image (or mark decorative images appropriately).",
        { impact: IMPACT.ACCESSIBILITY, fixOwner: FIX_OWNER.EITHER }
      ));
    }
  }

  const suggestedSegments = canRewrite
    ? buildSuggestedSegments(transformationSegments, { addGravityAuto: needsGravity })
    : null;
  const finalSuggested = canRewrite ? rebuildDeliveryUrl(parsed, suggestedSegments) : null;
  const actionable = findings.some((item) => item.severity === "error" || item.severity === "warning");
  let suggestedUrl = canRewrite && finalSuggested && (finalSuggested !== parsed.raw || actionable)
    ? finalSuggested
    : null;
  if (suggestedUrl && suggestedUrl === parsed.raw && !actionable) suggestedUrl = null;

  const sorted = sortFindingsForWalkthrough(findings);
  const score = Math.min(100, sorted.reduce((sum, item) => {
    if (item.severity === "error") return sum + 30;
    if (item.severity === "warning") return sum + 20;
    return sum + 10;
  }, 0));

  return {
    parsed,
    findings: sorted,
    suggestedUrl: suggestedUrl && suggestedUrl !== parsed.raw ? suggestedUrl : (actionable ? suggestedUrl : null),
    originalUrl: buildOriginalDeliveryUrl(parsed),
    score,
    canRewrite,
    publicIdKey: publicIdKey(parsed)
  };
};

export const buildFetchOptimizedUrl = (remoteUrl, { resourceType = "image" } = {}) => {
  let absolute;
  try {
    absolute = new URL(remoteUrl);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(absolute.protocol)) return null;
  const type = resourceType === "video" ? "video" : "image";
  return `https://res.cloudinary.com/${DEMO_FETCH_CLOUD}/${type}/fetch/f_auto,q_auto/${encodeURIComponent(absolute.href)}`;
};

export const analyzeNonCloudinaryAsset = (url, { mediaType = "image" } = {}) => {
  const suggestedUrl = buildFetchOptimizedUrl(url, {
    resourceType: mediaType === "video" ? "video" : "image"
  });
  const findings = sortFindingsForWalkthrough([
    finding(
      "warning",
      "not_cloudinary",
      "This file isn’t delivered through Cloudinary",
      "Media outside Cloudinary misses automatic format, quality, resizing, and the rest of delivery optimizations.",
      "Upload it to Cloudinary, or serve it via Cloudinary fetch, then apply automatic format and quality.",
      {
        impact: IMPACT.BANDWIDTH,
        fixOwner: FIX_OWNER.EITHER,
        docsUrl: "https://cloudinary.com/documentation/fetch_remote_images"
      }
    ),
    ...(!suggestedUrl ? [finding(
      "info",
      "no_fetch",
      "Can’t build an optimized Cloudinary URL",
      "This remote address could not be turned into a Cloudinary fetch delivery URL.",
      "Use a normal public https:// link to the file.",
      { impact: IMPACT.BANDWIDTH, fixOwner: FIX_OWNER.DEVELOPER }
    )] : [])
  ]);
  return {
    parsed: null,
    findings,
    suggestedUrl,
    originalUrl: url,
    score: 40,
    canRewrite: Boolean(suggestedUrl)
  };
};

export const analyzeAsset = (asset, { helperStatus = "unknown" } = {}) => {
  if (asset.classification === "cloudinary" || asset.classification === "custom_origin") {
    return analyzeCloudinaryAsset(asset.url, {
      htmlContext: asset.htmlContext || null,
      helperStatus
    });
  }
  if (asset.classification === "data") {
    return {
      parsed: null,
      findings: [finding(
        "info",
        "data_uri",
        "Image is embedded in the page code",
        "It’s baked into the HTML as a data string, not a normal file URL, so we can’t compare or rewrite delivery the same way.",
        "If you want Cloudinary optimizations, host it as a normal image URL (upload or fetch) instead of embedding it inline.",
        { impact: IMPACT.BANDWIDTH, fixOwner: FIX_OWNER.DEVELOPER }
      )],
      suggestedUrl: null,
      originalUrl: null,
      score: 0,
      canRewrite: false
    };
  }
  return analyzeNonCloudinaryAsset(asset.url, { mediaType: asset.mediaType });
};

export const duplicateDerivativesFinding = (count) => finding(
  "info",
  "duplicate_derivatives",
  "The same media file appears with different settings",
  `This asset is delivered ${count} different ways on the page. That can mean inconsistent crops or extra transformation use.`,
  "Review whether one shared delivery pattern (or named transformation) can cover these uses.",
  { impact: IMPACT.BANDWIDTH, fixOwner: FIX_OWNER.EITHER }
);

export const buildThemeSummary = (assets, { limit = 5 } = {}) => {
  const listed = assets.filter((a) => a.classification === "cloudinary" || a.classification === "custom_origin");
  const counts = new Map();
  listed.forEach((asset) => {
    asset.analysis.findings.forEach((item) => {
      if (item.severity !== "error" && item.severity !== "warning") return;
      const entry = counts.get(item.code) || { code: item.code, count: 0, impact: item.impact };
      entry.count += 1;
      counts.set(item.code, entry);
    });
  });
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || String(a.code).localeCompare(String(b.code)))
    .slice(0, limit)
    .map((entry) => ({
      ...entry,
      label: themeLabelForCode(entry.code)
    }));
};

export const buildExecutiveNarrative = ({ listedCount, winsCount, themes, withAutoFormat }) => {
  const parts = [];
  if (listedCount === 0) {
    return "No Cloudinary images or videos were found in the list. Other media on the page are counted in the overview. Based on publicly visible page HTML and image links—not a full site crawl.";
  }
  if (winsCount > 0 && winsCount >= listedCount / 2) {
    parts.push(`Many of the ${listedCount} Cloudinary items on this page already look solid (${winsCount} with no urgent fixes).`);
  } else if (winsCount > 0) {
    parts.push(`Of ${listedCount} Cloudinary items, ${winsCount} already look good with no urgent fixes.`);
  } else {
    parts.push(`We reviewed ${listedCount} Cloudinary image(s) and video(s) on this page.`);
  }
  if (withAutoFormat > 0 && withAutoFormat >= listedCount / 2) {
    parts.push("Many already use automatic format or quality settings.");
  }
  if (themes.length) {
    const top = themes[0];
    parts.push(`Top opportunity: ${top.label.toLowerCase()} (${top.count} item${top.count === 1 ? "" : "s"}).`);
  } else {
    parts.push("No major improvement themes stood out beyond optional notes.");
  }
  parts.push("Based on publicly visible page HTML and image links—not a full site crawl. Open an item to measure file sizes.");
  return parts.join(" ");
};

export const buildCustomerSummaryText = ({ pageUrl, summary, assets }) => {
  const lines = [];
  lines.push("Cloudinary Media Analyzer — customer summary");
  lines.push(`Scanned: ${pageUrl}`);
  lines.push("");
  lines.push(summary.narrative || "");
  lines.push("");
  lines.push(`Already looking good: ${summary.winsCount ?? 0}`);
  lines.push(`Suggested improvements (finding count): ${summary.issueCount ?? 0}`);
  lines.push("");
  if (summary.themes?.length) {
    lines.push("Top opportunities:");
    summary.themes.forEach((theme) => {
      lines.push(`- ${theme.label} (${theme.count}) · ${impactLabel(theme.impact)}`);
    });
    lines.push("");
  }
  const listed = assets.filter((a) => a.classification === "cloudinary" || a.classification === "custom_origin");
  const needingWork = listed.filter((asset) =>
    asset.analysis.findings.some((f) => f.severity === "error" || f.severity === "warning")
  );
  lines.push("Items that need improvement:");
  if (!needingWork.length) {
    lines.push("- None flagged with urgent recommendations.");
  } else {
    needingWork.forEach((asset) => {
      const name = (() => {
        const segments = asset.analysis?.parsed?.assetSegments;
        if (segments?.length) {
          const withoutVersion = segments.filter((segment) => !/^v\d+$/.test(segment));
          return withoutVersion[withoutVersion.length - 1] || segments[segments.length - 1];
        }
        return asset.url;
      })();
      lines.push(`- ${name}`);
      sortFindingsForWalkthrough(asset.analysis.findings)
        .filter((f) => f.severity === "error" || f.severity === "warning")
        .forEach((f) => {
          lines.push(`  · ${f.title}`);
          lines.push(`    Impact: ${impactLabel(f.impact)}`);
          lines.push(`    Why: ${f.why}`);
          lines.push(`    Who can usually fix this: ${fixOwnerLabel(f.fixOwner)}`);
          lines.push(`    What to do: ${f.action}`);
        });
    });
  }
  return `${lines.join("\n")}\n`;
};
