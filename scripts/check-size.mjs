#!/usr/bin/env node
/** Enforce file and function-size limits without executing checked files. */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".sh",
  ".html",
  ".css",
]);
const IGNORED_DIRECTORIES = new Set([
  ".git",
  ".gstack",
  ".mypy_cache",
  ".ruff_cache",
  ".venv",
  "__pycache__",
  "build",
  "coverage",
  "dist",
  "node_modules",
]);
const args = process.argv.slice(2);
const option = (name, fallback) =>
  args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const root = resolve(option("--root", process.cwd()));
const manifestPath = resolve(
  root,
  option("--manifest", "scripts/size-exceptions.json"),
);
const parserPath = fileURLToPath(
  new URL("./check-size-functions.py", import.meta.url),
);

if (args.includes("--help")) {
  console.log(
    "Usage: node scripts/check-size.mjs [--root DIR] [--manifest FILE]",
  );
  process.exit(0);
}

function extension(path) {
  return path.slice(path.lastIndexOf("."));
}

function languageFor(path) {
  if (path.endsWith(".py")) return "python";
  if (path.endsWith(".sh") || path === ".githooks/pre-push") return "bash";
  if (path.endsWith(".html") || path.endsWith(".css")) return "markup";
  return "typescript";
}

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = resolve(directory, entry.name);
    if (entry.isDirectory())
      return IGNORED_DIRECTORIES.has(entry.name) ? [] : sourceFiles(absolute);
    const path = relative(root, absolute).split(sep).join("/");
    return entry.isFile() &&
      (CODE_EXTENSIONS.has(extension(path)) || path === ".githooks/pre-push")
      ? [absolute]
      : [];
  });
}

function isTest(path) {
  return /(^|\/)(__tests__|tests?|specs?)(\/|$)|\.(test|spec)\.[^.]+$|(^|\/)test_[^/]+\.py$/i.test(
    path,
  );
}

function typeScriptFunctions(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const functions = [];
  const nameOf = (node) => {
    if (node.name && ts.isIdentifier(node.name)) return node.name.text;
    if (
      ts.isArrowFunction(node) &&
      ts.isVariableDeclaration(node.parent) &&
      ts.isIdentifier(node.parent.name)
    )
      return node.parent.name.text;
    return "<anonymous>";
  };
  const visit = (node) => {
    if (ts.isFunctionLike(node) && node.body) {
      const start = source.getLineAndCharacterOfPosition(
        node.getStart(source),
      ).line;
      const end = source.getLineAndCharacterOfPosition(node.end).line;
      functions.push({ name: nameOf(node), start, end });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return functions;
}

function parsedFunctions(items) {
  const parserItems = items.filter(
    ({ language }) => language === "python" || language === "bash",
  );
  if (!parserItems.length) return new Map();
  const result = spawnSync("python3", [parserPath], {
    encoding: "utf8",
    input: JSON.stringify(parserItems),
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`Function parser failed: ${result.stderr.trim()}`);
  return new Map(
    JSON.parse(result.stdout).map((item) => [item.path, item.functions]),
  );
}

function readManifest() {
  if (!existsSync(manifestPath))
    throw new Error(`Missing size manifest: ${manifestPath}`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest.version !== 1)
    throw new Error("Unsupported size manifest version");
  for (const kind of ["source", "test", "function"]) {
    if (!Number.isInteger(manifest.limits?.[kind]) || manifest.limits[kind] < 1)
      throw new Error(`Invalid ${kind} limit`);
    if (
      manifest.exceptions?.[kind] !== undefined &&
      (typeof manifest.exceptions[kind] !== "object" ||
        Array.isArray(manifest.exceptions[kind]))
    )
      throw new Error(`Invalid ${kind} exceptions`);
  }
  return manifest;
}

const manifest = readManifest();
const problems = [];
const seen = new Set();
function check(kind, key, measured) {
  const allowed = manifest.exceptions?.[kind]?.[key];
  const limit = manifest.limits[kind];
  if (allowed !== undefined && (!Number.isInteger(allowed) || allowed < 1))
    problems.push(`invalid ${kind} exception: ${key}`);
  else if (measured > limit && allowed === undefined)
    problems.push(`${kind} too large: ${key} is ${measured}, limit ${limit}`);
  else if (allowed !== undefined && measured > allowed)
    problems.push(
      `${kind} exception increased: ${key} is ${measured}, baseline ${allowed}`,
    );
  else if (allowed !== undefined && measured < allowed)
    problems.push(
      `${kind} exception must ratchet down: ${key} is ${measured}, baseline ${allowed}`,
    );
  if (allowed !== undefined) seen.add(`${kind}:${key}`);
}

const manifestRelativePath = relative(root, manifestPath).split(sep).join("/");
const inspections = sourceFiles(root)
  .map((absolute) => {
    const path = relative(root, absolute).split(sep).join("/");
    const text = readFileSync(absolute, "utf8");
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    return { language: languageFor(path), lines, path, text };
  })
  .filter(({ path }) => path !== manifestRelativePath);
const externalFunctions = parsedFunctions(inspections);
for (const inspection of inspections) {
  check(
    isTest(inspection.path) ? "test" : "source",
    inspection.path,
    inspection.lines.length,
  );
  const functions =
    inspection.language === "typescript"
      ? typeScriptFunctions(inspection.path, inspection.text)
      : (externalFunctions.get(inspection.path) ?? []);
  for (const fn of functions)
    check(
      "function",
      `${inspection.path}:${fn.name}@${fn.start + 1}`,
      fn.end - fn.start + 1,
    );
}
for (const [kind, entries] of Object.entries(manifest.exceptions ?? {})) {
  for (const key of Object.keys(entries))
    if (!seen.has(`${kind}:${key}`))
      problems.push(`stale ${kind} exception: ${key}`);
}
if (problems.length) {
  console.error(problems.map((problem) => `SIZE: ${problem}`).join("\n"));
  process.exit(1);
}
console.log("SIZE: PASS");
