import {
  classificationLabel,
  deliveryTypeLabel,
  helperStatusLabel,
  tokenGloss
} from "./lib/detect.js";
import { parseAnalyzerQuery, replaceAnalyzerQuery, safeDecodeURIComponent } from "./lib/deep-links.js";
import { formatBytes, formatDimensions, formatSavings, measureUrlsInBatches } from "./lib/measurements.js";
import {
  buildCustomerSummaryText,
  fixOwnerLabel,
  impactLabel,
  sortFindingsForWalkthrough
} from "./lib/recommendations.js";
import { scanPage } from "./lib/scanner.js";
import { numericHeightFromTokens, numericWidthFromTokens } from "./lib/parse-url.js";
import {
  buildOriginalDerivedComparison,
  buildTransformationSequences,
  extractColorPalette,
  formatDimWithAspect,
  parsePublicIdMeta,
  resolveAssetFormat
} from "./lib/detail-analysis.js";

const PAGE_SIZE_OPTIONS = [5, 10, 25, 50];
const DEFAULT_PAGE_SIZE = 10;

const state = {
  scan: null,
  filter: "cloudinary",
  mediaFilter: "all",
  selectedId: null,
  detailTab: "summary",
  sizes: new Map(),
  measuringDetail: false,
  abortController: null,
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE
};

const els = {
  form: document.getElementById("scan-form"),
  input: document.getElementById("page-url"),
  button: document.getElementById("scan-button"),
  status: document.getElementById("scan-status"),
  error: document.getElementById("scan-error"),
  results: document.getElementById("results"),
  scannedPage: document.getElementById("scanned-page"),
  summary: document.getElementById("summary-strip"),
  list: document.getElementById("asset-list"),
  detail: document.getElementById("asset-detail"),
  exportJson: document.getElementById("export-json"),
  exportCsv: document.getElementById("export-csv"),
  exportSummary: document.getElementById("export-summary"),
  wait: document.getElementById("scan-wait"),
  waitSteps: document.getElementById("scan-wait-steps"),
  waitTip: document.getElementById("scan-wait-tip"),
  waitElapsed: document.getElementById("scan-wait-elapsed"),
  done: document.getElementById("scan-done"),
  pagination: document.getElementById("results-pagination"),
  pagePrevious: document.getElementById("page-previous"),
  pageNext: document.getElementById("page-next"),
  pageInput: document.getElementById("page-input"),
  pageTotal: document.getElementById("page-total"),
  pageSize: document.getElementById("page-size")
};

const WAIT_TIPS = [
  "While we dig: open Top opportunities first when results land—it’s the fastest walkthrough path.",
  "We’ll flag full-size originals, lazy-loaded heroes, and missing modern formats.",
  "File sizes measure when you open More details—so the scan stays snappy.",
  "Already-optimized assets show up as wins, so the story isn’t only problems.",
  "Suggested links are labeled for developers—customers can stick to the plain-language findings.",
  "Public pages only. If a site blocks scanners, try a simpler public URL."
];

const STEP_ORDER = ["lookup", "load", "html", "analyze"];

const waitState = {
  tipTimer: null,
  elapsedTimer: null,
  startedAt: 0,
  tipIndex: 0
};

const stopWaitTimers = () => {
  if (waitState.tipTimer) {
    clearInterval(waitState.tipTimer);
    waitState.tipTimer = null;
  }
  if (waitState.elapsedTimer) {
    clearInterval(waitState.elapsedTimer);
    waitState.elapsedTimer = null;
  }
};

const formatElapsed = (ms) => {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remain = seconds % 60;
  return `${minutes}m ${remain}s`;
};

const setWaitStep = (step) => {
  if (!els.waitSteps) return;
  const index = STEP_ORDER.indexOf(step);
  els.waitSteps.querySelectorAll("li").forEach((item) => {
    const itemStep = item.dataset.step;
    const itemIndex = STEP_ORDER.indexOf(itemStep);
    item.classList.toggle("is-active", itemStep === step);
    item.classList.toggle("is-done", index > itemIndex && itemIndex >= 0);
  });
};

const rotateWaitTip = () => {
  if (!els.waitTip) return;
  els.waitTip.classList.remove("is-visible");
  window.setTimeout(() => {
    waitState.tipIndex = (waitState.tipIndex + 1) % WAIT_TIPS.length;
    els.waitTip.textContent = WAIT_TIPS[waitState.tipIndex];
    els.waitTip.classList.add("is-visible");
  }, 180);
};

const showWaitPanel = (message, step = "lookup") => {
  if (els.done) {
    els.done.hidden = true;
    els.done.textContent = "";
  }
  if (!els.wait) {
    els.status.textContent = message || "";
    return;
  }
  els.wait.hidden = false;
  els.wait.classList.add("is-active");
  els.status.textContent = message || "Scanning…";
  setWaitStep(step);

  if (!waitState.startedAt) {
    waitState.startedAt = Date.now();
    waitState.tipIndex = Math.floor(Math.random() * WAIT_TIPS.length);
    if (els.waitTip) {
      els.waitTip.textContent = WAIT_TIPS[waitState.tipIndex];
      els.waitTip.classList.add("is-visible");
    }
    if (els.waitElapsed) els.waitElapsed.textContent = "0s";
    stopWaitTimers();
    waitState.elapsedTimer = window.setInterval(() => {
      if (els.waitElapsed) {
        els.waitElapsed.textContent = formatElapsed(Date.now() - waitState.startedAt);
      }
    }, 250);
    waitState.tipTimer = window.setInterval(rotateWaitTip, 4200);
  }
};

const hideWaitPanel = () => {
  stopWaitTimers();
  waitState.startedAt = 0;
  if (els.wait) {
    els.wait.hidden = true;
    els.wait.classList.remove("is-active");
  }
  if (els.waitSteps) {
    els.waitSteps.querySelectorAll("li").forEach((item) => {
      item.classList.remove("is-active", "is-done");
    });
  }
};

