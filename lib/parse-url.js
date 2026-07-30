/**
 * Cloudinary delivery URL parsing for image and video delivery types.
 */

const TRANSFORM_KEYS = new Set([
  "a", "ac", "af", "ar", "b", "bo", "br", "c", "co", "cs", "d", "dl", "dn", "dpr",
  "du", "e", "eo", "f", "fl", "fn", "fps", "g", "h", "if", "ki", "l", "o", "p",
  "pg", "q", "r", "so", "sp", "t", "u", "vc", "vs", "w", "x", "y", "z"
]);

export const looksLikeTransformationSegment = (segment) => {
  if (/^s--.+--$/.test(segment)) return true;
  return segment.split(",").every((token) => {
    if (!token || token.startsWith("$")) return true;
    const separator = token.indexOf("_");
    return separator > 0 && TRANSFORM_KEYS.has(token.slice(0, separator).toLowerCase());
  });
};

export const isFormatAuto = (token) => /^f_auto(?:$|:)/.test(token);
export const isQualityAuto = (token) => /^q_auto(?:$|:)/.test(token);
export const isFormatToken = (token) => /^f_/.test(token);
export const isQualityToken = (token) => /^q_/.test(token);
export const isDprToken = (token) => /^dpr_/.test(token);
export const isDprAuto = (token) => /^dpr_auto(?:$|:)/.test(token);
export const isWidthAutoToken = (token) => /^w_auto(?:$|:)/.test(token);
export const isHeightAutoToken = (token) => /^h_auto(?:$|:)/.test(token);
export const isNumericWidthToken = (token) => /^w_\d+(?:\.\d+)?$/.test(token);
export const isNumericHeightToken = (token) => /^h_\d+(?:\.\d+)?$/.test(token);
export const isCropToken = (token) => /^c_(fill|thumb|crop|fit|limit|scale|pad|imagga_crop|imagga_scale|lfill|lpad|mfit|mpad)$/i.test(token);
export const isFillLikeCrop = (token) => /^c_(fill|thumb|crop|lfill)$/i.test(token);
export const isGravityToken = (token) => /^g_/.test(token);
export const isNamedTransformToken = (token) => /^t_/.test(token);
export const isStreamingProfileToken = (token) => /^sp_/.test(token);
export const isSignedSegment = (segment) => /^s--.+--$/.test(segment);

export const hasSizingTransform = (tokens = []) => tokens.some((token) =>
  isNumericWidthToken(token)
  || isNumericHeightToken(token)
  || isWidthAutoToken(token)
  || isCropToken(token)
  || isNamedTransformToken(token)
);

export const numericWidthFromTokens = (tokens = []) => {
  const token = tokens.find(isNumericWidthToken);
  return token ? Number(token.slice(2)) : null;
};

export const numericHeightFromTokens = (tokens = []) => {
  const token = tokens.find(isNumericHeightToken);
  return token ? Number(token.slice(2)) : null;
};

/** Stable public id key without version segment for duplicate grouping. */
export const publicIdKey = (parsed) => {
  if (!parsed?.assetSegments?.length) return null;
  const withoutVersion = parsed.assetSegments.filter((segment) => !/^v\d+$/.test(segment));
  const id = withoutVersion.join("/") || parsed.assetSegments.join("/");
  if (!id) return null;
  return `${parsed.cloudName || ""}|${parsed.resourceType || ""}|${id}`;
};

export const tryParseCloudinaryUrl = (rawValue) => {
  try {
    return parseCloudinaryUrl(rawValue);
  } catch {
    return null;
  }
};

