#!/usr/bin/env node
import { npmPackageDirs } from "./npm-package-dirs.mjs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const root = process.cwd();
const expectedLicense = "Elastic-2.0";
const expectedRepositoryUrl = "https://github.com/kitsra/kavio.git";
const failures = [];

const packagePaths = ["package.json", ...(await npmPackageDirs(root)).map(dir => join(dir, "package.json"))];

for (const packagePath of packagePaths.sort()) {
  const manifest = JSON.parse(await readFile(join(root, packagePath), "utf8"));
  if (manifest.license !== expectedLicense) {
    failures.push(`${packagePath} must declare "license": "${expectedLicense}".`);
  }
  if (packagePath !== "package.json") {
    if (manifest.repository?.url !== expectedRepositoryUrl) {
      failures.push(`${packagePath} must declare repository.url as "${expectedRepositoryUrl}".`);
    }
    const readmePath = packagePath.replace(/package\.json$/, "README.md");
    const readme = await readFile(join(root, readmePath), "utf8").catch(() => "");
    if (readme.trim().length === 0) {
      failures.push(`${readmePath} must exist and be non-empty for npm package pages.`);
    }
  }
}

const rootManifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
if (!String(rootManifest.packageManager ?? "").startsWith("pnpm@")) {
  failures.push('package.json must declare a pnpm packageManager.');
}

const workspace = await readFile(join(root, "pnpm-workspace.yaml"), "utf8");
if (!workspace.includes("minimumReleaseAge: 4320")) {
  failures.push("pnpm-workspace.yaml must keep the package-age gate configured.");
}

const licenseText = await readFile(join(root, "LICENSE"), "utf8");
if (!licenseText.includes("Elastic License") || !licenseText.includes("2.0")) {
  failures.push("LICENSE must contain Elastic License 2.0 text.");
}

const readme = await readFile(join(root, "README.md"), "utf8");
if (!readme.includes("source-available") || !readme.includes("Elastic License 2.0")) {
  failures.push("README.md must describe Kavio as source-available under Elastic License 2.0.");
}

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(failure);
  }
  process.exit(1);
}

console.log(`Package metadata verified for ${packagePaths.length} manifests.`);