const setStatus = (message, busy = false, { step } = {}) => {
  if (busy) {
    showWaitPanel(message, step || "lookup");
    return;
  }
  hideWaitPanel();
  if (els.done) {
    if (message) {
      els.done.hidden = false;
      els.done.textContent = message;
    } else {
      els.done.hidden = true;
      els.done.textContent = "";
    }
  } else if (els.status) {
    els.status.textContent = message || "";
  }
};

const setError = (message) => {
  if (!message) {
    els.error.hidden = true;
    els.error.textContent = "";
    return;
  }
  els.error.hidden = false;
  els.error.textContent = message;
};

const assetKey = (asset) => asset.url;

const isAnalyzedAsset = (asset) =>
  asset.classification === "cloudinary" || asset.classification === "custom_origin";

const isListedAsset = (asset) =>
  isAnalyzedAsset(asset) || asset.classification === "other";

const listedAssets = () => (state.scan?.assets || []).filter(isListedAsset);

const analyzedAssets = () => listedAssets().filter(isAnalyzedAsset);

const filteredAssets = () => {
  let assets = listedAssets();
  if (state.filter === "recommendations") {
    assets = assets.filter((asset) =>
      isAnalyzedAsset(asset)
      && asset.analysis.findings.some((finding) => finding.severity === "error" || finding.severity === "warning")
    );
  } else if (state.filter !== "all") {
    assets = assets.filter((asset) => asset.classification === state.filter);
  }
  if (state.mediaFilter === "image" || state.mediaFilter === "video") {
    assets = assets.filter((asset) => asset.mediaType === state.mediaFilter);
  }
  return assets;
};

const getPageSize = () => {
  const value = Number(els.pageSize?.value || state.pageSize);
  return PAGE_SIZE_OPTIONS.includes(value) ? value : DEFAULT_PAGE_SIZE;
};

const getTotalPages = (totalItems) => Math.max(1, Math.ceil(totalItems / getPageSize()));

const clampPage = (page, totalPages) => Math.min(Math.max(1, page), totalPages);

const pagedAssets = () => {
  const assets = filteredAssets();
  const totalPages = getTotalPages(assets.length);
  state.page = clampPage(state.page, totalPages);
  state.pageSize = getPageSize();
  const start = (state.page - 1) * state.pageSize;
  return {
    assets: assets.slice(start, start + state.pageSize),
    total: assets.length,
    totalPages,
    start: assets.length ? start + 1 : 0,
    end: Math.min(start + state.pageSize, assets.length)
  };
};

const renderPagination = ({ total, totalPages, start, end }) => {
  if (!els.pagination) return;
  if (total <= state.pageSize && totalPages <= 1) {
    els.pagination.hidden = true;
    return;
  }

  els.pagination.hidden = false;
  els.pageInput.min = "1";
  els.pageInput.max = String(totalPages);
  els.pageInput.value = String(state.page);
  els.pageTotal.textContent = `of ${totalPages} · showing ${start}–${end} of ${total}`;
  els.pagePrevious.disabled = state.page <= 1;
  els.pageNext.disabled = state.page >= totalPages;
};

const sizeFor = (url) => {
  if (!url) return null;
  const entry = state.sizes.get(url);
  // Ignore in-flight promises; UI waits for resolved size objects.
  if (!entry || typeof entry.then === "function") return null;
  return entry;
};

const sizeLabel = (entry) => {
  if (!entry) return "—";
  if (entry.unavailable || !entry.bytes) return "Couldn’t measure";
  return formatBytes(entry.bytes);
};

const hasResolvedSize = (url) => {
  const entry = state.sizes.get(url);
  return Boolean(entry && typeof entry.then !== "function");
};

const bytesOf = (entry) => (entry && !entry.unavailable ? entry.bytes : 0);

const dimsOf = (entry) => {
  if (!entry) return { width: 0, height: 0 };
  return {
    width: Number(entry.width) || 0,
    height: Number(entry.height) || 0
  };
};

const dimensionLabel = (entry, { measuring = false } = {}) => {
  if (measuring && !entry) return "…";
  if (!entry) return "—";
  const { width, height } = dimsOf(entry);
  if (!width && !height) return "—";
  return formatDimensions(width, height);
};

const derivedDimensionLabel = (asset, servedEntry, { measuring = false } = {}) => {
  const tokens = asset.analysis?.parsed?.tokens || [];
  const tokenW = numericWidthFromTokens(tokens);
  const tokenH = numericHeightFromTokens(tokens);
  if (tokenW || tokenH) {
    if (tokenW && tokenH) return formatDimensions(tokenW, tokenH);
    const served = dimsOf(servedEntry);
    if (tokenW && served.width && served.height) {
      const height = Math.round(tokenW * (served.height / served.width));
      return formatDimensions(tokenW, height);
    }
    if (tokenH && served.width && served.height) {
      const width = Math.round(tokenH * (served.width / served.height));
      return formatDimensions(width, tokenH);
    }
    return formatDimensions(tokenW, tokenH);
  }
  return dimensionLabel(servedEntry, { measuring });
};

const computeAggregateSavings = (assets) => {
  let saved = 0;
  assets.forEach((asset) => {
    const current = sizeFor(asset.url);
    const optimizedUrl = asset.analysis.suggestedUrl;
    if (!optimizedUrl) return;
    const optimized = sizeFor(optimizedUrl);
    if (bytesOf(current) > 0 && bytesOf(optimized) > 0) {
      saved += Math.max(0, bytesOf(current) - bytesOf(optimized));
    }
  });
  return saved;
};

const badgeClass = (classification) => {
  if (classification === "cloudinary") return "badge-cloudinary";
  if (classification === "custom_origin") return "badge-custom";
  return "badge-other";
};

