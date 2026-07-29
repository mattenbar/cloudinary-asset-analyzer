/** Shareable ?scan= query helpers. */

export const safeDecodeURIComponent = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

export const parseAnalyzerQuery = (search = "") => {
  const raw = String(search || "");
  const params = new URLSearchParams(raw.startsWith("?") ? raw.slice(1) : raw);
  return {
    scan: (params.get("scan") || "").trim()
  };
};

export const buildAnalyzerQuery = ({ scan = "" } = {}) => {
  const params = new URLSearchParams();
  if (scan) params.set("scan", scan);
  const query = params.toString();
  return query ? `?${query}` : "";
};

export const replaceAnalyzerQuery = (locationLike, { scan = "" } = {}) => {
  return `${locationLike.pathname || "/"}${buildAnalyzerQuery({ scan })}${locationLike.hash || ""}`;
};
