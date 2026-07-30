/**
 * Chrome-extension-style summary and transformation analysis helpers.
 */

import { formatBytes, formatDimensions } from "./measurements.js";
import { tokenGloss } from "./detect.js";

const TOKEN_LABELS = {
  a: "Angle",
  ac: "Audio codec",
  af: "Audio frequency",
  ar: "Aspect ratio",
  b: "Background",
  bo: "Border",
  br: "Bitrate",
  c: "Crop",
  co: "Color",
  cs: "Color space",
  d: "Default image",
  dpr: "Device pixel ratio",
  du: "Duration",
  e: "Effect",
  eo: "End offset",
  f: "Format",
  fl: "Flag",
  g: "Gravity",
  h: "Height",
  if: "If condition",
  l: "Overlay",
  o: "Opacity",
  q: "Quality",
  r: "Radius",
  so: "Start offset",
  sp: "Streaming profile",
  t: "Named transformation",
  u: "Underlay",
  vc: "Video codec",
  w: "Width",
  x: "X offset",
  y: "Y offset",
  z: "Zoom"
};

export const formatAspectRatio = (width, height) => {
  const w = Math.round(Number(width) || 0);
  const h = Math.round(Number(height) || 0);
  if (!w || !h) return "—";
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const divisor = gcd(w, h) || 1;
  return `${w / divisor}:${h / divisor}`;
};

export const formatDimWithAspect = (width, height) => {
  const dims = formatDimensions(width, height);
  if (dims === "—") return "—";
  return `${dims} px · ${formatAspectRatio(width, height)}`;
};

export const guessFormatFromContentType = (contentType = "") => {
  const type = String(contentType).toLowerCase();
  if (!type) return "";
  if (type.includes("webp")) return "webp";
  if (type.includes("avif")) return "avif";
  if (type.includes("jpeg") || type.includes("jpg")) return "jpg";
  if (type.includes("png")) return "png";
  if (type.includes("gif")) return "gif";
  if (type.includes("svg")) return "svg";
  if (type.includes("mp4")) return "mp4";
  if (type.includes("webm")) return "webm";
  return type.split("/").at(-1)?.split("+")[0] || "";
};

export const guessFormatFromUrl = (url = "") => {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    const match = pathname.match(/\.([a-z0-9]{2,5})(?:$|\?)/i);
    return match?.[1]?.replace(/^jpeg$/, "jpg") || "";
  } catch {
    return "";
  }
};

export const formatFromTokens = (tokens = []) => {
  const formatToken = [...tokens].reverse().find((token) => /^f_/.test(token));
  if (!formatToken) return "";
  if (/^f_auto(?:$|:)/i.test(formatToken)) return "auto";
  return formatToken.slice(2).split(":")[0].toLowerCase().replace(/^jpeg$/, "jpg");
};

export const resolveAssetFormat = ({ tokens = [], contentType = "", url = "" } = {}) =>
  guessFormatFromContentType(contentType)
  || formatFromTokens(tokens)
  || guessFormatFromUrl(url)
  || "—";

export const parsePublicIdMeta = (parsed) => {
  if (!parsed?.assetSegments?.length) {
    return {
      publicId: "—",
      version: "—",
      extension: "—",
      seoSuffix: "—"
    };
  }
  const segments = [...parsed.assetSegments];
  let version = "—";
  if (/^v\d+$/.test(segments[0] || "")) {
    version = segments.shift();
  }
  const joined = segments.join("/") || "—";
  const extensionMatch = joined.match(/\.([a-z0-9]{2,5})$/i);
  const extension = extensionMatch?.[1] || "—";
  const publicId = extensionMatch ? joined.slice(0, -(extensionMatch[0].length)) : joined;
  return {
    publicId: publicId || "—",
    version,
    extension,
    seoSuffix: parsed.suffix ? "Present" : "—"
  };
};

export const describeTransformToken = (token = "") => {
  if (!token) return null;
  if (/^s--.+--$/.test(token)) {
    return { label: "Signature", value: "signed" };
  }
  const gloss = tokenGloss(token);
  const separator = token.indexOf("_");
  if (separator <= 0) {
    return { label: "Setting", value: token };
  }
  const key = token.slice(0, separator).toLowerCase();
  const value = token.slice(separator + 1);
  const label = TOKEN_LABELS[key] || gloss || key.toUpperCase();
  return { label, value: value || token };
};