const worstSeverity = (findings) => {
  if (findings.some((finding) => finding.severity === "error")) return "error";
  if (findings.some((finding) => finding.severity === "warning")) return "warning";
  if (findings.length) return "info";
  return null;
};

const severityLabel = (severity) => {
  if (severity === "error") return "Needs attention";
  if (severity === "warning") return "Recommended";
  if (severity === "info") return "Note";
  return severity || "";
};

const assetStatusLabel = (findings) => {
  const severity = worstSeverity(findings);
  if (severity === "error") return "Needs attention";
  if (severity === "warning") return "Needs improvement";
  if (severity === "info") return "Note";
  return "Looks good";
};

const assetStatusClass = (findings) => {
  const severity = worstSeverity(findings);
  if (severity === "error") return "badge-error";
  if (severity === "warning") return "badge-warning";
  if (severity === "info") return "badge-info";
  return "badge-ok";
};

const escapeHtml = (value) => String(value)
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;");

const assetDisplayName = (asset) => {
  const segments = asset.analysis?.parsed?.assetSegments;
  if (segments?.length) {
    const withoutVersion = segments.filter((segment) => !/^v\d+$/.test(segment));
    const candidate = withoutVersion[withoutVersion.length - 1] || segments[segments.length - 1];
    try {
      return decodeURIComponent(candidate);
    } catch {
      return candidate;
    }
  }
  try {
    const pathname = new URL(asset.url).pathname;
    const parts = pathname.split("/").filter(Boolean);
    return decodeURIComponent(parts[parts.length - 1] || asset.url);
  } catch {
    return asset.url;
  }
};

const renderTokenChip = (token) => {
  const gloss = tokenGloss(token);
  if (gloss) {
    return `<span class="token-chip" title="${escapeHtml(token)}"><em>${escapeHtml(gloss)}</em><code>${escapeHtml(token)}</code></span>`;
  }
  return `<span class="token-chip"><code>${escapeHtml(token)}</code></span>`;
};

const renderSummary = () => {
  const { summary, helper, pageUrl } = state.scan;
  const listed = summary.cloudinary + summary.customOrigin;
  const saved = computeAggregateSavings(analyzedAssets());
  const anyMeasured = analyzedAssets().some((asset) => hasResolvedSize(asset.url));
  const savingsValue = saved
    ? formatBytes(saved)
    : (anyMeasured ? "—" : "—");
  const savingsCaption = saved
    ? "Across items you’ve opened"
    : "Open an item’s details to measure";

  els.scannedPage.hidden = false;
  els.scannedPage.innerHTML = `Scanned <a href="${escapeHtml(pageUrl)}" target="_blank" rel="noreferrer" title="${escapeHtml(pageUrl)}">${escapeHtml(pageUrl)}</a>`;

  const themes = summary.themes || [];
  const themesHtml = themes.length
    ? `<ul class="opportunity-list">${themes.map((theme) => `
        <li>
          <strong>${escapeHtml(theme.label)}</strong>
          <span>${theme.count} item${theme.count === 1 ? "" : "s"} · ${escapeHtml(impactLabel(theme.impact))}</span>
        </li>`).join("")}</ul>`
    : `<p class="opportunity-empty">No major improvement themes stood out.</p>`;

  const generalSuggestions = summary.generalSuggestions || [];
  const generalHtml = generalSuggestions.length
    ? `<ul class="general-suggestion-list">${generalSuggestions.map((tip) => `
        <li>
          <strong>${escapeHtml(tip.title)}</strong>
          ${tip.impact ? `<span class="general-suggestion-impact">${escapeHtml(impactLabel(tip.impact))}</span>` : ""}
          ${tip.why ? `<p class="general-suggestion-why">${escapeHtml(tip.why)}</p>` : ""}
          ${tip.action ? `<p class="general-suggestion-action"><span>What to do:</span> ${escapeHtml(tip.action)}</p>` : ""}
          ${tip.docsUrl ? `<p class="general-suggestion-docs"><a href="${escapeHtml(tip.docsUrl)}" target="_blank" rel="noreferrer">Cloudinary docs</a></p>` : ""}
        </li>`).join("")}</ul>`
    : `<p class="opportunity-empty">No extra account-level suggestions from this page scan.</p>`;
  const generalOpen = els.summary.querySelector("details.summary-general")?.open ? " open" : "";
  const generalCountLabel = generalSuggestions.length
    ? `${generalSuggestions.length} tip${generalSuggestions.length === 1 ? "" : "s"}`
    : "None";

  els.summary.innerHTML = `
    <div class="summary-narrative">
      <h4>Walkthrough summary</h4>
      <p>${escapeHtml(summary.narrative || "")}</p>
    </div>
    <div class="summary-stat">
      <span>In this list</span>
      <strong>${listed}</strong>
      <p class="summary-caption">Cloudinary images &amp; videos shown below</p>
    </div>
    <div class="summary-stat">
      <span>Already looking good</span>
      <strong>${summary.winsCount ?? 0}</strong>
      <p class="summary-caption">No urgent fixes on these items</p>
    </div>
    <div class="summary-stat">
      <span>Cloudinary</span>
      <strong>${summary.cloudinary}</strong>
      <p class="summary-caption">Served from cloudinary.com</p>
    </div>
    <div class="summary-stat">
      <span>Cloudinary (your domain)</span>
      <strong>${summary.customOrigin}</strong>
      <p class="summary-caption">Cloudinary on a custom domain</p>
    </div>
    <div class="summary-stat">
      <span>Not Cloudinary</span>
      <strong>${summary.other}</strong>
      <p class="summary-caption">Counted here, not listed below</p>
    </div>
    <div class="summary-stat">
      <span>Recommendations</span>
      <strong>${summary.issueCount}</strong>
      <p class="summary-caption">Suggested improvements found</p>
    </div>
    <div class="summary-stat">
      <span>Possible savings</span>
      <strong>${escapeHtml(savingsValue)}</strong>
      <p class="summary-caption">${savingsCaption}</p>
    </div>
    <div class="summary-stat summary-stat-wide">
      <span>Cloudinary page tools</span>
      <strong>${escapeHtml(helperStatusLabel(helper.status))}</strong>
      <p class="summary-caption">${escapeHtml(helper.evidence || "Whether the page loads Cloudinary’s browser tools.")}</p>
    </div>
    <div class="summary-opportunities">
      <h4>Top opportunities</h4>
      ${themesHtml}
    </div>
    <details class="summary-general"${generalOpen}>
      <summary class="summary-general-toggle">
        <h4>General suggestions</h4>
        <span class="summary-general-count">${escapeHtml(generalCountLabel)}</span>
      </summary>
      <p class="summary-general-caption">Account and delivery practices a CSM might recommend—not tied to one asset.</p>
      ${generalHtml}
    </details>
  `;
};

