#!/usr/bin/env node
/**
 * The self-hosted refresh, run by cron on the server that serves the API.
 *
 * The Node entry reads `data/current`, a symlink switched only after the whole
 * dataset has been built and validated. An empty discovery stops the run
 * before the previous good files are touched, and an unchanged source skips
 * the rebuild entirely. A dead token does not stop the run: the preflight
 * retries a transient Hub failure, then falls back to an anonymous crawl.
 * A warm refresh needs almost no authenticated requests, and the build's
 * coverage guard still refuses to publish a shrunken index.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { needsBuild, rawSignatureText, sourceSignature } from "./lib/refresh-state.ts";
import { AUTH_CHECK_URL, tokenModeFor } from "./lib/hf-auth.ts";

const root = resolve(process.cwd());
const data = join(root, "data");
const staging = join(data, "staging");
const current = join(data, "current");
const signaturePath = join(data, "last-signature");
const live =
  process.env.HAPI_LIVE_URL ?? `http://127.0.0.1:${process.env.HAPI_PORT ?? "8787"}`;

function fail(message) {
  console.error(`REFRESH FAILED: ${message}`);
  process.exit(1);
}

function run(label, command, args, env = {}) {
  console.log(`--- ${label} ---`);
  const result = spawnSync(command, args, {
    stdio: "inherit",
    cwd: root,
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) fail(`${label} (exit ${result.status ?? 1})`);
}

function readSignature() {
  try {
    return readFileSync(signaturePath, "utf8").trim();
  } catch {
    return null;
  }
}

const sleep = (ms) => new Promise((resolveAfter) => setTimeout(resolveAfter, ms));

/**
 * Decide how the crawl authenticates. Returns "token" or "anonymous".
 *
 * A missing or rejected token warns and continues anonymously instead of
 * aborting: serving a frozen dataset for days because a credential lapsed is
 * worse than a slower, rate-limited crawl whose result still has to pass the
 * coverage guard and every dataset gate before it is published. A network
 * failure is retried, then also falls back, because the crawl's own retries
 * and empty-discovery guard fail loudly if the Hub really is unreachable.
 */
async function preflight() {
  const token = process.env.HF_TOKEN;
  if (!token) {
    console.warn("WARNING: HF_TOKEN is not set. Crawling anonymously; new READMEs may be rate-limited.");
    return "anonymous";
  }
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    let status;
    try {
      const response = await fetch(AUTH_CHECK_URL, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20_000),
      });
      status = response.status;
    } catch (error) {
      console.log(`Hub auth check attempt ${attempt} failed (${error.message}); retrying.`);
      if (attempt < 3) await sleep(attempt * 5_000);
      continue;
    }
    const mode = tokenModeFor(status);
    if (mode === "token") {
      console.log("HF_TOKEN accepted by the Hub.");
      return "token";
    }
    if (mode === "anonymous") {
      console.warn(
        `WARNING: Hugging Face rejected HF_TOKEN (HTTP ${status}). ` +
          "Continuing without a token instead of serving stale data. Rotate the token when you can.",
      );
      return "anonymous";
    }
    console.log(`Hub auth check attempt ${attempt} returned HTTP ${status}; retrying.`);
    if (attempt < 3) await sleep(attempt * 5_000);
  }
  console.warn(
    "WARNING: the Hub auth check was inconclusive after 3 attempts. " +
      "Continuing without a token; the crawl will fail loudly if the Hub is unreachable.",
  );
  return "anonymous";
}

async function verifyLive(version) {
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      const response = await fetch(`${live}/v1/health`, {
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json();
      console.log(`attempt ${attempt}: live ${body.dataset.version}, built ${version}`);
      if (body.dataset.version === version) {
        console.log("REFRESH PASSED: the live API is serving the new dataset.");
        return;
      }
    } catch (error) {
      console.log(`attempt ${attempt}: ${error.message}`);
    }
    if (attempt < 6) await new Promise((resolveAfter) => setTimeout(resolveAfter, 60_000));
  }
  fail("the live API is not serving the published dataset version.");
}

const authMode = await preflight();
run(
  "crawl",
  "npm",
  ["run", "crawl", "--", "--concurrency", "8"],
  authMode === "token" ? {} : { HF_TOKEN: "" },
);

const rawText = readFileSync(join(data, "raw.json"), "utf8");
const signature = sourceSignature(root, rawSignatureText(rawText));
if (!needsBuild(readSignature(), signature) && existsSync(join(current, "meta.json"))) {
  const meta = JSON.parse(readFileSync(join(current, "meta.json"), "utf8"));
  console.log(`Nothing changed. Keeping ${meta.version} and skipping the rebuild.`);
  await verifyLive(meta.version);
  process.exit(0);
}

rmSync(staging, { recursive: true, force: true });
mkdirSync(staging, { recursive: true });
// The coverage guard needs the last published baseline, not an empty stage.
if (existsSync(join(current, "meta.json"))) {
  copyFileSync(join(current, "meta.json"), join(staging, "meta.json"));
}

const buildEnv = { HAPI_DIST_DIR: staging };
run("build", "npm", ["run", "build:dataset"], buildEnv);
run("stats", "npm", ["run", "build:stats"], buildEnv);
run("dataset gate", "node", ["scripts/verify/gate.mjs", "dataset"], {
  HAPI_DATASET_DIR: staging,
});
run("publish", "node", ["scripts/publish-local.mjs", "data/staging"]);

const published = JSON.parse(readFileSync(join(current, "meta.json"), "utf8"));
await verifyLive(published.version);
writeFileSync(signaturePath, `${signature}\n`);
