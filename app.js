import { parseAnalyzerQuery, replaceAnalyzerQuery, safeDecodeURIComponent } from "./lib/deep-links.js";
import { classificationLabel } from "./lib/detect.js";
import { formatBytes, formatSavings, measureUrlsInBatches } from "./lib/measurements.js";
import { SAMPLE_SCAN_PAGES, scanPage } from "./lib/scanner.js";

const state = {
  scan: null,
  filter: "all",
  selectedId: null,
  sizes: new Map(),
  measuring: false,
  abortController: null
};

const els = {
  form: document.getElementById("scan-form"),
  input: document.getElementById("page-url"),
  button: document.getElementById("scan-button"),
  status: document.getElementById("scan-status"),
  error: document.getElementById("scan-error"),
  samples: document.querySelector(".sample-chips"),
  results: document.getElementById("results"),
  summary: document.getElementById("summary-strip"),
  list: document.getElementById("asset-list"),
  detail: document.getElementById("asset-detail"),
  exportJson: document.getElementById("export-json"),
  exportCsv: document.getElementById("export-csv")
};

SAMPLE_SCAN_PAGES.forEach((sample) => {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = sample.label;
  button.addEventListener("click", () => {
    els.input.value = sample.url;
    els.form.requestSubmit();
  });
  els.samples.append(button);
});

