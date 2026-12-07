const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { getSDK } = require("./sdk.cjs");

exports.default = function (context) {
  const publicKey = process.env.GLADLOG_MAC_UPDATE_PUBLIC_KEY;
  if (context.electronPlatformName !== "darwin" || !publicKey) return;
  if (!/^[A-Za-z0-9+/]{43}=$/.test(publicKey))
    throw new Error("Invalid Sparkle public key");
  const contents = path.join(
    context.appOutDir,
    context.packager.appInfo.productFilename + ".app/Contents",
  );
  const sdk = getSDK();
  execFileSync("/usr/bin/ditto", [
    path.join(sdk, "Sparkle.framework"),
    path.join(contents, "Frameworks/Sparkle.framework"),
  ]);
  fs.copyFileSync(
    path.join(sdk, "LICENSE"),
    path.join(contents, "Resources/Sparkle-LICENSE"),
  );
  const arch = require("builder-util").Arch[context.arch];
  const clangArch = { arm64: "arm64", x64: "x86_64" }[arch];
  if (!clangArch) throw new Error("Unsupported Sparkle target: " + arch);
  const include = path.resolve(
    path.dirname(fs.realpathSync(process.execPath)),
    "../include/node",
  );
  execFileSync(
    "/usr/bin/xcrun",
    [
      "clang",
      "-bundle",
      "-fobjc-arc",
      "-arch",
      clangArch,
      "-mmacosx-version-min=12.0",
      "-undefined",
      "dynamic_lookup",
      "-I",
      include,
      "-F",
      sdk,
      "-framework",
      "Sparkle",
      "-framework",
      "Foundation",
      "-Wl,-rpath,@executable_path/../Frameworks",
      path.join(__dirname, "bridge.m"),
      "-o",
      path.join(contents, "Resources/mac-update.node"),
    ],
    { stdio: "inherit" },
  );
  const plist = path.join(contents, "Info.plist");
  const feed = `https://github.com/mingjianliu/gladlog/releases/latest/download/appcast-${arch}.xml`;
  for (const [key, type, value] of [
    ["SUPublicEDKey", "string", publicKey],
    ["SUFeedURL", "string", feed],
    ["SURequireSignedFeed", "bool", "YES"],
    ["SUVerifyUpdateBeforeExtraction", "bool", "YES"],
    ["SUEnableAutomaticChecks", "bool", "NO"],
    ["SUAllowsAutomaticUpdates", "bool", "NO"],
  ])
    execFileSync("/usr/bin/plutil", ["-insert", key, "-" + type, value, plist]);
};