const thumbHtml = (asset) => {
  if (asset.mediaType === "video") {
    return `<div class="asset-thumb is-video" aria-hidden="true">Video</div>`;
  }
  return `<img class="asset-thumb" src="${escapeHtml(asset.url)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'asset-thumb is-missing',textContent:'No preview',title:'Preview unavailable'}));">`;
};

const updateListSelection = () => {
  const selected = state.selectedId || "";
  els.list.querySelectorAll(".asset-row").forEach((row) => {
    const id = safeDecodeURIComponent(row.dataset.id || "");
    row.classList.toggle("is-selected", id === selected);
  });
};

const openAssetDetails = async (url, { scroll = false } = {}) => {
  state.selectedId = url;
  updateListSelection();
  await renderDetail();
  if (scroll) {
    els.detail.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
};

const renderList = () => {
  const listed = listedAssets();
  const { assets, total, totalPages, start, end } = pagedAssets();

  if (!listed.length) {
    els.list.innerHTML = `<p class="detail-empty">No images or videos found on this page.</p>`;
    if (els.pagination) els.pagination.hidden = true;
    return;
  }

  if (!total) {
    els.list.innerHTML = `<p class="detail-empty">No items match these filters.</p>`;
    if (els.pagination) els.pagination.hidden = true;
    return;
  }

  renderPagination({ total, totalPages, start, end });

  els.list.innerHTML = assets.map((asset, index) => {
    const findings = asset.analysis.findings || [];
    const analyzed = isAnalyzedAsset(asset);
    const statusBadge = analyzed
      ? `<span class="badge ${assetStatusClass(findings)}">${escapeHtml(assetStatusLabel(findings))}</span>`
      : `<span class="badge badge-other">Preview only</span>`;
    const selected = assetKey(asset) === state.selectedId ? "is-selected" : "";
    const name = assetDisplayName(asset);
    const detailsLabel = analyzed ? "More details" : "View";
    return `
      <div class="asset-row ${selected}" data-id="${encodeURIComponent(asset.url)}" style="animation-delay:${Math.min(index, 12) * 30}ms">
        ${thumbHtml(asset)}
        <div class="asset-meta">
          <div class="asset-meta-top">
            <span class="badge ${badgeClass(asset.classification)}">${classificationLabel(asset.classification)}</span>
            <span class="badge badge-type">${escapeHtml(asset.mediaType)}</span>
            ${statusBadge}
          </div>
          <p class="asset-url" title="${escapeHtml(asset.url)}">${escapeHtml(name)}</p>
        </div>
        <button type="button" class="ghost-button more-details-button" data-details="${encodeURIComponent(asset.url)}">${detailsLabel}</button>
      </div>
    `;
  }).join("");

  els.list.querySelectorAll(".asset-row").forEach((row) => {
    row.addEventListener("click", (event) => {
      if (event.target.closest(".more-details-button")) return;
      openAssetDetails(safeDecodeURIComponent(row.dataset.id));
    });
  });

  els.list.querySelectorAll(".more-details-button").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      openAssetDetails(safeDecodeURIComponent(button.dataset.details), { scroll: true });
    });
  });
};

const collectAssetMeasureTargets = (asset) => {
  const urls = [asset.url];
  if (asset.analysis.originalUrl) urls.push(asset.analysis.originalUrl);
  if (asset.analysis.suggestedUrl) urls.push(asset.analysis.suggestedUrl);
  return [...new Set(urls.filter(Boolean))];
};

const measureAssetSizes = async (asset) => {
  const allTargets = collectAssetMeasureTargets(asset);
  const targets = allTargets.filter((url) => !hasResolvedSize(url));
  if (!targets.length) return;
  state.measuringDetail = true;
  const results = await measureUrlsInBatches(targets, {
    concurrency: 3,
    cache: state.sizes
  });
  results.forEach((result, url) => {
    state.sizes.set(url, result);
  });
  state.measuringDetail = false;
};

const bindDetailTabs = () => {
  els.detail.querySelectorAll("[data-detail-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      state.detailTab = button.dataset.detailTab;
      els.detail.querySelectorAll("[data-detail-tab]").forEach((node) => {
        const active = node.dataset.detailTab === state.detailTab;
        node.classList.toggle("is-active", active);
        node.setAttribute("aria-selected", active ? "true" : "false");
      });
      els.detail.querySelectorAll("[data-detail-panel]").forEach((panel) => {
        panel.hidden = panel.dataset.detailPanel !== state.detailTab;
      });
    });
  });
};

