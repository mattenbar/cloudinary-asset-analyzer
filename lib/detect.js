/**
 * Cloudinary delivery detection heuristics (hosts, path shapes, helpers).
 */

export const DEMO_FETCH_CLOUD = "doxfstysv";

export const DELIVERY_PATH_RE =
  /\/(image|video|raw)\/(upload|fetch|private|authenticated|multi|sprite|text|video_thumbnail)\//;

export const CLOUDINARY_HOST_RE = /(?:^|\.)cloudinary\.com$/i;

const HELPER_SOURCE_RE =
  /(?:cloudinary-core|cloudinary-js|@cloudinary\/(?:html|url-gen)|next-cloudinary|cloudinary(?:\.min)?\.js)/i;
const HELPER_CODE_RE =
  /(?:cloudinary_update\s*\(|\.cloudinary_update\s*\(|Cloudinary\.new\s*\(|new\s+Cloudinary(?:Image|Video)?\s*\()/i;

export const isDataUri = (url) => /^data:/i.test(url || "");

export const hasCloudinaryDeliveryPath = (pathname = "") => DELIVERY_PATH_RE.test(pathname);

export const isCloudinaryHostname = (hostname = "") => CLOUDINARY_HOST_RE.test(hostname);

export const detectCloudinaryClientSideHelper = (html, { unavailableReason = "" } = {}) => {
  if (!html) {
    return {
      status: "unknown",
      evidence: unavailableReason
        || "The source HTML was unavailable, so helper presence could not be verified."
    };
  }

  if (typeof DOMParser === "undefined") {
    if (HELPER_SOURCE_RE.test(html) || HELPER_CODE_RE.test(html)) {
      return {
        status: "detected",
        evidence: "Detected Cloudinary helper references in the retrieved HTML source."
      };
    }
    return {
      status: "missing",
      evidence: "No known Cloudinary client-side helper script or initialization call was detected."
    };
  }

  const documentSnapshot = new DOMParser().parseFromString(html, "text/html");
  const scripts = [...documentSnapshot.querySelectorAll("script")];
  const sourceMatch = scripts.find((script) => HELPER_SOURCE_RE.test(script.getAttribute("src") || ""));
  if (sourceMatch) {
    return {
      status: "detected",
      evidence: `Detected helper script: ${sourceMatch.getAttribute("src")}`
    };
  }
  const inlineMatch = scripts.find((script) => HELPER_CODE_RE.test(script.textContent || ""));
  if (inlineMatch) {
    return {
      status: "detected",
      evidence: "Detected Cloudinary helper initialization in an inline page script."
    };
  }
  return {
    status: "missing",
    evidence: "No known Cloudinary client-side helper script or initialization call was detected."
  };
};

/**
 * @returns {"cloudinary"|"custom_origin"|"other"|"data"}
 */
export const classifyAssetUrl = (rawUrl, { helperStatus = "unknown" } = {}) => {
  if (isDataUri(rawUrl)) return "data";

  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return "other";
  }

  const pathMatch = hasCloudinaryDeliveryPath(url.pathname);
  if (isCloudinaryHostname(url.hostname)) return "cloudinary";
  if (pathMatch) return "custom_origin";
  return "other";
};

export const classificationLabel = (classification) => {
  if (classification === "cloudinary") return "Cloudinary";
  if (classification === "custom_origin") return "Custom origin";
  if (classification === "data") return "Data URI";
  return "Not Cloudinary";
};
