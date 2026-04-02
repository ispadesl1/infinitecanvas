/**
 * Prepare script: builds Next.js and copies the standalone output
 * into the electron directory for packaging.
 */
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const WEB = path.join(ROOT, "web");
const ELECTRON = path.join(ROOT, "electron");
// outputFileTracingRoot is set to repo root, so standalone output is at .next/standalone/web/
const STANDALONE_SRC = path.join(WEB, ".next", "standalone", "web");
const STANDALONE_DST = path.join(ELECTRON, "next-standalone");
const STATIC_SRC = path.join(WEB, ".next", "static");
const STATIC_DST = path.join(STANDALONE_DST, ".next", "static");
const PUBLIC_SRC = path.join(WEB, "public");
const PUBLIC_DST = path.join(STANDALONE_DST, "public");

function run(cmd, cwd) {
  console.log(`[prepare] ${cmd}`);
  execSync(cmd, { cwd, stdio: "inherit" });
}

function copyDirSync(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirSync(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

console.log("[prepare] Building Next.js...");
run("npm run build", WEB);

console.log("[prepare] Copying standalone output...");
if (fs.existsSync(STANDALONE_DST)) {
  fs.rmSync(STANDALONE_DST, { recursive: true, force: true });
}
copyDirSync(STANDALONE_SRC, STANDALONE_DST);

// Next.js standalone needs .next/static served
console.log("[prepare] Copying static assets...");
copyDirSync(STATIC_SRC, STATIC_DST);

// Copy public folder if it exists
if (fs.existsSync(PUBLIC_SRC)) {
  console.log("[prepare] Copying public folder...");
  copyDirSync(PUBLIC_SRC, PUBLIC_DST);
}

console.log("[prepare] Done! Ready to build installer.");
