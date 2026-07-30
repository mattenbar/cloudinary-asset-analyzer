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
  buildGeneralSuggestions,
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
import { formatBytes, formatDimensions, formatSavings, getResourceDetails } from "../lib/measurements.js";
import { buildAnalyzerQuery, parseAnalyzerQuery } from "../lib/deep-links.js";
import {
  buildOriginalDerivedComparison,
  buildTransformationSequences,
  describeTransformToken,
  formatAspectRatio,
  formatByteDelta,
  parsePublicIdMeta,
  resolveAssetFormat
} from "../lib/detail-analysis.js";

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
  assert.ok(remote.suggestedUrl.includes("/image/fetch/f_auto/q_auto/"));
  assert.match(remote.findings[0].title, /isn’t delivered through Cloudinary/i);
  assert.ok(remote.findings[0].why);
  assert.ok(remote.findings[0].action);
  assert.equal(
    buildFetchOptimizedUrl("https://images.example.com/photo.jpg"),
    `https://res.cloudinary.com/${DEMO_FETCH_CLOUD}/image/fetch/f_auto/q_auto/${encodeURIComponent("https://images.example.com/photo.jpg")}`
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
        fetchPriority: null,
        alt: "Hero",
        altMissing: false,
        hasSrcset: false,
        hasSizes: false,
        attrWidth: null,
        attrHeight: null,
        inPicture: false,
        seoKind: null,
        domOrder: 0,
        tag: "img"
      }
    }
  );
  assert.ok(lazy.findings.some((f) => f.code === "lazy_lcp_risk"));
  assert.ok(lazy.findings.some((f) => f.code === "missing_responsive_markup"));
  assert.ok(lazy.findings.some((f) => f.code === "missing_fetchpriority_lcp"));
  assert.ok(lazy.findings.some((f) => f.code === "missing_width_height"));
  assert.ok(lazy.findings.some((f) => f.code === "missing_dpr_auto"));
  assert.match(lazy.suggestedUrl, /dpr_auto/);

  const missingAlt = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/upload/w_400/f_auto/q_auto/v1/card.jpg",
    {
      htmlContext: {
        loading: "eager",
        fetchPriority: null,
        alt: null,
        altMissing: true,
        hasSrcset: true,
        hasSizes: true,
        attrWidth: 400,
        attrHeight: 300,
        inPicture: false,
        seoKind: null,
        domOrder: 5,
        tag: "img"
      }
    }
  );
  assert.ok(missingAlt.findings.some((f) => f.code === "missing_alt"));
  assert.equal(missingAlt.findings.find((f) => f.code === "missing_alt").impact, IMPACT.ACCESSIBILITY);
  assert.ok(missingAlt.findings.some((f) => f.code === "missing_lazy_below_fold"));

  const artDirection = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/upload/c_fill,w_800,h_600,g_auto/f_auto/q_auto/v1/product.jpg",
    {
      htmlContext: {
        loading: "lazy",
        fetchPriority: null,
        alt: "Product",
        altMissing: false,
        hasSrcset: true,
        hasSizes: true,
        attrWidth: 800,
        attrHeight: 600,
        inPicture: false,
        seoKind: null,
        domOrder: 4,
        tag: "img"
      }
    }
  );
  assert.ok(artDirection.findings.some((f) => f.code === "picture_art_direction"));

  const social = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/upload/v1/share.jpg",
    {
      htmlContext: {
        loading: null,
        fetchPriority: null,
        alt: null,
        altMissing: false,
        hasSrcset: false,
        hasSizes: false,
        attrWidth: null,
        attrHeight: null,
        inPicture: false,
        seoKind: "og:image",
        domOrder: null,
        tag: "meta"
      }
    }
  );
  assert.ok(social.findings.some((f) => f.code === "seo_social_image"));

  const withHelperGap = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/upload/w_1600/v1/wide.jpg",
    { helperStatus: "missing" }
  );
  assert.ok(withHelperGap.findings.some((f) => f.code === "missing_client_hints_path"));
  assert.match(withHelperGap.findings.find((f) => f.code === "missing_client_hints_path").why, /Client Hints/i);

  const dprWithHelper = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/upload/w_800/f_auto/q_auto/v1/card.jpg",
    { helperStatus: "detected" }
  );
  assert.equal(dprWithHelper.findings.find((f) => f.code === "missing_dpr_auto")?.severity, "warning");

  const fixedDpr = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/upload/w_800,dpr_2.0/f_auto/q_auto/v1/card.jpg"
  );
  assert.ok(fixedDpr.findings.some((f) => f.code === "fixed_dpr"));
  assert.match(fixedDpr.suggestedUrl, /dpr_auto/);
  assert.doesNotMatch(fixedDpr.suggestedUrl, /dpr_2/);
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
  assert.match(text, /<!DOCTYPE html>/i);
  assert.match(text, /Customer Summary/);
  assert.match(text, /Walkthrough summary/);
  assert.match(text, /Already looking good/);
  assert.match(text, /<strong>Why:<\/strong>/);
  assert.match(text, /Usually fixed by/);
  assert.match(text, /Items that need improvement/);
  assert.match(text, /class="assets"/);
});

