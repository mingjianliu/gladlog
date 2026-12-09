import path from "path";

import {
  detectWowDirCandidates,
  flavorProduct,
  type FsProbe,
  resolveLogsDir,
  resolveWowFlavorDir,
  responsiveWindowsDrives,
  WIN_DRIVES,
} from "../src/main/detectWowDir";

/** A fake filesystem: an entry with text is a file, a bare entry a folder;
 * every parent of an entry is a folder. */
const fsOf = (
  entries: Array<string | [string, string]>,
  p: typeof path.posix | typeof path.win32 = path.posix,
): FsProbe => {
  const texts = new Map<string, string>();
  const all = new Set<string>();
  for (const e of entries) {
    const [file, text] = typeof e === "string" ? [e, null] : e;
    if (text !== null) texts.set(file, text);
    for (let d = file; ; d = p.dirname(d)) {
      all.add(d);
      if (p.dirname(d) === d) break;
    }
  }
  return {
    exists: (x) => all.has(x),
    isDir: (x) => all.has(x) && !texts.has(x),
    readText: (x) => texts.get(x) ?? null,
    listDir: (x) =>
      [...all]
        .filter((y) => y !== x && p.dirname(y) === x)
        .map((y) => p.basename(y)),
  };
};
const W = (s: string) => s.replace(/\//g, "\\");
/** `.flavor.info` as the launcher writes it: a header row and a value row. */
const BPSV = (product: string) => `Product Flavor!STRING:0\r\n${product}\r\n`;

describe("detectWowDirCandidates", () => {
  it("win32: an install with Logs is found; one without Logs is not", () => {
    const probe = fsOf(
      [
        W("C:/Program Files (x86)/World of Warcraft/_retail_/Logs"),
        W("C:/Program Files/World of Warcraft/_retail_"), // no Logs
      ],
      path.win32,
    );
    expect(detectWowDirCandidates({ platform: "win32", probe })).toEqual([
      W("C:/Program Files (x86)/World of Warcraft/_retail_"),
    ]);
  });

  it("win32: other drives and custom roots are scanned", () => {
    const probe = fsOf(
      [
        W("E:/Games/World of Warcraft/_retail_/Logs"),
        W("D:/World of Warcraft/_retail_/Logs"),
      ],
      path.win32,
    );
    expect(detectWowDirCandidates({ platform: "win32", probe })).toEqual([
      W("D:/World of Warcraft/_retail_"),
      W("E:/Games/World of Warcraft/_retail_"),
    ]);
  });

  it("win32: a .flavor.info naming retail ranks first; one naming another product is not retail", () => {
    const probe = fsOf(
      [
        W("C:/Program Files (x86)/World of Warcraft/_retail_/Logs"), // no .flavor.info
        [W("D:/World of Warcraft/_retail_/.flavor.info"), BPSV("wow")],
        W("D:/World of Warcraft/_retail_/Logs"),
        // a retail game in an oddly named folder, recognised by its product
        [W("F:/World of Warcraft/_live_/.flavor.info"), "#Flavor\nwow\n"],
        W("F:/World of Warcraft/_live_/Logs"),
        // a `_retail_` folder whose .flavor.info names another product
        [W("G:/World of Warcraft/_retail_/.flavor.info"), "wow_classic_era"],
        W("G:/World of Warcraft/_retail_/Logs"),
      ],
      path.win32,
    );
    expect(detectWowDirCandidates({ platform: "win32", probe })).toEqual([
      W("D:/World of Warcraft/_retail_"),
      W("F:/World of Warcraft/_live_"),
      W("C:/Program Files (x86)/World of Warcraft/_retail_"),
    ]);
  });

  it("win32: a leftover install folder (flavor folders, no .flavor.info / .build.info / Logs) is not an install", () => {
    // as found on a Windows host: addon and loader residue only
    const root = "C:/Program Files (x86)/World of Warcraft";
    const probe = fsOf(
      [
        W(`${root}/_retail_/Interface/AddOns`),
        W(`${root}/_retail_/Screenshots`),
        W(`${root}/_retail_/WTF - Copy`),
        W(`${root}/_classic_/Interface`),
        W(`${root}/_classic_/Fonts`),
      ],
      path.win32,
    );
    expect(detectWowDirCandidates({ platform: "win32", probe })).toEqual([]);
  });

  it("darwin: /Applications; nothing installed → []", () => {
    expect(
      detectWowDirCandidates({ platform: "darwin", probe: fsOf([]) }),
    ).toEqual([]);
    const probe = fsOf(["/Applications/World of Warcraft/_retail_/Logs"]);
    expect(detectWowDirCandidates({ platform: "darwin", probe })).toEqual([
      "/Applications/World of Warcraft/_retail_",
    ]);
  });

  it("linux → []", () => {
    const probe = fsOf(["/Applications/World of Warcraft/_retail_/Logs"]);
    expect(detectWowDirCandidates({ platform: "linux", probe })).toEqual([]);
  });
});

describe("flavorProduct", () => {
  it("reads the first non-comment token; absent file → null", () => {
    const probe = fsOf([
      ["/a/_retail_/.flavor.info", "#Flavor\r\n  wow  \r\n"],
      ["/a/_classic_era_/.flavor.info", "wow_classic_era|x"],
      ["/a/_empty_/.flavor.info", "# nothing\n\n"],
    ]);
    expect(flavorProduct("/a/_retail_", probe)).toBe("wow");
    expect(flavorProduct("/a/_classic_era_", probe)).toBe("wow_classic_era");
    expect(flavorProduct("/a/_empty_", probe)).toBe(""); // present, names none
    expect(flavorProduct("/a/_none_", probe)).toBeNull();
  });
});

describe("resolveWowFlavorDir / resolveLogsDir", () => {
  const root = "/g/World of Warcraft";
  const install = fsOf([
    [`${root}/.build.info`, "x"],
    [`${root}/_retail_/.flavor.info`, "wow"],
    `${root}/_retail_/Logs`,
    `${root}/_retail_/Interface/AddOns/Foo/media`,
    [`${root}/_classic_era_/.flavor.info`, "wow_classic_era"],
    `${root}/_classic_era_/Logs`,
  ]);

  it("the install root → its retail flavor folder", () => {
    expect(resolveWowFlavorDir(root, install)).toBe(`${root}/_retail_`);
    expect(resolveLogsDir(root, install)).toBe(`${root}/_retail_/Logs`);
  });

  it("the flavor folder, its Logs, or a folder deep inside → that flavor folder", () => {
    for (const picked of [
      `${root}/_retail_`,
      `${root}/_retail_/Logs`,
      `${root}/_retail_/Interface/AddOns/Foo/media`,
    ]) {
      expect(resolveWowFlavorDir(picked, install)).toBe(`${root}/_retail_`);
      expect(resolveLogsDir(picked, install)).toBe(`${root}/_retail_/Logs`);
    }
  });

  it("a non-retail flavor the player picked stays theirs", () => {
    expect(resolveLogsDir(`${root}/_classic_era_`, install)).toBe(
      `${root}/_classic_era_/Logs`,
    );
  });

  it("an install root without .build.info / .flavor.info is still found by _retail_", () => {
    const probe = fsOf(["/h/WoW/_retail_/Logs"]);
    expect(resolveLogsDir("/h/WoW", probe)).toBe("/h/WoW/_retail_/Logs");
    expect(resolveLogsDir("/h/WoW/_retail_/Logs", probe)).toBe(
      "/h/WoW/_retail_/Logs",
    );
  });

  it("a folder outside any install is used as is (with its Logs when it has one)", () => {
    expect(resolveLogsDir("/y/mylogs", fsOf([]))).toBe("/y/mylogs");
    expect(resolveLogsDir("/x/mine", fsOf(["/x/mine/Logs"]))).toBe(
      "/x/mine/Logs",
    );
  });

  it("a bare probe (exists only) keeps the old behaviour", () => {
    const probe: FsProbe = { exists: (p) => p === "/x/_retail_/Logs" };
    expect(resolveLogsDir("/x/_retail_", probe)).toBe("/x/_retail_/Logs");
    expect(resolveLogsDir("/y/mylogs", { exists: () => false })).toBe(
      "/y/mylogs",
    );
  });

  it("win32 paths", () => {
    const probe = fsOf(
      [W("D:/WoW/_retail_/Logs"), W("D:/WoW/_retail_/Interface")],
      path.win32,
    );
    expect(
      resolveLogsDir(W("D:/WoW/_retail_/Interface"), probe, path.win32),
    ).toBe(W("D:/WoW/_retail_/Logs"));
    expect(resolveLogsDir(W("D:/WoW"), probe, path.win32)).toBe(
      W("D:/WoW/_retail_/Logs"),
    );
  });
});

describe("review cases (codex 85-tk-L14-T577-1)", () => {
  it("#1 the two-line .flavor.info (header + value) names the product, not the header", () => {
    const probe = fsOf([
      ["/a/_retail_/.flavor.info", BPSV("wow")],
      [
        "/a/_x_/.flavor.info",
        "Product Flavor!STRING:0|Other!DEC:4\nwow_classic_era|3\n",
      ],
      ["/a/_y_/.flavor.info", "Other!DEC:4|Product Flavor!STRING:0\n3|wowt\n"],
      ["/a/_z_/.flavor.info", "Product Flavor!STRING:0\n"],
    ]);
    expect(flavorProduct("/a/_retail_", probe)).toBe("wow");
    expect(flavorProduct("/a/_x_", probe)).toBe("wow_classic_era");
    expect(flavorProduct("/a/_y_", probe)).toBe("wowt");
    expect(flavorProduct("/a/_z_", probe)).toBe(""); // header row only
    const root = W("C:/Program Files (x86)/World of Warcraft");
    const win = fsOf(
      [
        [W(`${root}/_retail_/.flavor.info`), BPSV("wow")],
        W(`${root}/_retail_/Logs`),
      ],
      path.win32,
    );
    expect(detectWowDirCandidates({ platform: "win32", probe: win })).toEqual([
      W(`${root}/_retail_`),
    ]);
    expect(resolveLogsDir(root, win, path.win32)).toBe(
      W(`${root}/_retail_/Logs`),
    );
  });

  it("#2 a picked folder with its own Logs is kept, whatever its siblings are named", () => {
    const probe = fsOf(["/home/u/archives/Logs", "/home/u/_retail_/notes"]);
    expect(resolveLogsDir("/home/u/archives", probe)).toBe(
      "/home/u/archives/Logs",
    );
    // nor does a bare `_retail_` sibling make the parent an install for a pick below it
    expect(
      resolveLogsDir(
        "/home/u/stuff/x",
        fsOf(["/home/u/stuff/x", "/home/u/_retail_/n"]),
      ),
    ).toBe("/home/u/stuff/x");
  });

  it("#2 a log folder the player keeps inside the install stays theirs", () => {
    const probe = fsOf([
      "/g/WoW/_retail_/Logs",
      "/g/WoW/_retail_/MyArchive/Logs",
    ]);
    expect(resolveLogsDir("/g/WoW/_retail_/MyArchive", probe)).toBe(
      "/g/WoW/_retail_/MyArchive/Logs",
    );
    // a folder inside the install without its own Logs still walks up
    expect(
      resolveLogsDir(
        "/g/WoW/_retail_/Screenshots",
        fsOf(["/g/WoW/_retail_/Logs", "/g/WoW/_retail_/Screenshots"]),
      ),
    ).toBe("/g/WoW/_retail_/Logs");
  });

  it("#3 a leftover _retail_ does not hide a confirmed retail folder with Logs", () => {
    const root = "/Applications/World of Warcraft";
    const probe = fsOf([
      `${root}/_retail_/Interface`,
      [`${root}/_live_/.flavor.info`, BPSV("wow")],
      `${root}/_live_/Logs`,
    ]);
    expect(detectWowDirCandidates({ platform: "darwin", probe })).toEqual([
      `${root}/_live_`,
    ]);
    expect(resolveLogsDir(root, probe)).toBe(`${root}/_live_/Logs`);
  });

  it("#5 a confirmed flavor folder named without underscores is found from its root", () => {
    const root = W("D:/World of Warcraft");
    const probe = fsOf(
      [[W(`${root}/Live/.flavor.info`), BPSV("wow")], W(`${root}/Live/Logs`)],
      path.win32,
    );
    expect(detectWowDirCandidates({ platform: "win32", probe })).toEqual([
      W(`${root}/Live`),
    ]);
    expect(resolveLogsDir(root, probe, path.win32)).toBe(
      W(`${root}/Live/Logs`),
    );
  });

  it("#6 a file named Logs is not a log folder", () => {
    const root = "/Applications/World of Warcraft";
    const probe = fsOf([
      [`${root}/_retail_/Logs`, "not a folder"],
      `${root}/_retail_/Interface`,
    ]);
    expect(detectWowDirCandidates({ platform: "darwin", probe })).toEqual([]);
  });

  it("#4 drive roots that do not answer in time are skipped, and none blocks the others", async () => {
    vi.useFakeTimers();
    try {
      const stat = (root: string) =>
        root === "Z:\\"
          ? new Promise(() => {}) // a disconnected mapped drive: never answers
          : root === "C:\\" || root === "D:\\"
            ? Promise.resolve({})
            : Promise.reject(new Error("ENOENT"));
      const pending = responsiveWindowsDrives(stat, 1500);
      await vi.advanceTimersByTimeAsync(1500);
      expect(await pending).toEqual(["C", "D"]);
      expect(WIN_DRIVES).not.toContain("A");
    } finally {
      vi.useRealTimers();
    }
    const probe = fsOf(
      [
        W("E:/World of Warcraft/_retail_/Logs"),
        W("C:/World of Warcraft/_retail_/Logs"),
      ],
      path.win32,
    );
    // only the drives main found responsive are scanned
    expect(
      detectWowDirCandidates({ platform: "win32", probe, drives: ["C"] }),
    ).toEqual([W("C:/World of Warcraft/_retail_")]);
  });

  it("-1b #1 a saved folder inside the install root but outside any flavor folder reads the retail Logs", () => {
    const root = "/g/World of Warcraft";
    const probe = fsOf([
      [`${root}/.build.info`, "x"],
      `${root}/_retail_/Logs`,
      `${root}/Data/data`,
    ]);
    expect(resolveLogsDir(`${root}/Data/data`, probe)).toBe(
      `${root}/_retail_/Logs`,
    );
  });

  it("-1b #4 a .flavor.info naming no product does not let the folder name vouch for retail", () => {
    const root = "/Applications/World of Warcraft";
    const probe = fsOf([
      [`${root}/_retail_/.flavor.info`, "Product Flavor!STRING:0\r\n"],
      `${root}/_retail_/Logs`,
    ]);
    expect(detectWowDirCandidates({ platform: "darwin", probe })).toEqual([]);
  });

  it("-1b #5 a header-less file reads its first token", () => {
    const probe = fsOf([["/a/_retail_/.flavor.info", "wow extra\n"]]);
    expect(flavorProduct("/a/_retail_", probe)).toBe("wow");
  });
});
