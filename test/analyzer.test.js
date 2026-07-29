import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyAssetUrl,
  DEMO_FETCH_CLOUD,
  hasCloudinaryDeliveryPath,
  isCloudinaryHostname
} from "../lib/detect.js";
import {
  buildOriginalDeliveryUrl,
  parseCloudinaryUrl,
  rebuildDeliveryUrl,
  summarizeTransforms,
  tryParseCloudinaryUrl
} from "../lib/parse-url.js";
import {
  analyzeCloudinaryAsset,
  analyzeNonCloudinaryAsset,
  buildCustomerSummaryText,
  buildExecutiveNarrative,
  buildFetchOptimizedUrl,
  buildThemeSummary,
  FIX_OWNER,
  IMPACT,
  sortFindingsForWalkthrough
} from "../lib/recommendations.js";
import {
  applyCrossAssetFindings,
  extractSrcsetUrls,
  isPrivatePageHostname,
  normalizePageUrl,
  stripMarkdownUrlDelimiter,
  summarizeAssets
} from "../lib/scanner.js";
import { formatBytes, formatSavings } from "../lib/measurements.js";
import { buildAnalyzerQuery, parseAnalyzerQuery } from "../lib/deep-links.js";

test("detects cloudinary hosts and delivery paths", () => {
  assert.equal(isCloudinaryHostname("res.cloudinary.com"), true);
  assert.equal(isCloudinaryHostname("images.example.com"), false);
  assert.equal(hasCloudinaryDeliveryPath("/image/upload/v1/x.jpg"), true);
  assert.equal(classifyAssetUrl("https://res.cloudinary.com/demo/image/upload/v1/a.jpg"), "cloudinary");
  assert.equal(
    classifyAssetUrl("https://media.example.com/image/upload/v1/a.jpg"),
    "custom_origin"
  );
  assert.equal(classifyAssetUrl("https://cdn.example.com/hero.jpg"), "other");
  assert.equal(classifyAssetUrl("data:image/png;base64,abc"), "data");
});

test("parses delivery URLs and original rebuild", () => {
  const parsed = parseCloudinaryUrl(
    "https://res.cloudinary.com/demo/image/upload/c_fill,w_360/f_auto/q_auto/v1/folder/hero.jpg"
  );
  assert.equal(parsed.cloudName, "demo");
  assert.equal(parsed.resourceType, "image");
  assert.equal(parsed.deliveryType, "upload");
  assert.deepEqual(parsed.tokens, ["c_fill", "w_360", "f_auto", "q_auto"]);
  assert.equal(
    buildOriginalDeliveryUrl(parsed),
    "https://res.cloudinary.com/demo/image/upload/v1/folder/hero.jpg"
  );
  assert.equal(
    rebuildDeliveryUrl(parsed, ["c_fill,w_360", "f_auto", "q_auto"]),
    "https://res.cloudinary.com/demo/image/upload/c_fill,w_360/f_auto/q_auto/v1/folder/hero.jpg"
  );
  assert.equal(summarizeTransforms(parsed.tokens), "c_fill, w_360, f_auto, q_auto");
  assert.equal(tryParseCloudinaryUrl("https://example.com/x.jpg"), null);
});

test("recommendations add f_auto/q_auto and explain why", () => {
  const analysis = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/upload/w_800/v1/sample.jpg"
  );
  const missingFormat = analysis.findings.find((finding) => finding.code === "missing_f_auto");
  assert.ok(missingFormat);
  assert.equal(missingFormat.severity, "warning");
  assert.equal(missingFormat.impact, IMPACT.BANDWIDTH);
  assert.equal(missingFormat.fixOwner, FIX_OWNER.DEVELOPER);
  assert.match(missingFormat.title, /modern format/i);
  assert.match(missingFormat.why, /webp|avif|format/i);
  assert.match(missingFormat.action, /f_auto/i);
  assert.ok(analysis.findings.some((finding) => finding.code === "missing_q_auto"));
  assert.match(analysis.suggestedUrl, /f_auto/);
  assert.match(analysis.suggestedUrl, /q_auto/);
  assert.equal(
    analysis.originalUrl,
    "https://res.cloudinary.com/demo/image/upload/v1/sample.jpg"
  );

  const remote = analyzeNonCloudinaryAsset("https://images.example.com/photo.jpg");
  assert.ok(remote.suggestedUrl.includes(DEMO_FETCH_CLOUD));
  assert.ok(remote.suggestedUrl.includes("/image/fetch/f_auto,q_auto/"));
  assert.match(remote.findings[0].title, /isn’t delivered through Cloudinary/i);
  assert.ok(remote.findings[0].why);
  assert.ok(remote.findings[0].action);
  assert.equal(
    buildFetchOptimizedUrl("https://images.example.com/photo.jpg"),
    `https://res.cloudinary.com/${DEMO_FETCH_CLOUD}/image/fetch/f_auto,q_auto/${encodeURIComponent("https://images.example.com/photo.jpg")}`
  );
});

