/**
 * Best-practice recommendations and suggested delivery URLs.
 */

import { DEMO_FETCH_CLOUD } from "./detect.js";
import {
  buildOriginalDeliveryUrl,
  isDprAuto,
  isDprToken,
  isFormatAuto,
  isHeightAutoToken,
  isQualityAuto,
  isWidthAutoToken,
  isNumericWidthToken,
  normalizeOptimizationOrder,
  rebuildDeliveryUrl,
  tryParseCloudinaryUrl
} from "./parse-url.js";

const finding = (severity, code, message, { docsUrl = "" } = {}) => ({
  severity,
  code,
  message,
  docsUrl
});

const hasAny = (tokens, predicate) => tokens.some(predicate);

const buildSuggestedSegments = (transformationSegments) => {
  const withoutBadHeight = transformationSegments
    .map((segment) => segment
      .split(",")
      .filter((token) => !isHeightAutoToken(token))
      .map((token) => (isDprToken(token) && !isDprAuto(token) ? "dpr_auto" : token))
      .join(","))
    .filter(Boolean);
  return normalizeOptimizationOrder(withoutBadHeight);
};

export const analyzeCloudinaryAsset = (url) => {
  const parsed = tryParseCloudinaryUrl(url);
  if (!parsed) {
    return {
      parsed: null,
      findings: [finding("info", "unparsed", "Cloudinary-like URL could not be fully parsed.")],
      suggestedUrl: null,
      originalUrl: null,
      score: 10,
      canRewrite: false
    };
  }

  const findings = [];
  const { tokens, resourceType, deliveryType, isSigned, transformationSegments } = parsed;
  const canRewrite = !isSigned;

  if (isSigned) {
    findings.push(finding(
      "info",
      "signed",
      "Signed, private, or authenticated delivery detected. URL rewriting is skipped."
    ));
  }

  const hasFAuto = hasAny(tokens, isFormatAuto);
  const hasQAuto = hasAny(tokens, isQualityAuto);

  if (!hasFAuto) {
    findings.push(finding(
      "error",
      "missing_f_auto",
      "Missing f_auto. Automatic format selection usually reduces bytes without quality loss.",
      { docsUrl: "https://cloudinary.com/documentation/image_optimization#automatic_format_selection_f_auto" }
    ));
  }
  if (!hasQAuto) {
    findings.push(finding(
      "error",
      "missing_q_auto",
      "Missing q_auto. Automatic quality tuning is a Cloudinary best practice for delivery.",
      { docsUrl: "https://cloudinary.com/documentation/image_optimization#automatic_quality_and_encoding_settings" }
    ));
  }

  if (hasFAuto || hasQAuto) {
    const normalized = normalizeOptimizationOrder(transformationSegments);
    if (normalized.join("/") !== transformationSegments.join("/")) {
      findings.push(finding(
        "warning",
        "optimize_order",
        "Place f_auto and q_auto at the end of the transformation chain for predictable caching and best-practice delivery."
      ));
    }
  }

  if (hasAny(tokens, isHeightAutoToken)) {
    findings.push(finding(
      "error",
      "h_auto",
      "h_auto is not supported. Use an aspect ratio for delivery and CSS height: auto for layout.",
      { docsUrl: "https://cloudinary.com/documentation/transformation_reference#h_height" }
    ));
  }

  const fixedDpr = tokens.find((token) => isDprToken(token) && !isDprAuto(token));
  if (fixedDpr) {
    findings.push(finding(
      "warning",
      "fixed_dpr",
      `Hard-coded ${fixedDpr} can over- or under-deliver pixels. Prefer dpr_auto with client-hint delegation when possible.`,
      { docsUrl: "https://cloudinary.com/documentation/responsive_server_side_client_hints#automatic_pixel_density_detection" }
    ));
  }

  const largeWidth = tokens.find((token) => {
    if (!isNumericWidthToken(token)) return false;
    return Number(token.slice(2)) >= 2000;
  });
  if (largeWidth && !hasAny(tokens, isWidthAutoToken)) {
    findings.push(finding(
      "warning",
      "large_fixed_width",
      `${largeWidth} is a large fixed width. Consider c_limit with a smaller max width or w_auto for fluid layouts.`,
      { docsUrl: "https://cloudinary.com/documentation/responsive_images" }
    ));
  }

  if (deliveryType === "fetch" && !hasFAuto && !hasQAuto) {
    findings.push(finding(
      "warning",
      "fetch_unoptimized",
      "Fetch delivery without f_auto/q_auto leaves remote assets unoptimized at the edge."
    ));
  }

  if (resourceType === "video" && (!hasFAuto || !hasQAuto)) {
    findings.push(finding(
      "warning",
      "video_optimization",
      "Video delivery benefits from automatic format/quality when your workflow supports it.",
      { docsUrl: "https://cloudinary.com/documentation/video_optimization" }
    ));
  }

  if (tokens.some((token) => /^t_/.test(token))) {
    findings.push(finding(
      "info",
      "named_transformation",
      "Named transformation detected. Inspect the named transformation definition for embedded optimization settings."
    ));
  }

  if (!tokens.length && resourceType === "image" && deliveryType === "upload") {
    findings.push(finding(
      "warning",
      "no_transforms",
      "No transformations on delivery. At minimum, add f_auto and q_auto."
    ));
  }

  const suggestedSegments = buildSuggestedSegments(transformationSegments);
  const finalSuggested = canRewrite ? rebuildDeliveryUrl(parsed, suggestedSegments) : null;
  const actionable = findings.some((item) => item.severity === "error" || item.severity === "warning");
  const suggestedUrl = canRewrite && finalSuggested && (finalSuggested !== parsed.raw || actionable)
    ? finalSuggested
    : null;

  const score = Math.min(100, findings.reduce((sum, item) => {
    if (item.severity === "error") return sum + 30;
    if (item.severity === "warning") return sum + 20;
    return sum + 10;
  }, 0));

  return {
    parsed,
    findings,
    suggestedUrl: suggestedUrl && suggestedUrl !== parsed.raw ? suggestedUrl : (actionable ? suggestedUrl : null),
    originalUrl: buildOriginalDeliveryUrl(parsed),
    score,
    canRewrite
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
  const findings = [
    finding(
      "warning",
      "not_cloudinary",
      "This asset is not delivered by Cloudinary. Delivering through Cloudinary with f_auto and q_auto typically reduces bytes and unlocks transformations.",
      { docsUrl: "https://cloudinary.com/documentation/fetch_remote_images" }
    )
  ];
  if (!suggestedUrl) {
    findings.push(finding("info", "no_fetch", "Could not build a Cloudinary fetch URL for this asset."));
  }
  return {
    parsed: null,
    findings,
    suggestedUrl,
    originalUrl: url,
    score: 40,
    canRewrite: Boolean(suggestedUrl)
  };
};

export const analyzeAsset = (asset) => {
  if (asset.classification === "cloudinary" || asset.classification === "custom_origin") {
    return analyzeCloudinaryAsset(asset.url);
  }
  if (asset.classification === "data") {
    return {
      parsed: null,
      findings: [finding("info", "data_uri", "Inline data URIs are skipped for migration and size comparison.")],
      suggestedUrl: null,
      originalUrl: null,
      score: 0,
      canRewrite: false
    };
  }
  return analyzeNonCloudinaryAsset(asset.url, { mediaType: asset.mediaType });
};