const fillDetailPalette = (asset) => {
  const host = document.getElementById("detail-palette");
  if (!host) return;
  if (asset.mediaType === "video") {
    host.innerHTML = `<p class="detail-muted">Color palette is available for images.</p>`;
    return;
  }
  const image = document.getElementById("detail-preview-img");
  if (!image) return;
  const render = () => {
    const colors = extractColorPalette(image);
    host.innerHTML = colors.length
      ? colors.map((hex) => `
          <span class="palette-swatch" style="--swatch:${escapeHtml(hex)}" title="${escapeHtml(hex)}">
            <code>${escapeHtml(hex)}</code>
          </span>`).join("")
      : `<p class="detail-muted">Palette unavailable (image blocked canvas sampling).</p>`;
  };
  if (image.complete && image.naturalWidth > 0) render();
  else image.addEventListener("load", render, { once: true });
};

const renderComparisonRow = (label, row) => `
  <tr>
    <th scope="row">${escapeHtml(label)}</th>
    <td>${escapeHtml(row.original)}</td>
    <td>${escapeHtml(row.derived)}</td>
    <td class="${row.improved ? "is-improved" : ""}">${escapeHtml(row.info)}</td>
  </tr>
`;

const renderDetailShell = (asset, { measuring = false } = {}) => {
  const originalUrl = asset.analysis.originalUrl || asset.url;
  const optimizedUrl = asset.analysis.suggestedUrl;
  const parsed = asset.analysis.parsed;
  const tokens = parsed?.tokens || [];
  const findings = sortFindingsForWalkthrough(asset.analysis.findings || []);
  const name = assetDisplayName(asset);
  const delivery = deliveryTypeLabel(asset.deliveryType);
  const publicMeta = parsePublicIdMeta(parsed);
  const sequences = buildTransformationSequences(parsed?.transformationSegments || []);
  const activeTab = ["summary", "transformations", "recommendations"].includes(state.detailTab)
    ? state.detailTab
    : "summary";
  state.detailTab = activeTab;

  const originalEntry = sizeFor(originalUrl);
  const servedEntry = sizeFor(asset.url);
  const originalDims = dimsOf(originalEntry);
  const servedDims = dimsOf(servedEntry);
  const tokenW = numericWidthFromTokens(tokens);
  const tokenH = numericHeightFromTokens(tokens);
  let derivedWidth = tokenW || servedDims.width;
  let derivedHeight = tokenH || servedDims.height;
  if (tokenW && !tokenH && servedDims.width && servedDims.height) {
    derivedHeight = Math.round(tokenW * (servedDims.height / servedDims.width));
  } else if (tokenH && !tokenW && servedDims.width && servedDims.height) {
    derivedWidth = Math.round(tokenH * (servedDims.width / servedDims.height));
  }

  const displayW = asset.htmlContext?.attrWidth || servedDims.width;
  const displayH = asset.htmlContext?.attrHeight || servedDims.height;
  const originalFormat = resolveAssetFormat({
    tokens: [],
    contentType: originalEntry?.contentType || "",
    url: originalUrl
  });
  const derivedFormat = resolveAssetFormat({
    tokens,
    contentType: servedEntry?.contentType || "",
    url: asset.url
  });
  const comparison = buildOriginalDerivedComparison({
    originalBytes: bytesOf(originalEntry),
    derivedBytes: bytesOf(servedEntry),
    originalWidth: originalDims.width,
    originalHeight: originalDims.height,
    derivedWidth,
    derivedHeight,
    originalFormat,
    derivedFormat
  });

  const preview = asset.mediaType === "video"
    ? `<div class="asset-thumb is-video detail-preview-placeholder">Video</div>`
    : `<img id="detail-preview-img" class="detail-preview" src="${escapeHtml(asset.url)}" alt="" crossorigin="anonymous" referrerpolicy="no-referrer" title="${escapeHtml(asset.url)}">`;

  const sizeStatus = measuring
    ? `<p class="size-status is-busy">Measuring sizes…</p>`
    : "";

  const valueOrDash = (value, busy = false) => {
    if (busy) return "…";
    return value || "—";
  };

  els.detail.innerHTML = `
    <div class="detail-header">
      <p class="detail-title" title="${escapeHtml(name)}">${escapeHtml(name)}</p>
      <div class="asset-meta-top">
        <span class="badge ${badgeClass(asset.classification)}">${classificationLabel(asset.classification)}</span>
        <span class="badge badge-type">${escapeHtml(asset.mediaType)}</span>
        <span class="badge ${assetStatusClass(findings)}">${escapeHtml(assetStatusLabel(findings))}</span>
        ${asset.cloudName ? `<span class="badge badge-type">Account: ${escapeHtml(asset.cloudName)}</span>` : ""}
        ${delivery ? `<span class="badge badge-type">${escapeHtml(delivery)}</span>` : ""}
      </div>
    </div>

    <div class="detail-tabs" role="tablist" aria-label="Asset analysis">
      <button type="button" class="detail-tab ${activeTab === "summary" ? "is-active" : ""}" role="tab" aria-selected="${activeTab === "summary"}" data-detail-tab="summary">Summary</button>
      <button type="button" class="detail-tab ${activeTab === "transformations" ? "is-active" : ""}" role="tab" aria-selected="${activeTab === "transformations"}" data-detail-tab="transformations">Transformations</button>
      <button type="button" class="detail-tab ${activeTab === "recommendations" ? "is-active" : ""}" role="tab" aria-selected="${activeTab === "recommendations"}" data-detail-tab="recommendations">Recommendations</button>
    </div>

    <div class="detail-panel" data-detail-panel="summary" ${activeTab === "summary" ? "" : "hidden"}>
      <div class="summary-visual">
        ${preview}
        <div id="detail-palette" class="palette-grid" aria-label="Color palette">
          <p class="detail-muted">Sampling colors…</p>
        </div>
      </div>
      ${sizeStatus}
      <table class="detail-meta-table">
        <tbody>
          <tr>
            <th scope="row">URL</th>
            <td>
              <div class="detail-url-row">
                <span class="detail-url" title="${escapeHtml(asset.url)}">${escapeHtml(asset.url)}</span>
                <button type="button" class="ghost-button" id="copy-full-url">Copy</button>
              </div>
            </td>
          </tr>
          <tr><th scope="row">Service</th><td>Cloudinary</td></tr>
          <tr><th scope="row">Content-Type</th><td>${escapeHtml(valueOrDash(servedEntry?.contentType || derivedFormat, measuring && !servedEntry))}</td></tr>
          <tr><th scope="row">Content-Length</th><td>${escapeHtml(valueOrDash(sizeLabel(servedEntry), measuring && !servedEntry))}</td></tr>
          <tr><th scope="row">Served dimensions</th><td>${escapeHtml(valueOrDash(formatDimWithAspect(servedDims.width, servedDims.height), measuring && !servedEntry))}</td></tr>
          <tr><th scope="row">Display dimensions</th><td>${escapeHtml(formatDimWithAspect(displayW, displayH))}</td></tr>
          <tr><th scope="row">Derived request</th><td>${escapeHtml(formatDimWithAspect(derivedWidth, derivedHeight))}</td></tr>
        </tbody>
      </table>

      <h3 class="detail-section-title">Original vs derived</h3>
      <div class="compare-wrap">
        <table class="compare-table">
          <thead>
            <tr>
              <th scope="col"></th>
              <th scope="col">Original</th>
              <th scope="col">Derived</th>
              <th scope="col">Info</th>
            </tr>
          </thead>
          <tbody>
            ${renderComparisonRow("Bytes", comparison.bytes)}
            ${renderComparisonRow("Dimensions", comparison.dimensions)}
            ${renderComparisonRow("Format", comparison.format)}
          </tbody>
        </table>
      </div>

      <p class="size-legend">Original is the untransformed delivery. Derived is what’s on the page now. Suggested optimized size still appears under Recommendations when available.</p>
      <div class="size-grid">
        <div class="size-cell">
          <span>Full original</span>
          <strong>${measuring && !originalEntry ? "…" : sizeLabel(originalEntry)}</strong>
        </div>
        <div class="size-cell">
          <span>On the page now</span>
          <strong>${measuring && !servedEntry ? "…" : sizeLabel(servedEntry)}</strong>
        </div>
        <div class="size-cell">
          <span>With suggested fixes</span>
          <strong>${!optimizedUrl ? "—" : (measuring && !sizeFor(optimizedUrl) ? "…" : sizeLabel(sizeFor(optimizedUrl)))}</strong>
          ${optimizedUrl && !measuring ? `<em>${formatSavings(bytesOf(servedEntry), bytesOf(sizeFor(optimizedUrl)))}</em>` : ""}
        </div>
      </div>
    </div>

    <div class="detail-panel" data-detail-panel="transformations" ${activeTab === "transformations" ? "" : "hidden"}>
      <div class="transform-meta-grid">
        <div><span>Public ID</span><strong title="${escapeHtml(publicMeta.publicId)}">${escapeHtml(publicMeta.publicId)}</strong></div>
        <div><span>Resource type</span><strong>${escapeHtml(asset.resourceType || parsed?.resourceType || "—")}</strong></div>
        <div><span>Type</span><strong>${escapeHtml(parsed?.deliveryType || asset.deliveryType || "—")}</strong></div>
        <div><span>Version</span><strong>${escapeHtml(publicMeta.version)}</strong></div>
        <div><span>Extension</span><strong>${escapeHtml(publicMeta.extension)}</strong></div>
        <div><span>Cloud</span><strong>${escapeHtml(asset.cloudName || "—")}</strong></div>
        <div><span>URL suffix</span><strong>${escapeHtml(publicMeta.seoSuffix)}</strong></div>
        <div><span>Signature</span><strong>${parsed?.isSigned ? "Signed / private" : "—"}</strong></div>
        <div><span>URL</span><strong><a href="${escapeHtml(asset.url)}" target="_blank" rel="noreferrer">Open delivery link</a></strong></div>
      </div>

      <div class="transform-seq-header">
        <span>Seq#</span>
        <span>Transformations</span>
      </div>
      ${sequences.length ? `
        <ol class="transform-seq-list">
          ${sequences.map((sequence) => `
            <li>
              <div class="transform-seq-top">
                <span class="transform-seq-num">${sequence.seq}</span>
                <code class="transform-seq-raw">${escapeHtml(sequence.raw)}</code>
              </div>
              <ul class="transform-seq-breakdown">
                ${sequence.items.map((item) => `
                  <li><strong>${escapeHtml(item.label)}:</strong> ${escapeHtml(item.value)}</li>
                `).join("")}
              </ul>
            </li>
          `).join("")}
        </ol>
      ` : `<p class="detail-muted">No transformation components on this delivery URL.</p>`}

      <h3 class="detail-section-title">Token chips</h3>
      <div class="transform-chips">
        ${tokens.length ? tokens.map((token) => renderTokenChip(token)).join("") : "<span>None</span>"}
      </div>
    </div>

    <div class="detail-panel" data-detail-panel="recommendations" ${activeTab === "recommendations" ? "" : "hidden"}>
      <div class="dimension-chips" aria-label="Image dimensions">
        <span class="badge badge-dims" title="Source asset size without transformations"><em>Original dimensions</em> ${escapeHtml(dimensionLabel(originalEntry, { measuring }))}</span>
        <span class="badge badge-dims" title="Requested transformation size from the delivery URL"><em>Derived dimensions</em> ${escapeHtml(derivedDimensionLabel(asset, servedEntry, { measuring }))}</span>
        <span class="badge badge-dims" title="Pixels actually delivered to the browser"><em>Served dimensions</em> ${escapeHtml(dimensionLabel(servedEntry, { measuring }))}</span>
      </div>
      <h3 class="detail-section-title">Findings</h3>
      <ul class="findings-list">
        ${findings.length ? findings.map((item) => `
          <li>
            <div class="finding-header">
              <span class="badge badge-${item.severity}">${escapeHtml(severityLabel(item.severity))}</span>
              ${item.impact ? `<span class="badge badge-impact">${escapeHtml(impactLabel(item.impact))}</span>` : ""}
              <strong class="finding-title">${escapeHtml(item.title || item.message)}</strong>
            </div>
            ${item.why ? `<p class="finding-why"><span>Why this matters</span> ${escapeHtml(item.why)}</p>` : ""}
            ${item.action ? `<p class="finding-action"><span>What to do</span> ${escapeHtml(item.action)}</p>` : ""}
            ${item.fixOwner ? `<p class="finding-owner"><span>Who can usually fix this</span> ${escapeHtml(fixOwnerLabel(item.fixOwner))}</p>` : ""}
            ${item.docsUrl ? `<div><a href="${escapeHtml(item.docsUrl)}" target="_blank" rel="noreferrer">Learn more in Cloudinary docs</a></div>` : ""}
          </li>
        `).join("") : "<li>No issues detected for this asset.</li>"}
      </ul>
      ${optimizedUrl ? `
        <div class="suggested-box">
          <strong>Suggested optimized link</strong>
          <p class="suggested-intro">For your developer / implementation — built from the suggestions above.</p>
          <code id="suggested-url">${escapeHtml(optimizedUrl)}</code>
          <button type="button" class="ghost-button" id="copy-suggested">Copy URL</button>
        </div>
      ` : ""}
    </div>
  `;

  bindDetailTabs();
  fillDetailPalette(asset);

  document.getElementById("copy-full-url")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    try {
      await navigator.clipboard.writeText(asset.url);
      button.textContent = "Copied";
      setTimeout(() => { button.textContent = "Copy"; }, 1200);
    } catch {
      button.textContent = "Copy failed";
    }
  });

  const copyButton = document.getElementById("copy-suggested");
  copyButton?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(optimizedUrl);
      copyButton.textContent = "Copied";
      setTimeout(() => { copyButton.textContent = "Copy URL"; }, 1200);
    } catch {
      copyButton.textContent = "Copy failed";
    }
  });
};

