// CI supplies a base64 Ed25519 seed only to these two short-lived steps.
const { createPrivateKey, createPublicKey } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { getSDK } = require("./sdk.cjs");

// RFC 8410 PKCS#8 prefix for a raw 32-byte Ed25519 private seed.
const ed25519Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
const seed = process.env.GLADLOG_MAC_UPDATE_SEED?.trim();
if (!seed || !/^[A-Za-z0-9+/]{43}=$/.test(seed))
  throw new Error("Set GLADLOG_MAC_UPDATE_SEED to a base64 Ed25519 seed");
if (process.argv[2] === "public-key") {
  const key = createPrivateKey({
    key: Buffer.concat([ed25519Prefix, Buffer.from(seed, "base64")]),
    type: "pkcs8",
    format: "der",
  });
  console.log(
    Buffer.from(
      createPublicKey(key).export({ format: "jwk" }).x,
      "base64url",
    ).toString("base64"),
  );
} else if (process.argv[2] === "appcast") {
  const { version } = require("../../package.json");
  const dir = path.resolve(__dirname, "../../dist-app");
  const arch = process.arch;
  const image = `gladlog-${version}-${arch}.dmg`;
  if (
    process.env.GITHUB_REF_TYPE === "tag" &&
    process.env.GITHUB_REF_NAME !== "v" + version
  )
    throw new Error("Tag and desktop version differ");
  // Generate from exactly one DMG. dist-app may also hold builder's ZIP.
  const work = fs.mkdtempSync(path.join(dir, ".appcast-"));
  try {
    fs.linkSync(path.join(dir, image), path.join(work, image));
    const feed = path.join(work, `appcast-${arch}.xml`);
    execFileSync(
      path.join(getSDK(), "bin/generate_appcast"),
      [
        "--ed-key-file",
        "-",
        "--download-url-prefix",
        `https://github.com/mingjianliu/gladlog/releases/download/v${version}/`,
        work,
      ],
      { input: seed, stdio: ["pipe", "inherit", "inherit"] },
    );
    const attribute = (xpath) =>
      execFileSync(
        "/usr/bin/xmllint",
        [
          "--nonet",
          "--xpath",
          "string(/rss/channel/item/enclosure/@" + xpath + ")",
          feed,
        ],
        { encoding: "utf8" },
      ).trim();
    const expectedURL = `https://github.com/mingjianliu/gladlog/releases/download/v${version}/${image}`;
    if (attribute("url") !== expectedURL)
      throw new Error("Incorrect DMG URL in update feed");
    const signature = attribute("*[local-name()='edSignature']");
    execFileSync(
      path.join(getSDK(), "bin/sign_update"),
      ["--verify", "--ed-key-file", "-", path.join(dir, image), signature],
      { input: seed },
    );
    execFileSync(
      path.join(getSDK(), "bin/sign_update"),
      ["--verify", "--ed-key-file", "-", feed],
      { input: seed },
    );
    fs.renameSync(feed, path.join(dir, `appcast-${arch}.xml`));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
} else throw new Error("Expected public-key or appcast");
