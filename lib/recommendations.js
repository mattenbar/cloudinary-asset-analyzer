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
  isNumericHeightToken,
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
  missing_lazy_below_fold: "Below-the-fold images not lazy-loaded",
  missing_fetchpriority_lcp: "Hero images missing fetchpriority=high",
  missing_width_height: "Images missing width/height attributes",
  picture_art_direction: "Hard crops without art-direction (<picture>)",
  missing_responsive_markup: "Missing responsive srcset/sizes",
  fixed_dpr: "Fixed screen density settings",
  missing_dpr_auto: "Not using automatic pixel density",
  missing_client_hints_path: "No responsive delivery / Client Hints path",
  video_optimization: "Unoptimized video delivery",
  video_no_streaming: "Progressive video instead of adaptive streaming",
  missing_alt: "Missing image descriptions (alt text)",
  seo_social_image: "Social share (OG/Twitter) images need optimization",
  duplicate_derivatives: "Same asset delivered many ways",
  not_cloudinary: "Media not on Cloudinary",
  optimize_order: "Format and quality settings should come last",
  named_transformation: "Uses a named transformation",
  signed: "Signed or private delivery URL",
  unparsed: "Unrecognized Cloudinary URL pattern"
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
 * Build suggested transformation segments: strip h_auto, fix/add dpr_auto, replace hardcoded f/q,
 * add g_auto for fill-like crops without gravity, end with f_auto/q_auto.
 */