export const buildTransformationSequences = (transformationSegments = []) =>
  transformationSegments
    .map((segment, index) => {
      const tokens = segment.split(",").filter(Boolean);
      return {
        seq: index + 1,
        raw: segment,
        items: tokens.map(describeTransformToken).filter(Boolean)
      };
    })
    .filter((entry) => entry.raw);

export const formatByteDelta = (originalBytes, derivedBytes) => {
  if (!Number.isFinite(originalBytes) || originalBytes <= 0) return "—";
  if (!Number.isFinite(derivedBytes) || derivedBytes <= 0) return "—";
  const delta = originalBytes - derivedBytes;
  if (delta === 0) return "Same size";
  const percent = ((Math.abs(delta) / originalBytes) * 100).toFixed(2);
  const arrow = delta > 0 ? "↓" : "↑";
  return `${arrow} ${percent}% · ${arrow} ${formatBytes(Math.abs(delta))}`;
};

export const formatDimensionDelta = (originalW, originalH, derivedW, derivedH) => {
  const oArea = (Number(originalW) || 0) * (Number(originalH) || 0);
  const dArea = (Number(derivedW) || 0) * (Number(derivedH) || 0);
  if (!oArea || !dArea) return "—";
  const delta = oArea - dArea;
  if (delta === 0) return "Same area";
  const percent = ((Math.abs(delta) / oArea) * 100).toFixed(2);
  return `${delta > 0 ? "↓" : "↑"} ${percent}%`;
};

const rgbToHex = (r, g, b) =>
  `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;

/**
 * Extract dominant colors from an HTMLImageElement / ImageBitmap-like source.
 * Buckets pixels and returns top colors by frequency.
 */
export const extractColorPalette = (image, { maxColors = 10, sampleSize = 48 } = {}) => {
  if (!image || typeof document === "undefined") return [];
  const width = image.naturalWidth || image.width || 0;
  const height = image.naturalHeight || image.height || 0;
  if (!width || !height) return [];

  const canvas = document.createElement("canvas");
  const scale = Math.min(1, sampleSize / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return [];

  try {
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const counts = new Map();
    for (let index = 0; index < data.length; index += 4) {
      const alpha = data[index + 3];
      if (alpha < 128) continue;
      const r = data[index] >> 4;
      const g = data[index + 1] >> 4;
      const b = data[index + 2] >> 4;
      const key = (r << 8) | (g << 4) | b;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, maxColors)
      .map(([key]) => {
        const r = ((key >> 8) & 0xf) * 17;
        const g = ((key >> 4) & 0xf) * 17;
        const b = (key & 0xf) * 17;
        return rgbToHex(r, g, b);
      });
  } catch {
    // Tainted canvas (CORS) — palette unavailable.
    return [];
  }
};

export const buildOriginalDerivedComparison = ({
  originalBytes = 0,
  derivedBytes = 0,
  originalWidth = 0,
  originalHeight = 0,
  derivedWidth = 0,
  derivedHeight = 0,
  originalFormat = "—",
  derivedFormat = "—"
} = {}) => ({
  bytes: {
    original: originalBytes > 0 ? formatBytes(originalBytes) : "—",
    derived: derivedBytes > 0 ? formatBytes(derivedBytes) : "—",
    info: formatByteDelta(originalBytes, derivedBytes),
    improved: originalBytes > 0 && derivedBytes > 0 && derivedBytes < originalBytes
  },
  dimensions: {
    original: formatDimensions(originalWidth, originalHeight) === "—"
      ? "—"
      : `${formatDimensions(originalWidth, originalHeight)} px`,
    derived: formatDimensions(derivedWidth, derivedHeight) === "—"
      ? "—"
      : `${formatDimensions(derivedWidth, derivedHeight)} px`,
    info: formatDimensionDelta(originalWidth, originalHeight, derivedWidth, derivedHeight),
    improved: (originalWidth * originalHeight) > 0
      && (derivedWidth * derivedHeight) > 0
      && (derivedWidth * derivedHeight) < (originalWidth * originalHeight)
  },
  format: {
    original: originalFormat || "—",
    derived: derivedFormat || "—",
    info: (originalFormat && derivedFormat && originalFormat !== derivedFormat)
      ? "≠"
      : (originalFormat && derivedFormat ? "=" : "—"),
    improved: Boolean(
      originalFormat
      && derivedFormat
      && originalFormat !== derivedFormat
      && derivedFormat !== "—"
    )
  }
});