const renderNonCloudinaryDetail = (asset) => {
  const name = assetDisplayName(asset);
  const preview = asset.mediaType === "video"
    ? `<div class="asset-thumb is-video detail-preview-placeholder">Video</div>`
    : `<img class="detail-preview" src="${escapeHtml(asset.url)}" alt="" referrerpolicy="no-referrer" title="${escapeHtml(asset.url)}">`;

  els.detail.innerHTML = `
    ${preview}
    <p class="detail-title" title="${escapeHtml(name)}">${escapeHtml(name)}</p>
    <p class="detail-url-row">
      <span class="detail-url" title="${escapeHtml(asset.url)}">${escapeHtml(asset.url)}</span>
      <button type="button" class="ghost-button" id="copy-full-url">Copy full URL</button>
    </p>
    <div class="asset-meta-top">
      <span class="badge ${badgeClass(asset.classification)}">${classificationLabel(asset.classification)}</span>
      <span class="badge badge-type">${escapeHtml(asset.mediaType)}</span>
      <span class="badge badge-other">Preview only</span>
      ${asset.hostname ? `<span class="badge badge-type">${escapeHtml(asset.hostname)}</span>` : ""}
    </div>
    <p class="detail-note">This file isn’t delivered through Cloudinary. No optimization analysis or size comparison is run for it—preview only.</p>
  `;

  document.getElementById("copy-full-url")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    try {
      await navigator.clipboard.writeText(asset.url);
      button.textContent = "Copied";
      setTimeout(() => { button.textContent = "Copy full URL"; }, 1200);
    } catch {
      button.textContent = "Copy failed";
    }
  });
};