test("general suggestions react to helper, migration, and auto-format signals", () => {
  const helperMissing = buildGeneralSuggestions({
    helper: { status: "missing" },
    total: 10,
    other: 0,
    cloudinary: 2,
    customOrigin: 0,
    withAutoFormat: 2,
    themes: []
  });
  assert.ok(helperMissing.some((tip) => tip.code === "adopt_responsive_helper"));
  assert.match(helperMissing.find((tip) => tip.code === "adopt_responsive_helper").action, /Client Hints/i);
  assert.ok(!helperMissing.some((tip) => tip.code === "media_optimizer"));
  assert.equal(helperMissing.length, 1);

  const migrate = buildGeneralSuggestions({
    helper: { status: "detected" },
    total: 10,
    other: 4,
    cloudinary: 6,
    customOrigin: 0,
    withAutoFormat: 6,
    themes: []
  });
  assert.ok(migrate.some((tip) => tip.code === "migrate_off_platform"));
  assert.match(migrate.find((tip) => tip.code === "migrate_off_platform").action, /Media Optimizer/i);

  const autoFormat = buildGeneralSuggestions({
    helper: { status: "detected" },
    total: 4,
    other: 0,
    cloudinary: 4,
    customOrigin: 0,
    withAutoFormat: 1,
    themes: [{ code: "missing_f_auto", count: 3, impact: IMPACT.BANDWIDTH }]
  });
  assert.ok(autoFormat.some((tip) => tip.code === "default_f_auto_q_auto"));
  assert.match(
    autoFormat.find((tip) => tip.code === "default_f_auto_q_auto").action,
    /do not put f_auto or q_auto inside the named definition/i
  );
  assert.ok(autoFormat.length <= 5);

  const namedOnly = buildGeneralSuggestions({
    helper: { status: "detected" },
    total: 3,
    other: 0,
    cloudinary: 3,
    customOrigin: 0,
    withAutoFormat: 3,
    themes: [
      { code: "hardcoded_format", count: 1, impact: IMPACT.BANDWIDTH },
      { code: "no_transforms", count: 1, impact: IMPACT.BANDWIDTH }
    ]
  });
  assert.ok(namedOnly.some((tip) => tip.code === "named_transforms"));
  assert.match(
    namedOnly.find((tip) => tip.code === "named_transforms").action,
    /Keep f_auto and q_auto out of those definitions/i
  );

  const videoOptOnly = buildGeneralSuggestions({
    helper: { status: "detected" },
    total: 2,
    other: 0,
    cloudinary: 2,
    customOrigin: 0,
    withAutoFormat: 2,
    themes: [{ code: "video_optimization", count: 2, impact: IMPACT.VIDEO }]
  });
  assert.ok(!videoOptOnly.some((tip) => tip.code === "video_adaptive"));
  assert.ok(videoOptOnly.some((tip) => tip.code === "default_f_auto_q_auto"));

  const empty = buildGeneralSuggestions({
    helper: { status: "unknown" },
    total: 0,
    other: 0,
    cloudinary: 0,
    customOrigin: 0,
    withAutoFormat: 0,
    themes: []
  });
  assert.deepEqual(empty, []);

  const summary = summarizeAssets([
    {
      classification: "cloudinary",
      analysis: {
        parsed: { tokens: ["w_400"] },
        findings: [
          { severity: "warning", code: "missing_f_auto", impact: IMPACT.BANDWIDTH, title: "Format" }
        ]
      }
    },
    {
      classification: "other",
      analysis: { findings: [] }
    },
    {
      classification: "other",
      analysis: { findings: [] }
    },
    {
      classification: "other",
      analysis: { findings: [] }
    }
  ], { helper: { status: "missing" } });
  assert.ok(summary.generalSuggestions.some((tip) => tip.code === "adopt_responsive_helper"));
  assert.ok(summary.generalSuggestions.some((tip) => tip.code === "migrate_off_platform"));
  assert.ok(summary.generalSuggestions.some((tip) => tip.code === "default_f_auto_q_auto"));

  const exportText = buildCustomerSummaryText({
    pageUrl: "https://example.com",
    summary,
    assets: []
  });
  assert.match(exportText, /General suggestions/i);
  assert.match(exportText, /automatic format and quality/i);
});

