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
        || "We couldn’t read the page HTML, so we couldn’t check for Cloudinary’s browser tools."
    };
  }

  if (typeof DOMParser === "undefined") {
    if (HELPER_SOURCE_RE.test(html) || HELPER_CODE_RE.test(html)) {
      return {
        status: "detected",
        evidence: "Found references to Cloudinary’s browser tools in the page source."
      };
    }
    return {
      status: "missing",
      evidence: "No Cloudinary browser tools were found on this page. Without them—and without HTTP Client Hints—automatic density (dpr_auto) and responsive width are harder to apply correctly. Fixed image links can still be fine."
    };
  }

  const documentSnapshot = new DOMParser().parseFromString(html, "text/html");
  const scripts = [...documentSnapshot.querySelectorAll("script")];
  const sourceMatch = scripts.find((script) => HELPER_SOURCE_RE.test(script.getAttribute("src") || ""));
  if (sourceMatch) {
    return {
      status: "detected",
      evidence: `Found Cloudinary browser tools: ${sourceMatch.getAttribute("src")}`
    };
  }
  const inlineMatch = scripts.find((script) => HELPER_CODE_RE.test(script.textContent || ""));
  if (inlineMatch) {
    return {
      status: "detected",
      evidence: "Found Cloudinary browser tools initialized in a page script."
    };
  }
  return {
    status: "missing",
    evidence: "No Cloudinary browser tools were found on this page. Without them—and without HTTP Client Hints—automatic density (dpr_auto) and responsive width are harder to apply correctly. Fixed image links can still be fine."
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
  if (classification === "custom_origin") return "Cloudinary (your domain)";
  if (classification === "data") return "Embedded in page";
  return "Not Cloudinary";
};

export const helperStatusLabel = (status) => {
  if (status === "detected") return "Found";
  if (status === "missing") return "Not found";
  return "Couldn’t check";
};

export const deliveryTypeLabel = (deliveryType) => {
  if (deliveryType === "upload") return "Uploaded to Cloudinary";
  if (deliveryType === "fetch") return "Pulled from another site";
  if (deliveryType === "private") return "Private delivery";
  if (deliveryType === "authenticated") return "Authenticated delivery";
  if (!deliveryType) return "";
  return deliveryType;
};

/** Plain-language gloss for a Cloudinary URL token; returns null when unknown. */
export const tokenGloss = (token = "") => {
  if (token === "f_auto" || /^f_auto(:|$)/.test(token)) return "Auto format";
  if (token === "q_auto" || /^q_auto(:|$)/.test(token)) return "Auto quality";
  if (token === "dpr_auto") return "Auto density";
  if (/^dpr_/.test(token)) return "Fixed density";
  if (/^ar_/.test(token)) return `Aspect ratio ${token.slice(3)}`;
  if (token === "c_fill") return "Fill crop";
  if (token === "c_fit") return "Fit";
  if (token === "c_limit") return "Limit size";
  if (token === "c_scale") return "Scale";
  if (token === "c_pad") return "Pad";
  if (token === "c_crop") return "Crop";
  if (token === "c_thumb") return "Thumbnail";
  if (token === "g_auto") return "Auto gravity";
  if (token === "g_center") return "Center focus";
  if (token === "g_face") return "Face focus";
  if (/^g_/.test(token)) return `Gravity ${token.slice(2)}`;
  if (/^sp_/.test(token)) return "Streaming profile";
  if (/^f_gif(?:$|:)/i.test(token)) return "GIF format";
  if (/^f_png(?:$|:)/i.test(token)) return "PNG format";
  if (/^f_jpg(?:$|:)/i.test(token) || /^f_jpeg(?:$|:)/i.test(token)) return "JPEG format";
  if (/^f_webp(?:$|:)/i.test(token)) return "WebP format";
  if (/^f_avif(?:$|:)/i.test(token)) return "AVIF format";
  if (/^w_\d+$/.test(token)) return `Width ${token.slice(2)}`;
  if (/^h_\d+$/.test(token)) return `Height ${token.slice(2)}`;
  if (token === "w_auto") return "Responsive width";
  if (token === "h_auto") return "Auto height (unsupported)";
  if (/^t_/.test(token)) return "Saved preset";
  if (/^e_/.test(token)) return "Effect";
  return null;
};