export const buildSuggestedSegments = (transformationSegments, {
  addGravityAuto = false,
  addDprAuto = false
} = {}) => {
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

  const hasDpr = segments.some((segment) => segment.split(",").some(isDprToken));
  if (addDprAuto && !hasDpr) {
    segments = [...segments, "dpr_auto"];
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
  "missing_lazy_below_fold",
  "missing_fetchpriority_lcp",
  "missing_responsive_markup",
  "large_fixed_width",
  "h_auto",
  "fixed_dpr",
  "seo_social_image",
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
      "Responsive delivery and Client Hints were not detected",
      "Large fixed widths without responsive helpers or Client Hints often mean every device downloads the same oversized image, and automatic density (dpr_auto) cannot adapt per device.",
      "A developer can add responsive markup (srcset/sizes), Cloudinary’s browser helper, and—when useful—HTTP Client Hints (Accept-CH for DPR/Width) so automatic width and density work.",
      {
        impact: IMPACT.SPEED,
        fixOwner: FIX_OWNER.DEVELOPER,
        docsUrl: "https://cloudinary.com/documentation/responsive_server_side_client_hints"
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
        "Keep size and crop settings first; end the URL with automatic format and quality as separate components (f_auto/q_auto).",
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
      "Switch to automatic density (dpr_auto) so each device gets the right sharpness without extra weight. Pair it with Client Hints or Cloudinary’s responsive helper so the browser can report its density.",
      {
        impact: IMPACT.SPEED,
        fixOwner: FIX_OWNER.DEVELOPER,
        docsUrl: "https://cloudinary.com/documentation/responsive_server_side_client_hints#automatic_pixel_density_detection"
      }
    ));
  } else if (resourceType === "image" && !hasAny(tokens, isDprToken)) {
    findings.push(finding(
      helperStatus === "detected" ? "warning" : "info",
      "missing_dpr_auto",
      "Automatic pixel density isn’t set",
      "Without dpr_auto, high-resolution phones may get soft images, or you may over-serve 2× files to every screen when you hard-code density elsewhere.",
      "Add automatic density (dpr_auto) on image delivery URLs, and enable Client Hints (Accept-CH) or Cloudinary’s responsive browser helper so DPR is known at delivery time.",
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
      "Add automatic format and quality as the last components on the fetch URL (f_auto/q_auto).",
      { impact: IMPACT.BANDWIDTH, fixOwner: FIX_OWNER.DEVELOPER }
    ));
  }

  if (resourceType === "video" && (!hasFAuto || !hasQAuto)) {
    findings.push(finding(
      strongerFormatQuality ? "info" : "warning",
      "video_optimization",
      "Video format and quality can be tightened",
      "Unoptimized video formats and quality settings increase startup time and data use for viewers.",
      "When your setup allows it, append automatic format and quality (f_auto/q_auto) at the end of the video delivery URL.",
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
      "This URL uses a named transformation",
      "Named transformations are great for reusable crops, sizes, and effects—but f_auto and q_auto are not effective inside a named definition (the CDN needs them visible on the URL).",
      "Keep sizing and visual settings in the named transformation, then chain f_auto/q_auto after it in delivery URLs (for example t_your_preset/f_auto/q_auto).",
      {
        impact: IMPACT.BANDWIDTH,
        fixOwner: FIX_OWNER.EITHER,
        docsUrl: "https://cloudinary.com/documentation/named_transformations"
      }
    ));
  }

  if (!tokens.length && resourceType === "image" && deliveryType === "upload") {
    findings.push(finding(
      "warning",
      "no_transforms",
      "No optimizations on this delivery link",
      "The full original file is being delivered without automatic format, quality, or resizing.",
      "At least append automatic format and quality (f_auto/q_auto) at the end of the URL. Also consider limiting width for the layout.",
      { impact: IMPACT.BANDWIDTH, fixOwner: FIX_OWNER.DEVELOPER }
    ));
  }

  // HTML-aware findings
  if (htmlContext?.tag === "img") {
    const loading = (htmlContext.loading || "").toLowerCase();
    const fetchPriority = (htmlContext.fetchPriority || "").toLowerCase();
    const isEarlyImage = typeof htmlContext.domOrder === "number" && htmlContext.domOrder < 2;
    const isLaterImage = typeof htmlContext.domOrder === "number" && htmlContext.domOrder >= 2;

    if (loading === "lazy" && isEarlyImage) {
      findings.push(finding(
        "warning",
        "lazy_lcp_risk",
        "An early image is set to load late",
        "Lazy-loading a hero or above-the-fold image can delay the main visual and hurt page-speed scores.",
        "Remove lazy loading from the first important images (or set loading to eager) so the main picture can appear quickly.",
        { impact: IMPACT.SPEED, fixOwner: FIX_OWNER.DEVELOPER }
      ));
    }

    if (isEarlyImage && fetchPriority !== "high") {
      findings.push(finding(
        "warning",
        "missing_fetchpriority_lcp",
        "The likely main image isn’t prioritized for download",
        "Browsers share bandwidth across many requests. Without fetchpriority=\"high\" on the primary above-the-fold image, the Largest Contentful Paint image can start later than it should.",
        "On the first important <img> (usually the hero), set fetchpriority=\"high\" and avoid loading=\"lazy\".",
        {
          impact: IMPACT.SPEED,
          fixOwner: FIX_OWNER.DEVELOPER,
          docsUrl: "https://web.dev/articles/fetch-priority"
        }
      ));
    }

    if (isLaterImage && loading !== "lazy") {
      const heavyLater = (widthValue !== null && widthValue >= 600)
        || !hasSizingTransform(tokens)
        || (veryLargeWidth != null);
      findings.push(finding(
        heavyLater ? "warning" : "info",
        "missing_lazy_below_fold",
        "A later image isn’t lazy-loaded",
        "Images further down the page still compete for bandwidth if they load eagerly, which can slow the first paint of content above the fold.",
        "Add loading=\"lazy\" to below-the-fold images so the browser defers them until they approach the viewport.",
        { impact: IMPACT.SPEED, fixOwner: FIX_OWNER.DEVELOPER }
      ));
    }

    if (htmlContext.attrWidth == null || htmlContext.attrHeight == null) {
      findings.push(finding(
        "info",
        "missing_width_height",
        "This image tag is missing width or height",
        "Without width and height attributes (or equivalent CSS aspect-ratio), the layout can jump when the image arrives—hurting CLS and looking unpolished.",
        "Set width and height attributes on the <img> to the display size (or intrinsic ratio) so the browser can reserve space.",
        { impact: IMPACT.SPEED, fixOwner: FIX_OWNER.DEVELOPER }
      ));
    }

    if (
      hasAny(tokens, isFillLikeCrop)
      && hasAny(tokens, isNumericWidthToken)
      && hasAny(tokens, isNumericHeightToken)
      && !htmlContext.inPicture
    ) {
      findings.push(finding(
        "info",
        "picture_art_direction",
        "A fixed hard crop may need art direction",
        "Fill crops with both width and height lock one framing for every screen. Mobile and desktop often need different crops or orientations.",
        "Consider a <picture> element with alternate Cloudinary crops (or different named transformations) per breakpoint, still ending each URL with f_auto/q_auto.",
        {
          impact: IMPACT.VISUAL,
          fixOwner: FIX_OWNER.DEVELOPER,
          docsUrl: "https://cloudinary.com/documentation/responsive_images#art_direction"
        }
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
        "Ask a developer to add responsive image markup (srcset and sizes), Cloudinary responsive delivery, and ideally Client Hints so width and density can adapt automatically.",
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

  if (htmlContext?.tag === "meta" && resourceType === "image") {
    const socialLabel = htmlContext.seoKind === "twitter:image" ? "Twitter" : "Open Graph";
    const hasSocialSize = widthValue != null && widthValue >= 600;
    if (!hasFAuto || !hasQAuto || hasHardcodedFormat || hasHardcodedQuality || !hasSocialSize) {
      findings.push(finding(
        (!hasFAuto || !hasQAuto || hasHardcodedFormat || hasHardcodedQuality) ? "warning" : "info",
        "seo_social_image",
        `${socialLabel} share image can be optimized`,
        "Social preview images are often delivered as full originals or older formats. That slows link unfurls and can look soft when platforms crop to a 1.91:1 card.",
        "Deliver a share crop around 1200×630 with c_fill,g_auto (and dpr_auto when appropriate), and always end the URL with f_auto/q_auto.",
        {
          impact: IMPACT.BANDWIDTH,
          fixOwner: FIX_OWNER.EITHER,
          docsUrl: "https://cloudinary.com/documentation/image_optimization"
        }
      ));
    }
  }

  const suggestedSegments = canRewrite
    ? buildSuggestedSegments(transformationSegments, {
      addGravityAuto: needsGravity,
      addDprAuto: resourceType === "image"
    })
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
  return `https://res.cloudinary.com/${DEMO_FETCH_CLOUD}/${type}/fetch/f_auto/q_auto/${encodeURIComponent(absolute.href)}`;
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
      "Upload it to Cloudinary, or serve it via Cloudinary fetch, then append f_auto/q_auto at the end of the delivery URL.",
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
  "Prefer one shared delivery pattern per use case. Named transformations can hold shared crop/size settings; always chain f_auto/q_auto after the named transform in the URL.",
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

const GENERAL_SUGGESTION_LIMIT = 5;

const hasThemeCode = (themes, ...codes) => themes.some((theme) => codes.includes(theme.code));

const themeAssetCount = (themes, ...codes) => themes
  .filter((theme) => codes.includes(theme.code))
  .reduce((sum, theme) => sum + theme.count, 0);

const findingAssetCount = (assets = [], ...codes) => {
  let count = 0;
  assets.forEach((asset) => {
    (asset.analysis?.findings || []).forEach((item) => {
      if (codes.includes(item.code)) count += 1;
    });
  });
  return count;
};

const generalSuggestion = (code, title, why, action, {
  docsUrl = "",
  impact = IMPACT.BANDWIDTH
} = {}) => ({
  code,
  title,
  why,
  action,
  docsUrl,
  impact
});

/**
 * Page-level CSM playbook tips (not tied to one asset), selected from scan signals.
 */
export const buildGeneralSuggestions = ({
  helper,
  total = 0,
  other = 0,
  cloudinary = 0,
  customOrigin = 0,
  withAutoFormat = 0,
  themes = [],
  assets = []
} = {}) => {
  const tips = [];
  const listedCount = cloudinary + customOrigin;
  const status = helper?.status || "unknown";

  if (status === "missing") {
    tips.push(generalSuggestion(
      "adopt_responsive_helper",
      "Add Client Hints and Cloudinary’s responsive browser helper",
      "This page does not appear to load Cloudinary’s JavaScript responsive tools. Without them—and without HTTP Client Hints—automatic width (w_auto) and density (dpr_auto) cannot adapt per device.",
      "Have a developer (1) add responsive markup (srcset/sizes), (2) load Cloudinary’s responsive JavaScript helper or SDK breakpoints where useful, and (3) enable Client Hints (Accept-CH for DPR, Width, and Viewport-Width) so dpr_auto and server-side responsive delivery work.",
      {
        impact: IMPACT.SPEED,
        docsUrl: "https://cloudinary.com/documentation/responsive_server_side_client_hints"
      }
    ));
  }

  if (other >= 3 || (total > 0 && other / total >= 0.2)) {
    tips.push(generalSuggestion(
      "migrate_off_platform",
      "Move more images and videos onto Cloudinary",
      `${other} media file${other === 1 ? "" : "s"} on this page are not served from Cloudinary, so they miss automatic format, quality, and CDN delivery.`,
      "Prioritize uploading high-traffic or large assets to Cloudinary, or deliver them with Cloudinary fetch plus f_auto/q_auto. For residual third-party origins, ask your Cloudinary team whether Media Optimizer fits.",
      {
        impact: IMPACT.BANDWIDTH,
        docsUrl: "https://cloudinary.com/documentation/uploading_assets"
      }
    ));
  }

  const lowAutoFormat = listedCount > 0 && withAutoFormat < listedCount / 2;
  if (
    lowAutoFormat
    || hasThemeCode(themes, "missing_f_auto", "missing_q_auto", "no_transforms", "fetch_unoptimized", "video_optimization")
  ) {
    tips.push(generalSuggestion(
      "default_f_auto_q_auto",
      "Make automatic format and quality the delivery default",
      "Many Cloudinary URLs on this page skip automatic format or quality, so browsers may download heavier files than needed.",
      "Append f_auto/q_auto as the last components on delivery URLs and in templates/SDKs. If you use named transformations, chain them after the named transform (t_your_preset/f_auto/q_auto)—do not put f_auto or q_auto inside the named definition, or the CDN cannot apply them correctly. If your plan supports it, also enable Automatic format/quality in account optimization defaults.",
      {
        impact: IMPACT.BANDWIDTH,
        docsUrl: "https://cloudinary.com/documentation/image_optimization#automatic_format_selection_f_auto"
      }
    ));
  }

  if (
    hasThemeCode(themes, "missing_responsive_markup", "missing_dpr_auto", "fixed_dpr")
    || findingAssetCount(assets, "missing_client_hints_path", "missing_dpr_auto") > 0
  ) {
    tips.push(generalSuggestion(
      "responsive_delivery",
      "Standardize responsive delivery with Client Hints",
      "Several assets lack srcset/sizes, automatic density, or a responsive delivery path, which often means phones download the same large file as desktops—or soft images on retina screens.",
      "Define a page pattern with responsive markup (srcset and sizes), dpr_auto on delivery URLs, Cloudinary’s browser helper when helpful, and Accept-CH Client Hints so width and DPR are known when the image is requested.",
      {
        impact: IMPACT.SPEED,
        docsUrl: "https://cloudinary.com/documentation/responsive_server_side_client_hints"
      }
    ));
  }

  if (hasThemeCode(themes, "video_no_streaming") || findingAssetCount(assets, "video_no_streaming") > 0) {
    tips.push(generalSuggestion(
      "video_adaptive",
      "Prefer adaptive streaming for video",
      "Video on this page is delivered progressively rather than with an adaptive streaming profile, which can delay start time on slower connections.",
      "Ask engineering to enable adaptive bitrate streaming (streaming profiles / HLS or DASH) for primary videos where the plan supports it.",
      {
        impact: IMPACT.VIDEO,
        docsUrl: "https://cloudinary.com/documentation/video_manipulation_and_delivery#adaptive_bitrate_streaming"
      }
    ));
  }

  if (themeAssetCount(themes, "hardcoded_format", "hardcoded_quality", "no_transforms") >= 2) {
    tips.push(generalSuggestion(
      "named_transforms",
      "Centralize resize and crop with named transformations",
      "Delivery settings look inconsistent across assets (fixed formats/quality or missing transforms), which is hard to maintain page by page.",
      "Create a small set of named transformations for common crop/size use cases (hero, thumbnail, product). Keep f_auto and q_auto out of those definitions—append them on the URL after the named transform (t_hero/f_auto/q_auto).",
      {
        impact: IMPACT.BANDWIDTH,
        docsUrl: "https://cloudinary.com/documentation/named_transformations"
      }
    ));
  }

  if (findingAssetCount(assets, "duplicate_derivatives") > 0) {
    tips.push(generalSuggestion(
      "dedupe_derivatives",
      "Consolidate how the same assets are delivered",
      "The same Cloudinary public ID appears with multiple different transformation sets, which can confuse caching and make governance harder.",
      "Pick a preferred crop/size pattern per use case (named transformations help) and clean up one-off URL variants. Always chain f_auto/q_auto after shared transforms.",
      {
        impact: IMPACT.BANDWIDTH,
        docsUrl: "https://cloudinary.com/documentation/managing_assets"
      }
    ));
  }

  return tips.slice(0, GENERAL_SUGGESTION_LIMIT);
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

const assetDisplayName = (asset) => {
  const segments = asset.analysis?.parsed?.assetSegments;
  if (segments?.length) {
    const withoutVersion = segments.filter((segment) => !/^v\d+$/.test(segment));
    return withoutVersion[withoutVersion.length - 1] || segments[segments.length - 1];
  }
  return asset.url;
};

const escapeSummaryHtml = (value) => String(value ?? "")
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

const groupFindingsByCode = (assets) => {
  const listed = assets.filter((a) => a.classification === "cloudinary" || a.classification === "custom_origin");
  const grouped = new Map();
  listed.forEach((asset) => {
    const name = assetDisplayName(asset);
    sortFindingsForWalkthrough(asset.analysis.findings)
      .filter((f) => f.severity === "error" || f.severity === "warning")
      .forEach((f) => {
        const entry = grouped.get(f.code) || {
          code: f.code,
          title: f.title,
          why: f.why,
          action: f.action,
          impact: f.impact,
          fixOwner: f.fixOwner,
          docsUrl: f.docsUrl,
          assets: []
        };
        if (!entry.assets.includes(name)) entry.assets.push(name);
        grouped.set(f.code, entry);
      });
  });
  return [...grouped.values()].sort((a, b) => {
    const byCount = b.assets.length - a.assets.length;
    if (byCount !== 0) return byCount;
    return String(a.title).localeCompare(String(b.title));
  });
};

/**
 * Self-contained HTML customer walkthrough summary — opens in any browser.
 * Findings are grouped so repeated issues aren’t restated per asset.
 */
export const buildCustomerSummaryText = ({ pageUrl, summary, assets }) => {
  const safeUrl = escapeSummaryHtml(pageUrl);
  const narrative = escapeSummaryHtml(summary.narrative || "No walkthrough narrative available.");
  const wins = summary.winsCount ?? 0;
  const issues = summary.issueCount ?? 0;
  const listedCount = (summary.cloudinary ?? 0) + (summary.customOrigin ?? 0);
  const other = summary.other ?? 0;
  const groups = groupFindingsByCode(assets);

  const themesHtml = summary.themes?.length
    ? `<ol class="themes">${summary.themes.map((theme) => {
      const countLabel = theme.count === 1 ? "1 item" : `${theme.count} items`;
      return `<li><strong>${escapeSummaryHtml(theme.label)}</strong>
        <span>${escapeSummaryHtml(countLabel)} · ${escapeSummaryHtml(impactLabel(theme.impact))}</span></li>`;
    }).join("")}</ol>`
    : "<p class=\"muted\">No major improvement themes stood out.</p>";

  const suggestionsHtml = summary.generalSuggestions?.length
    ? summary.generalSuggestions.map((tip, index) => `
      <article class="card">
        <h3>${index + 1}. ${escapeSummaryHtml(tip.title)}</h3>
        ${tip.impact ? `<p class="meta"><span>Impact</span> ${escapeSummaryHtml(impactLabel(tip.impact))}</p>` : ""}
        ${tip.why ? `<p><strong>Why:</strong> ${escapeSummaryHtml(tip.why)}</p>` : ""}
        ${tip.action ? `<p><strong>What to do:</strong> ${escapeSummaryHtml(tip.action)}</p>` : ""}
        ${tip.docsUrl ? `<p class="docs"><a href="${escapeSummaryHtml(tip.docsUrl)}" target="_blank" rel="noreferrer">Cloudinary docs</a></p>` : ""}
      </article>`).join("")
    : "";

  const findingsHtml = groups.length
    ? groups.map((group, index) => {
      const countLabel = group.assets.length === 1 ? "1 asset" : `${group.assets.length} assets`;
      return `
      <article class="card">
        <h3>${index + 1}. ${escapeSummaryHtml(group.title)}</h3>
        <p class="meta">
          <span>Affected</span> ${escapeSummaryHtml(countLabel)}
          <span>Impact</span> ${escapeSummaryHtml(impactLabel(group.impact))}
          <span>Usually fixed by</span> ${escapeSummaryHtml(fixOwnerLabel(group.fixOwner))}
        </p>
        ${group.why ? `<p><strong>Why:</strong> ${escapeSummaryHtml(group.why)}</p>` : ""}
        ${group.action ? `<p><strong>What to do:</strong> ${escapeSummaryHtml(group.action)}</p>` : ""}
        ${group.docsUrl ? `<p class="docs"><a href="${escapeSummaryHtml(group.docsUrl)}" target="_blank" rel="noreferrer">Cloudinary docs</a></p>` : ""}
        <p class="assets-label">Assets</p>
        <ul class="assets">${group.assets.map((name) => `<li><code>${escapeSummaryHtml(name)}</code></li>`).join("")}</ul>
      </article>`;
    }).join("")
    : "<p class=\"muted\">None flagged with urgent recommendations.</p>";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Cloudinary Media Analyzer — Customer Summary</title>
  <style>
    :root {
      --ink: #152033;
      --muted: #5b6578;
      --line: #d7dce6;
      --bg: #f4f6fa;
      --card: #ffffff;
      --accent: #3448c5;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      color: var(--ink);
      background: var(--bg);
      font: 16px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }
    .wrap {
      max-width: 820px;
      margin: 0 auto;
      padding: 32px 20px 48px;
    }
    header {
      margin-bottom: 28px;
      padding-bottom: 20px;
      border-bottom: 1px solid var(--line);
    }
    h1 {
      margin: 0 0 8px;
      font-size: 1.65rem;
      line-height: 1.25;
    }
    h2 {
      margin: 32px 0 12px;
      font-size: 1.15rem;
    }
    h3 {
      margin: 0 0 8px;
      font-size: 1.02rem;
    }
    p { margin: 0 0 10px; }
    .scanned a {
      color: var(--accent);
      word-break: break-all;
      text-decoration: none;
      font-weight: 600;
    }
    .scanned a:hover { text-decoration: underline; }
    .lede { color: var(--ink); }
    .muted { color: var(--muted); }
    .caption {
      margin: 0 0 14px;
      color: var(--muted);
      font-size: 0.92rem;
    }
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 10px;
      margin: 18px 0 8px;
    }
    .stat {
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 14px 16px;
    }
    .stat span {
      display: block;
      color: var(--muted);
      font-size: 0.78rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      margin-bottom: 4px;
    }
    .stat strong {
      font-size: 1.35rem;
    }
    .themes {
      margin: 0;
      padding-left: 1.25rem;
    }
    .themes li {
      margin-bottom: 8px;
    }
    .themes span {
      display: block;
      color: var(--muted);
      font-size: 0.92rem;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 16px 18px;
      margin-bottom: 12px;
    }
    .meta {
      display: flex;
      flex-wrap: wrap;
      gap: 8px 14px;
      color: var(--muted);
      font-size: 0.92rem;
    }
    .meta span {
      font-weight: 700;
      color: var(--ink);
      margin-right: 4px;
    }
    .docs a {
      color: var(--accent);
      font-weight: 600;
      text-decoration: none;
    }
    .docs a:hover { text-decoration: underline; }
    .assets-label {
      margin: 12px 0 6px;
      font-size: 0.78rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: var(--muted);
    }
    .assets {
      margin: 0;
      padding: 0;
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .assets code {
      font: 0.9rem/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      background: #eef1f7;
      padding: 2px 6px;
      border-radius: 6px;
      word-break: break-all;
    }
    footer {
      margin-top: 36px;
      padding-top: 16px;
      border-top: 1px solid var(--line);
      color: var(--muted);
      font-size: 0.88rem;
    }
    @media print {
      body { background: #fff; }
      .wrap { max-width: none; padding: 0; }
      .card, .stat { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>Cloudinary Media Analyzer — Customer Summary</h1>
      <p class="scanned">Scanned <a href="${safeUrl}">${safeUrl}</a></p>
    </header>

    <section>
      <h2>Walkthrough summary</h2>
      <p class="lede">${narrative}</p>
      <div class="stats">
        <div class="stat"><span>Already looking good</span><strong>${wins}</strong></div>
        <div class="stat"><span>Suggested improvements</span><strong>${issues}</strong></div>
        <div class="stat"><span>Cloudinary in list</span><strong>${listedCount}</strong></div>
        <div class="stat"><span>Not Cloudinary</span><strong>${other}</strong></div>
      </div>
    </section>

    <section>
      <h2>Top opportunities</h2>
      ${themesHtml}
    </section>

    ${suggestionsHtml ? `
    <section>
      <h2>General suggestions</h2>
      <p class="caption">Account and delivery practices a CSM might recommend—not tied to one asset.</p>
      ${suggestionsHtml}
    </section>` : ""}

    <section>
      <h2>Items that need improvement</h2>
      ${groups.length ? "<p class=\"caption\">Findings are grouped so the same issue is explained once. Each section lists the affected assets.</p>" : ""}
      ${findingsHtml}
    </section>

    <footer>
      Generated by Cloudinary Media Analyzer. Based on publicly visible page HTML and media links—not a full site crawl.
      Double-click this file to open it in any web browser. Use Print → Save as PDF if you need a PDF copy.
    </footer>
  </div>
</body>
</html>
`;
};