const setStatus = (message, busy = false) => {
  els.status.textContent = message || "";
  els.status.classList.toggle("is-busy", busy);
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

const filteredAssets = () => {
  const assets = state.scan?.assets || [];
  if (state.filter === "all") return assets;
  if (state.filter === "recommendations") {
    return assets.filter((asset) =>
      asset.analysis.findings.some((finding) => finding.severity === "error" || finding.severity === "warning")
    );
  }
  return assets.filter((asset) => asset.classification === state.filter);
};

const sizeFor = (url) => {
  if (!url) return null;
  return state.sizes.get(url) || null;
};

const sizeLabel = (entry) => {
  if (!entry || entry.unavailable || !entry.bytes) return "Unavailable";
  return formatBytes(entry.bytes);
};

const bytesOf = (entry) => (entry && !entry.unavailable ? entry.bytes : 0);

const computeAggregateSavings = (assets) => {
  let saved = 0;
  let countable = 0;
  assets.forEach((asset) => {
    const current = sizeFor(asset.url);
    const optimizedUrl = asset.analysis.suggestedUrl || asset.url;
    const optimized = sizeFor(optimizedUrl);
    if (bytesOf(current) > 0 && bytesOf(optimized) > 0) {
      saved += Math.max(0, bytesOf(current) - bytesOf(optimized));
      countable += 1;
    }
  });
  return { saved, countable };
};

const badgeClass = (classification) => {
  if (classification === "cloudinary") return "badge-cloudinary";
  if (classification === "custom_origin") return "badge-custom";
  if (classification === "data") return "badge-data";
  return "badge-other";
};

const worstSeverity = (findings) => {
  if (findings.some((finding) => finding.severity === "error")) return "error";
  if (findings.some((finding) => finding.severity === "warning")) return "warning";
  if (findings.length) return "info";
  return null;
};

const renderSummary = () => {
  const { summary, helper, pageUrl } = state.scan;
  const { saved } = computeAggregateSavings(state.scan.assets);
  els.summary.innerHTML = `
    <div class="summary-stat"><span>Page</span><strong title="${pageUrl}">${new URL(pageUrl).hostname}</strong></div>
    <div class="summary-stat"><span>Assets</span><strong>${summary.total}</strong></div>
    <div class="summary-stat"><span>Cloudinary</span><strong>${summary.cloudinary}</strong></div>
    <div class="summary-stat"><span>Custom origin</span><strong>${summary.customOrigin}</strong></div>
    <div class="summary-stat"><span>Not Cloudinary</span><strong>${summary.other}</strong></div>
    <div class="summary-stat"><span>Issues</span><strong>${summary.issueCount}</strong></div>
    <div class="summary-stat"><span>Potential savings</span><strong>${saved ? formatBytes(saved) : "—"}</strong></div>
    <div class="summary-stat"><span>Helpers</span><strong>${helper.status}</strong></div>
  `;
};

const thumbHtml = (asset) => {
  if (asset.mediaType === "video") {
    return `<div class="asset-thumb is-video" aria-hidden="true">VIDEO</div>`;
  }
  if (asset.classification === "data") {
    return `<div class="asset-thumb is-missing" aria-hidden="true">DATA</div>`;
  }
  return `<img class="asset-thumb" src="${asset.url}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.classList.add('is-missing');this.replaceWith(Object.assign(document.createElement('div'),{className:'asset-thumb is-missing',textContent:'N/A'}));">`;
};

const renderList = () => {
  const assets = filteredAssets();
  if (!assets.length) {
    els.list.innerHTML = `<p class="detail-empty">No assets match this filter.</p>`;
    return;
  }

  els.list.innerHTML = assets.map((asset, index) => {
    const originalUrl = asset.analysis.originalUrl || asset.url;
    const optimizedUrl = asset.analysis.suggestedUrl;
    const current = sizeLabel(sizeFor(asset.url));
    const original = sizeLabel(sizeFor(originalUrl));
    const optimized = optimizedUrl ? sizeLabel(sizeFor(optimizedUrl)) : "—";
    const savings = formatSavings(bytesOf(sizeFor(asset.url)), bytesOf(sizeFor(optimizedUrl)));
    const severity = worstSeverity(asset.analysis.findings);
    const selected = assetKey(asset) === state.selectedId ? "is-selected" : "";
    return `
      <button type="button" class="asset-row ${selected}" data-id="${encodeURIComponent(asset.url)}" style="animation-delay:${Math.min(index, 12) * 30}ms">
        ${thumbHtml(asset)}
        <div class="asset-meta">
          <div class="asset-meta-top">
            <span class="badge ${badgeClass(asset.classification)}">${classificationLabel(asset.classification)}</span>
            <span class="badge badge-type">${asset.mediaType}</span>
            ${severity ? `<span class="badge badge-${severity}">${severity}</span>` : ""}
          </div>
          <p class="asset-url" title="${asset.url}">${asset.url}</p>
          <div class="asset-sizes">
            <span>Original <b>${original}</b></span>
            <span>Current <b>${current}</b></span>
            <span>Optimized <b>${optimized}</b>${optimizedUrl && savings !== "—" ? ` · ${savings}` : ""}</span>
          </div>
        </div>
      </button>
    `;
  }).join("");

  els.list.querySelectorAll(".asset-row").forEach((row) => {
    row.addEventListener("click", () => {
      state.selectedId = safeDecodeURIComponent(row.dataset.id);
      renderList();
      renderDetail();
    });
  });
};

const renderDetail = () => {
  const asset = (state.scan?.assets || []).find((item) => assetKey(item) === state.selectedId);
  if (!asset) {
    els.detail.innerHTML = `<p class="detail-empty">Select an asset to inspect transformations, findings, and sizes.</p>`;
    return;
  }

  const originalUrl = asset.analysis.originalUrl || asset.url;
  const optimizedUrl = asset.analysis.suggestedUrl;
  const tokens = asset.analysis.parsed?.tokens || [];
  const findings = asset.analysis.findings || [];
  const preview = asset.mediaType === "video"
    ? `<div class="asset-thumb is-video" style="width:100%;height:160px">VIDEO</div>`
    : `<img class="detail-preview" src="${asset.url}" alt="" referrerpolicy="no-referrer">`;

  els.detail.innerHTML = `
    ${preview}
    <p class="detail-title">${asset.url}</p>
    <div class="asset-meta-top">
      <span class="badge ${badgeClass(asset.classification)}">${classificationLabel(asset.classification)}</span>
      <span class="badge badge-type">${asset.mediaType}</span>
      ${asset.cloudName ? `<span class="badge badge-type">cloud: ${asset.cloudName}</span>` : ""}
      ${asset.deliveryType ? `<span class="badge badge-type">${asset.deliveryType}</span>` : ""}
    </div>
    <div class="size-grid">
      <div class="size-cell">
        <span>Original</span>
        <strong>${sizeLabel(sizeFor(originalUrl))}</strong>
      </div>
      <div class="size-cell">
        <span>Current</span>
        <strong>${sizeLabel(sizeFor(asset.url))}</strong>
      </div>
      <div class="size-cell">
        <span>Optimized</span>
        <strong>${optimizedUrl ? sizeLabel(sizeFor(optimizedUrl)) : "—"}</strong>
        ${optimizedUrl ? `<em>${formatSavings(bytesOf(sizeFor(asset.url)), bytesOf(sizeFor(optimizedUrl)))}</em>` : ""}
      </div>
    </div>
    <h3>Transformations</h3>
    <div class="transform-chips">
      ${tokens.length ? tokens.map((token) => `<span>${token}</span>`).join("") : "<span>None</span>"}
    </div>
    <h3>Findings</h3>
    <ul class="findings-list">
      ${findings.length ? findings.map((finding) => `
        <li>
          <span class="badge badge-${finding.severity}">${finding.severity}</span>
          ${finding.message}
          ${finding.docsUrl ? `<div><a href="${finding.docsUrl}" target="_blank" rel="noreferrer">Docs ↗</a></div>` : ""}
        </li>
      `).join("") : "<li>No issues detected for this asset.</li>"}
    </ul>
    ${optimizedUrl ? `
      <div class="suggested-box">
        <strong>Suggested delivery URL</strong>
        <code id="suggested-url">${optimizedUrl}</code>
        <button type="button" class="ghost-button" id="copy-suggested">Copy URL</button>
      </div>
    ` : ""}
  `;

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

const refreshViews = () => {
  if (!state.scan) return;
  els.results.hidden = false;
  renderSummary();
  renderList();
  renderDetail();
};

const collectMeasureTargets = (assets) => {
  const urls = [];
  assets.forEach((asset) => {
    if (asset.classification === "data") return;
    urls.push(asset.url);
    if (asset.analysis.originalUrl) urls.push(asset.analysis.originalUrl);
    if (asset.analysis.suggestedUrl) urls.push(asset.analysis.suggestedUrl);
  });
  return urls;
};

const measureSizes = async (assets) => {
  state.measuring = true;
  const targets = collectMeasureTargets(assets);
  setStatus(`Measuring file sizes (0/${targets.length})…`, true);
  await measureUrlsInBatches(targets, {
    concurrency: 4,
    cache: state.sizes,
    onProgress: ({ completed, total }) => {
      setStatus(`Measuring file sizes (${completed}/${total})…`, true);
      if (completed === total || completed % 4 === 0) refreshViews();
    }
  });
  state.measuring = false;
  setStatus(`Scan complete · ${assets.length} assets · sizes measured`);
  refreshViews();
};

const runScan = async (rawUrl) => {
  if (state.abortController) state.abortController.abort();
  state.abortController = new AbortController();
  setError("");
  state.scan = null;
  state.selectedId = null;
  state.sizes = new Map();
  els.results.hidden = true;
  els.button.disabled = true;
  setStatus("Starting scan…", true);

  try {
    const result = await scanPage(rawUrl, {
      signal: state.abortController.signal,
      onStatus: (message) => setStatus(message, true)
    });
    state.scan = result;
    if (result.assets[0]) state.selectedId = result.assets[0].url;
    history.replaceState({}, "", replaceAnalyzerQuery(window.location, { scan: result.requestedUrl }));
    refreshViews();
    await measureSizes(result.assets);
  } catch (error) {
    if (error.name === "AbortError") return;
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

document.querySelectorAll(".filter-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    document.querySelectorAll(".filter-chip").forEach((node) => node.classList.remove("is-active"));
    chip.classList.add("is-active");
    state.filter = chip.dataset.filter;
    renderList();
  });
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

const exportRows = () => filteredAssets().map((asset) => {
  const originalUrl = asset.analysis.originalUrl || asset.url;
  const optimizedUrl = asset.analysis.suggestedUrl || "";
  return {
    url: asset.url,
    mediaType: asset.mediaType,
    classification: asset.classification,
    hostname: asset.hostname,
    transforms: asset.transformSummary,
    findings: asset.analysis.findings.map((finding) => `${finding.severity}:${finding.code}`).join("|"),
    suggestedUrl: optimizedUrl,
    originalBytes: bytesOf(sizeFor(originalUrl)) || null,
    currentBytes: bytesOf(sizeFor(asset.url)) || null,
    optimizedBytes: optimizedUrl ? (bytesOf(sizeFor(optimizedUrl)) || null) : null
  };
});

els.exportJson.addEventListener("click", () => {
  if (!state.scan) return;
  downloadBlob(
    "cloudinary-media-analyzer.json",
    JSON.stringify({ pageUrl: state.scan.pageUrl, exportedAt: new Date().toISOString(), assets: exportRows() }, null, 2),
    "application/json"
  );
});

els.exportCsv.addEventListener("click", () => {
  if (!state.scan) return;
  const rows = exportRows();
  const headers = Object.keys(rows[0] || {
    url: "", mediaType: "", classification: "", hostname: "", transforms: "", findings: "",
    suggestedUrl: "", originalBytes: "", currentBytes: "", optimizedBytes: ""
  });
  const escape = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const csv = [
    headers.join(","),
    ...rows.map((row) => headers.map((key) => escape(row[key])).join(","))
  ].join("\n");
  downloadBlob("cloudinary-media-analyzer.csv", csv, "text/csv");
});

const boot = () => {
  const { scan } = parseAnalyzerQuery(window.location.search);
  if (scan) {
    els.input.value = scan;
    runScan(scan);
  }
};

boot();