const renderDetail = async () => {
  const asset = listedAssets().find((item) => assetKey(item) === state.selectedId);
  if (!asset) {
    els.detail.innerHTML = `<p class="detail-empty">Select an item from the list to see file sizes and suggested improvements.</p>`;
    return;
  }

  if (!isAnalyzedAsset(asset)) {
    renderNonCloudinaryDetail(asset);
    return;
  }

  const needsMeasure = collectAssetMeasureTargets(asset).some((url) => !hasResolvedSize(url));
  renderDetailShell(asset, { measuring: needsMeasure });
  if (!needsMeasure) {
    renderSummary();
    return;
  }

  await measureAssetSizes(asset);
  if (state.selectedId !== assetKey(asset)) return;
  renderDetailShell(asset, { measuring: false });
  renderSummary();
};

const refreshViews = async () => {
  if (!state.scan) return;
  els.results.hidden = false;
  renderSummary();
  renderList();
  await renderDetail();
};

const runScan = async (rawUrl) => {
  if (state.abortController) state.abortController.abort();
  state.abortController = new AbortController();
  setError("");
  state.scan = null;
  state.selectedId = null;
  state.detailTab = "summary";
  state.sizes = new Map();
  state.page = 1;
  els.results.hidden = true;
  els.scannedPage.hidden = true;
  els.button.disabled = true;
  setStatus("Warming up the scanner…", true, { step: "lookup" });

  try {
    const result = await scanPage(rawUrl, {
      signal: state.abortController.signal,
      onStatus: (message, meta = {}) => setStatus(message, true, meta)
    });
    state.scan = result;
    const listed = result.assets.filter(isListedAsset);
    const preferred = listed.find(isAnalyzedAsset) || listed[0];
    state.selectedId = preferred ? assetKey(preferred) : null;
    history.replaceState({}, "", replaceAnalyzerQuery(window.location, { scan: result.requestedUrl }));
    setStatus(`Scan complete · ${listed.length} media item(s) in the list · ${result.summary.cloudinary + result.summary.customOrigin} Cloudinary · ${result.summary.other} other`);
    await refreshViews();
  } catch (error) {
    if (error.name === "AbortError") {
      hideWaitPanel();
      return;
    }
    setStatus("");
    setError(error.message || "Scan failed.");
  } finally {
    els.button.disabled = false;
  }
};