export const parseCloudinaryUrl = (rawValue) => {
  let url;
  try {
    url = new URL(String(rawValue).trim());
  } catch {
    throw new Error("Enter a complete URL beginning with https://.");
  }

  if (!/^https?:$/.test(url.protocol)) {
    throw new Error("Only HTTP or HTTPS delivery URLs can be inspected.");
  }

  const marker = url.pathname.match(
    /\/(image|video|raw)\/(upload|fetch|private|authenticated|multi|sprite|text|video_thumbnail)\//
  );
  if (!marker || marker.index === undefined) {
    throw new Error("This does not look like a Cloudinary delivery URL.");
  }

  const resourceType = marker[1];
  const deliveryType = marker[2];
  const markerEnd = marker.index + marker[0].length;
  const prefixPath = url.pathname.slice(0, marker.index);
  const cloudNameMatch = prefixPath.match(/\/([^/]+)$/);
  const cloudName = cloudNameMatch?.[1]
    || (url.hostname.endsWith("cloudinary.com")
      ? url.hostname.split(".")[0] === "res"
        ? null
        : null
      : null);

  // Standard res.cloudinary.com/<cloud>/...
  const resCloudMatch = url.pathname.match(
    /^\/([^/]+)\/(image|video|raw)\/(upload|fetch|private|authenticated|multi|sprite|text|video_thumbnail)\//
  );
  const resolvedCloudName = resCloudMatch?.[1] || cloudName || null;

  const base = `${url.origin}${url.pathname.slice(0, markerEnd)}`;
  const tail = url.pathname.slice(markerEnd);
  const segments = tail.split("/").filter(Boolean);
  const versionIndex = segments.findIndex((segment) => /^v\d+$/.test(segment));
  let transformationSegments;
  let assetSegments;

  if (versionIndex >= 0) {
    transformationSegments = segments.slice(0, versionIndex);
    assetSegments = segments.slice(versionIndex);
  } else if (deliveryType === "fetch") {
    // Fetch URLs often embed the remote URL as remaining path / query; treat all
    // leading transform-looking segments as transforms, remainder as source.
    let transformEnd = 0;
    while (transformEnd < segments.length && looksLikeTransformationSegment(segments[transformEnd])) {
      transformEnd += 1;
    }
    transformationSegments = segments.slice(0, transformEnd);
    assetSegments = segments.slice(transformEnd);
  } else {
    let transformEnd = 0;
    while (transformEnd < segments.length && looksLikeTransformationSegment(segments[transformEnd])) {
      transformEnd += 1;
    }
    transformationSegments = segments.slice(0, transformEnd);
    assetSegments = segments.slice(transformEnd);
  }

  if (!assetSegments.length && deliveryType !== "fetch") {
    throw new Error("The URL is missing a public ID after the upload transformations.");
  }

  const tokens = transformationSegments.flatMap((segment) => segment.split(",").filter(Boolean));
  const isSigned = transformationSegments.some(isSignedSegment)
    || deliveryType === "authenticated"
    || deliveryType === "private";

  return {
    raw: url.href,
    url,
    base,
    cloudName: resolvedCloudName,
    resourceType,
    deliveryType,
    transformationSegments,
    assetSegments,
    tokens,
    suffix: url.search,
    isSigned
  };
};

/** Rebuild delivery URL with transformation segments removed (original asset). */
export const buildOriginalDeliveryUrl = (parsed) => {
  if (!parsed) return null;
  const assetPath = parsed.assetSegments.join("/");
  if (!assetPath && parsed.deliveryType === "fetch") {
    // Keep as-is when we cannot isolate a source.
    return parsed.raw;
  }
  return `${parsed.base}${assetPath}${parsed.suffix || ""}`;
};

export const rebuildDeliveryUrl = (parsed, transformationSegments) => {
  const transforms = (transformationSegments || []).filter(Boolean);
  const transformPath = transforms.length ? `${transforms.join("/")}/` : "";
  const assetPath = parsed.assetSegments.join("/");
  return `${parsed.base}${transformPath}${assetPath}${parsed.suffix || ""}`;
};

export const normalizeOptimizationOrder = (segments) => {
  const cleaned = segments
    .map((segment) => segment
      .split(",")
      .filter((token) => !isFormatAuto(token) && !isQualityAuto(token))
      .join(","))
    .filter(Boolean);
  return [...cleaned, "f_auto", "q_auto"];
};

export const summarizeTransforms = (tokens = []) => {
  if (!tokens.length) return "No transformations";
  if (tokens.length <= 6) return tokens.join(", ");
  return `${tokens.slice(0, 5).join(", ")} +${tokens.length - 5} more`;
};
