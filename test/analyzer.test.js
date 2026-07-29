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
  buildFetchOptimizedUrl
} from "../lib/recommendations.js";
import {
  extractSrcsetUrls,
  isPrivatePageHostname,
  normalizePageUrl,
  stripMarkdownUrlDelimiter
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

test("recommendations add f_auto/q_auto and fetch URLs", () => {
  const analysis = analyzeCloudinaryAsset(
    "https://res.cloudinary.com/demo/image/upload/w_800/v1/sample.jpg"
  );
  assert.ok(analysis.findings.some((finding) => finding.code === "missing_f_auto"));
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
  assert.equal(
    buildFetchOptimizedUrl("https://images.example.com/photo.jpg"),
    `https://res.cloudinary.com/${DEMO_FETCH_CLOUD}/image/fetch/f_auto,q_auto/${encodeURIComponent("https://images.example.com/photo.jpg")}`
  );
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