els.form.addEventListener("submit", (event) => {
  event.preventDefault();
  runScan(els.input.value);
});

document.querySelectorAll(".filter-row-primary .filter-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    document.querySelectorAll(".filter-row-primary .filter-chip").forEach((node) => node.classList.remove("is-active"));
    chip.classList.add("is-active");
    state.filter = chip.dataset.filter;
    state.page = 1;
    renderList();
  });
});

document.querySelectorAll(".filter-row-media .filter-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    document.querySelectorAll(".filter-row-media .filter-chip").forEach((node) => node.classList.remove("is-active"));
    chip.classList.add("is-active");
    state.mediaFilter = chip.dataset.mediaFilter;
    state.page = 1;
    renderList();
  });
});

els.pageSize?.addEventListener("change", () => {
  state.pageSize = getPageSize();
  state.page = 1;
  renderList();
});

els.pagePrevious?.addEventListener("click", () => {
  state.page = clampPage(state.page - 1, getTotalPages(filteredAssets().length));
  renderList();
  els.list.scrollTo({ top: 0, behavior: "smooth" });
});

els.pageNext?.addEventListener("click", () => {
  state.page = clampPage(state.page + 1, getTotalPages(filteredAssets().length));
  renderList();
  els.list.scrollTo({ top: 0, behavior: "smooth" });
});

els.pageInput?.addEventListener("change", () => {
  const totalPages = getTotalPages(filteredAssets().length);
  state.page = clampPage(Number(els.pageInput.value) || 1, totalPages);
  renderList();
  els.list.scrollTo({ top: 0, behavior: "smooth" });
});

const downloadBlob = (filename, content, type) => {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
};

const exportRows = () => {
  const rows = [];
  filteredAssets().forEach((asset) => {
    const originalUrl = asset.analysis.originalUrl || asset.url;
    const optimizedUrl = asset.analysis.suggestedUrl || "";
    const findings = sortFindingsForWalkthrough(asset.analysis.findings || []);
    const actionable = findings.filter((f) => f.severity === "error" || f.severity === "warning");
    const list = actionable.length ? actionable : (findings.length ? [findings[0]] : [null]);
    list.forEach((finding) => {
      rows.push({
        url: asset.url,
        mediaType: asset.mediaType,
        classification: asset.classification,
        hostname: asset.hostname,
        transforms: asset.transformSummary,
        severity: finding?.severity || "",
        impact: finding?.impact || "",
        findingTitle: finding?.title || "",
        why: finding?.why || "",
        action: finding?.action || "",
        fixOwner: finding ? fixOwnerLabel(finding.fixOwner) : "",
        findings: findings.map((item) => `${severityLabel(item.severity)}: ${item.title}`).join(" | "),
        suggestedUrl: optimizedUrl,
        originalBytes: bytesOf(sizeFor(originalUrl)) || null,
        currentBytes: bytesOf(sizeFor(asset.url)) || null,
        optimizedBytes: optimizedUrl ? (bytesOf(sizeFor(optimizedUrl)) || null) : null
      });
    });
  });
  return rows;
};

els.exportJson.addEventListener("click", () => {
  if (!state.scan) return;
  downloadBlob(
    "cloudinary-media-analyzer.json",
    JSON.stringify({
      pageUrl: state.scan.pageUrl,
      narrative: state.scan.summary.narrative,
      themes: state.scan.summary.themes,
      winsCount: state.scan.summary.winsCount,
      nonCloudinaryCount: state.scan.summary.other,
      exportedAt: new Date().toISOString(),
      assets: filteredAssets().map((asset) => ({
        url: asset.url,
        mediaType: asset.mediaType,
        classification: asset.classification,
        hostname: asset.hostname,
        transforms: asset.transformSummary,
        findings: asset.analysis.findings,
        suggestedUrl: asset.analysis.suggestedUrl || "",
        originalBytes: bytesOf(sizeFor(asset.analysis.originalUrl || asset.url)) || null,
        currentBytes: bytesOf(sizeFor(asset.url)) || null,
        optimizedBytes: asset.analysis.suggestedUrl
          ? (bytesOf(sizeFor(asset.analysis.suggestedUrl)) || null)
          : null
      }))
    }, null, 2),
    "application/json"
  );
});

els.exportCsv.addEventListener("click", () => {
  if (!state.scan) return;
  const rows = exportRows();
  const headers = Object.keys(rows[0] || {
    url: "", mediaType: "", classification: "", hostname: "", transforms: "",
    severity: "", impact: "", findingTitle: "", why: "", action: "", fixOwner: "",
    findings: "", suggestedUrl: "", originalBytes: "", currentBytes: "", optimizedBytes: ""
  });
  const escape = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const csv = [
    headers.join(","),
    ...rows.map((row) => headers.map((key) => escape(row[key])).join(","))
  ].join("\n");
  downloadBlob("cloudinary-media-analyzer.csv", csv, "text/csv");
});

els.exportSummary?.addEventListener("click", () => {
  if (!state.scan) return;
  const text = buildCustomerSummaryText({
    pageUrl: state.scan.pageUrl,
    summary: state.scan.summary,
    assets: analyzedAssets()
  });
  downloadBlob("cloudinary-media-analyzer-summary.html", text, "text/html;charset=utf-8");
});

const boot = () => {
  const { scan } = parseAnalyzerQuery(window.location.search);
  if (scan) {
    els.input.value = scan;
    runScan(scan);
  }
};

boot();