test("URL findings: no resize, hardcoded format/quality, crop gravity, gif, video", () => {
  const bare = analyzeCloudinaryAsset("https://res.cloudinary.com/demo/image/upload/v1/hero.jpg");
  assert.ok(bare.findings.some((f) => f.code === "no_resize"));
  assert.equal(bare.findings.find((f) => f.code === "missing_f_auto")?.severity, "info");

  const hardcoded = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/upload/w_600,f_jpg,q_80/v1/photo.jpg"
  );
  assert.ok(hardcoded.findings.some((f) => f.code === "hardcoded_format"));
  assert.ok(hardcoded.findings.some((f) => f.code === "hardcoded_quality"));
  assert.match(hardcoded.suggestedUrl, /f_auto/);
  assert.match(hardcoded.suggestedUrl, /q_auto/);
  assert.doesNotMatch(hardcoded.suggestedUrl, /f_jpg/);
  assert.doesNotMatch(hardcoded.suggestedUrl, /q_80/);

  const crop = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/upload/c_fill,w_400,h_400/v1/face.jpg"
  );
  assert.ok(crop.findings.some((f) => f.code === "crop_no_gravity"));
  assert.equal(crop.findings.find((f) => f.code === "crop_no_gravity").impact, IMPACT.VISUAL);
  assert.match(crop.suggestedUrl, /g_auto/);
  assert.match(crop.suggestedUrl, /f_auto/);

  const gif = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/upload/v1/motion.gif"
  );
  assert.ok(gif.findings.some((f) => f.code === "gif_as_image"));

  const video = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/video/upload/v1/clip.mp4"
  );
  assert.ok(video.findings.some((f) => f.code === "video_no_streaming"));
  assert.equal(video.findings.find((f) => f.code === "video_no_streaming").impact, IMPACT.VIDEO);

  const fetchAsset = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/fetch/https://example.com/a.jpg"
  );
  assert.ok(fetchAsset.findings.some((f) => f.code === "fetch_hygiene"));
});

test("HTML context findings: lazy LCP, responsive markup, alt", () => {
  const lazy = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/upload/w_1200/f_auto/q_auto/v1/hero.jpg",
    {
      htmlContext: {
        loading: "lazy",
        alt: "Hero",
        altMissing: false,
        hasSrcset: false,
        hasSizes: false,
        attrWidth: null,
        attrHeight: null,
        domOrder: 0,
        tag: "img"
      }
    }
  );
  assert.ok(lazy.findings.some((f) => f.code === "lazy_lcp_risk"));
  assert.ok(lazy.findings.some((f) => f.code === "missing_responsive_markup"));

  const missingAlt = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/upload/w_400/f_auto/q_auto/v1/card.jpg",
    {
      htmlContext: {
        loading: "eager",
        alt: null,
        altMissing: true,
        hasSrcset: true,
        hasSizes: true,
        attrWidth: 400,
        attrHeight: 300,
        domOrder: 5,
        tag: "img"
      }
    }
  );
  assert.ok(missingAlt.findings.some((f) => f.code === "missing_alt"));
  assert.equal(missingAlt.findings.find((f) => f.code === "missing_alt").impact, IMPACT.ACCESSIBILITY);

  const withHelperGap = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/upload/w_1600/v1/wide.jpg",
    { helperStatus: "missing" }
  );
  assert.ok(withHelperGap.findings.some((f) => f.code === "missing_client_hints_path"));
});

