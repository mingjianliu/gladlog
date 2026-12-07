// Download the official binary distribution and verify it before extraction.
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const version = "2.10.1";
const digest =
  "1a856d2a9edb8e628de88121d7be04cf0e2167f8641650b78fca00b14244cf27";
exports.getSDK = function () {
  const cache = path.join(os.homedir(), "Library/Caches/gladlog-build");
  const sdk = path.join(cache, "Sparkle-" + digest);
  if (fs.existsSync(sdk)) return sdk;
  fs.mkdirSync(cache, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(cache, "download-"));
  try {
    const archive = path.join(tmp, "Sparkle.tar.xz");
    execFileSync("/usr/bin/curl", [
      "-fsSL",
      "--retry",
      "3",
      "-o",
      archive,
      `https://github.com/sparkle-project/Sparkle/releases/download/${version}/Sparkle-${version}.tar.xz`,
    ]);
    if (
      createHash("sha256").update(fs.readFileSync(archive)).digest("hex") !==
      digest
    ) {
      throw new Error("Sparkle SDK checksum mismatch");
    }
    execFileSync("/usr/bin/tar", ["-xf", archive, "-C", tmp]);
    fs.rmSync(archive);
    try {
      fs.renameSync(tmp, sdk);
    } catch (error) {
      if (!fs.existsSync(sdk)) throw error;
    }
    return sdk;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
};