test("named transformation findings warn not to hide f_auto/q_auto", () => {
  const analysis = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/upload/t_thumb/v1/sample.jpg"
  );
  const named = analysis.findings.find((f) => f.code === "named_transformation");
  assert.ok(named);
  assert.match(named.why, /not effective inside a named definition/i);
  assert.match(named.action, /t_your_preset\/f_auto\/q_auto/i);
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
  assert.equal(formatDimensions(1920, 1080), "1920×1080");
  assert.equal(formatDimensions(800, null), "800×—");
  assert.equal(formatDimensions(0, 0), "—");
  assert.equal(formatSavings(1000, 700), "−300 B (30%)");
  assert.deepEqual(
    getResourceDetails("https://example.com/a.jpg", {
      getEntriesByName: () => [{
        encodedBodySize: 0,
        transferSize: 0,
        serverTiming: [{ name: "content-info", description: "bytes=1234,w=1600,h=900" }]
      }]
    }),
    { bytes: 1234, transferBytes: 0, wasCached: false, width: 1600, height: 900 }
  );
  assert.deepEqual(parseAnalyzerQuery("?scan=https%3A%2F%2Fexample.com"), {
    scan: "https://example.com"
  });
  assert.equal(buildAnalyzerQuery({ scan: "https://example.com" }), "?scan=https%3A%2F%2Fexample.com");
});

test("detail analysis: formats, sequences, original vs derived", () => {
  assert.equal(formatAspectRatio(265, 353), "265:353");
  assert.equal(resolveAssetFormat({ contentType: "image/webp" }), "webp");
  assert.equal(resolveAssetFormat({ tokens: ["f_auto"], url: "https://res.cloudinary.com/demo/image/upload/v1/a.jpg" }), "auto");
  assert.equal(describeTransformToken("ar_3:4").label, "Aspect ratio");
  assert.equal(describeTransformToken("c_fill").value, "fill");
  assert.equal(describeTransformToken("w_265").value, "265");

  const parsed = parseCloudinaryUrl(
    "https://res.cloudinary.com/demo/image/upload/ar_3:4,c_fill,g_auto,w_265/dpr_auto,q_auto/v1710000000/folder/hero.jpg"
  );
  const meta = parsePublicIdMeta(parsed);
  assert.equal(meta.publicId, "folder/hero");
  assert.equal(meta.version, "v1710000000");
  assert.equal(meta.extension, "jpg");

  const sequences = buildTransformationSequences(parsed.transformationSegments);
  assert.equal(sequences.length, 2);
  assert.equal(sequences[0].raw, "ar_3:4,c_fill,g_auto,w_265");
  assert.ok(sequences[0].items.some((item) => item.label === "Width" && item.value === "265"));
  assert.equal(sequences[1].raw, "dpr_auto,q_auto");

  const comparison = buildOriginalDerivedComparison({
    originalBytes: 272540,
    derivedBytes: 18572,
    originalWidth: 376,
    originalHeight: 500,
    derivedWidth: 265,
    derivedHeight: 353,
    originalFormat: "jpg",
    derivedFormat: "webp"
  });
  assert.match(comparison.bytes.info, /↓/);
  assert.equal(comparison.bytes.improved, true);
  assert.equal(comparison.format.info, "≠");
  assert.match(formatByteDelta(1000, 250), /↓ 75\.00%/);
});