test("findings sort by severity then impact", () => {
  const sorted = sortFindingsForWalkthrough([
    { severity: "info", impact: IMPACT.SPEED, code: "a" },
    { severity: "warning", impact: IMPACT.ACCESSIBILITY, code: "b" },
    { severity: "warning", impact: IMPACT.SPEED, code: "c" },
    { severity: "error", impact: IMPACT.VISUAL, code: "d" }
  ]);
  assert.deepEqual(sorted.map((f) => f.code), ["d", "c", "b", "a"]);
});

test("cross-asset duplicates, themes, narrative, wins", () => {
  const assets = [
    {
      classification: "cloudinary",
      transformSummary: "c_fill, w_400",
      analysis: {
        publicIdKey: "demo|image|shared.jpg",
        parsed: { tokens: ["c_fill", "w_400"] },
        findings: [
          { severity: "warning", code: "crop_no_gravity", impact: IMPACT.VISUAL, title: "Crop" },
          { severity: "info", code: "missing_f_auto", impact: IMPACT.BANDWIDTH, title: "Format" }
        ]
      }
    },
    {
      classification: "cloudinary",
      transformSummary: "c_fill, w_800",
      analysis: {
        publicIdKey: "demo|image|shared.jpg",
        parsed: { tokens: ["c_fill", "w_800", "f_auto"] },
        findings: [
          { severity: "warning", code: "crop_no_gravity", impact: IMPACT.VISUAL, title: "Crop" }
        ]
      }
    },
    {
      classification: "cloudinary",
      transformSummary: "f_auto, q_auto",
      analysis: {
        publicIdKey: "demo|image|ok.jpg",
        parsed: { tokens: ["f_auto", "q_auto", "w_400"] },
        findings: []
      }
    }
  ];

  applyCrossAssetFindings(assets);
  assert.ok(assets[0].analysis.findings.some((f) => f.code === "duplicate_derivatives"));
  assert.ok(assets[1].analysis.findings.some((f) => f.code === "duplicate_derivatives"));

  const themes = buildThemeSummary(assets);
  assert.ok(themes.some((t) => t.code === "crop_no_gravity" && t.count === 2));

  const summary = summarizeAssets(assets);
  assert.equal(summary.winsCount, 1);
  assert.ok(summary.narrative);
  assert.match(summary.narrative, /publicly visible/i);
  assert.ok(summary.themes.length);

  const narrative = buildExecutiveNarrative({
    listedCount: 3,
    winsCount: 1,
    themes: summary.themes,
    withAutoFormat: 2
  });
  assert.match(narrative, /Top opportunity/i);

  const text = buildCustomerSummaryText({
    pageUrl: "https://example.com",
    summary,
    assets
  });
  assert.match(text, /customer summary/i);
  assert.match(text, /Already looking good/i);
  assert.match(text, /Why:/i);
  assert.match(text, /Who can usually fix this/i);
});

test("scanner helpers validate pages and srcset", () => {
  assert.equal(normalizePageUrl("cloudinary.com").hostname, "cloudinary.com");
  assert.throws(() => normalizePageUrl("http://localhost/page"));
  assert.equal(isPrivatePageHostname("127.0.0.1"), true);
  assert.equal(isPrivatePageHostname("cloudinary.com"), false);
  assert.deepEqual(
    extractSrcsetUrls("https://a.com/1.jpg 1x, https://a.com/2.jpg 2x"),
    ["https://a.com/1.jpg", "https://a.com/2.jpg"]
  );
  assert.equal(
    stripMarkdownUrlDelimiter("https://res.cloudinary.com/demo/image/upload/v1/a.jpg)"),
    "https://res.cloudinary.com/demo/image/upload/v1/a.jpg"
  );
});

test("formatters and deep links", () => {
  assert.equal(formatBytes(1500), "1.5 KB");
  assert.equal(formatSavings(1000, 700), "−300 B (30%)");
  assert.deepEqual(parseAnalyzerQuery("?scan=https%3A%2F%2Fexample.com"), {
    scan: "https://example.com"
  });
  assert.equal(buildAnalyzerQuery({ scan: "https://example.com" }), "?scan=https%3A%2F%2Fexample.com");
});
