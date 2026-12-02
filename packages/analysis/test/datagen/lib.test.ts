import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, vi } from "vitest";

import {
  assertBuild,
  assertColumns,
  assertMinRows,
  fetchTable,
  LATEST_LIVE,
  latestLiveBuild,
  parseCsv,
  pinnedBuild,
  pinnedOrManifestBuild,
  resolveBuild,
} from "../../scripts/datagen/lib/wagoCsv";

describe("parseCsv (RFC4180)", () => {
  it("引号内嵌逗号", () => {
    const r = parseCsv('a,b\n1,"x,y"\n');
    expect(r.header).toEqual(["a", "b"]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].a).toBe("1");
    expect(r.rows[0].b).toBe("x,y");
  });

  it("引号内嵌换行与转义引号", () => {
    const r = parseCsv('a,b\n1,"line1\nline2"\n2,"say ""hi"""\n');
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0].b).toBe("line1\nline2");
    expect(r.rows[1].b).toBe('say "hi"');
  });

  it("空文件 → 空 rows", () => {
    expect(parseCsv("").rows).toEqual([]);
    expect(parseCsv("a,b\n").rows).toEqual([]);
  });
});

describe("emit 断言", () => {
  it("assertColumns 缺列 throw,message 含表名与缺列", () => {
    expect(() =>
      assertColumns(["ID", "Name_lang"], ["ID", "SpellID"], "SpellCooldowns"),
    ).toThrow(/SpellCooldowns.*SpellID/);
    expect(() =>
      assertColumns(["ID", "SpellID"], ["ID", "SpellID"], "T"),
    ).not.toThrow();
  });

  it("assertMinRows 不足 throw", () => {
    expect(() => assertMinRows([{}, {}], 5, "SpellName")).toThrow(/SpellName/);
    expect(() => assertMinRows([{}, {}], 2, "T")).not.toThrow();
  });
});

describe("latestLiveBuild (pipeline T250)", () => {
  // The shape wago.tools answers with: one list per product, whatever the
  // query string asks for. 2026-11-22: the test realm was on 12.1.7 while
  // live was 12.1.5.
  const answer = {
    wowt: [
      { product: "wowt", version: "12.1.7.71087" },
      { product: "wowt", version: "12.1.5.70961" },
    ],
    wow: [
      { product: "wow", version: "12.1.5.70783" },
      { product: "wow", version: "12.1.5.70961" },
      { product: "wow", version: "12.1.0.69587" },
    ],
    wowxptr: [{ product: "wowxptr", version: "12.1.5.70340" }],
    wow_classic: [{ product: "wow_classic", version: "5.5.4.71089" }],
  };

  it("reads the live product only, never the highest of every product", () => {
    expect(latestLiveBuild(answer)).toBe("12.1.5.70961");
  });

  it("a flat list counts the entries whose product is live", () => {
    expect(
      latestLiveBuild([
        { product: "wowt", version: "12.1.7.71087" },
        { product: "wow", version: "12.1.5.70961" },
        { product: "wow", version: "12.1.5.70391" },
      ]),
    ).toBe("12.1.5.70961");
  });

  it("compares the parts as numbers", () => {
    expect(
      latestLiveBuild({
        wow: [{ version: "12.1.5.9999" }, { version: "12.1.5.70391" }],
      }),
    ).toBe("12.1.5.70391");
  });

  it("no live entry is an error, not a fallback to another product", () => {
    expect(() => latestLiveBuild({ wowt: answer.wowt })).toThrow(/live/);
    expect(() =>
      latestLiveBuild([{ product: "wowt", version: "12.1.7.71087" }]),
    ).toThrow(/live/);
    expect(() => latestLiveBuild({ wow: [] })).toThrow(/live/);
    expect(() => latestLiveBuild(null)).toThrow(/live/);
  });

  it("an entry filed under the live key but tagged another product does not count", () => {
    expect(
      latestLiveBuild({
        wow: [
          { product: "wowt", version: "12.1.7.71087" },
          { product: "wow", version: "12.1.5.70961" },
        ],
      }),
    ).toBe("12.1.5.70961");
  });

  it("a malformed live version throws", () => {
    expect(() =>
      latestLiveBuild({ wow: [{ version: "12.1.5.70961/../x" }] }),
    ).toThrow(/format/);
    expect(() => latestLiveBuild({ wow: [{}] })).toThrow(/format/);
  });
});

describe("resolveBuild:没钉 build 就失败(pipeline T453)", () => {
  const saved = process.env.DATAGEN_BUILD;
  afterEach(() => {
    if (saved === undefined) delete process.env.DATAGEN_BUILD;
    else process.env.DATAGEN_BUILD = saved;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  /** a fetch that must not be called, or that answers wago's builds list */
  const stubFetch = (answer?: unknown) => {
    const f = vi.fn(async () => {
      if (answer === undefined) throw new Error("fetch must not be called");
      return { ok: true, json: async () => answer } as Response;
    });
    vi.stubGlobal("fetch", f);
    return f;
  };

  it("既没参数也没 DATAGEN_BUILD:抛错并点名 DATAGEN_BUILD,不去问 wago", async () => {
    delete process.env.DATAGEN_BUILD;
    const f = stubFetch();
    await expect(resolveBuild()).rejects.toThrow(/DATAGEN_BUILD/);
    process.env.DATAGEN_BUILD = "";
    await expect(resolveBuild("")).rejects.toThrow(/No build pinned/);
    expect(await pinnedBuild()).toBeUndefined();
    expect(f).not.toHaveBeenCalled();
  });

  it("显式参数 > DATAGEN_BUILD,都不去问 wago", async () => {
    process.env.DATAGEN_BUILD = "12.1.5.70961";
    const f = stubFetch();
    expect(await resolveBuild("12.1.0.69587")).toBe("12.1.0.69587");
    expect(await resolveBuild()).toBe("12.1.5.70961");
    expect(f).not.toHaveBeenCalled();
  });

  it("DATAGEN_BUILD=latest-live:取 wago 最新正式服 build 并打印", async () => {
    process.env.DATAGEN_BUILD = LATEST_LIVE;
    const f = stubFetch({
      wow: [{ version: "12.1.5.70961" }],
      wowt: [{ version: "12.1.7.71087" }],
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await resolveBuild()).toBe("12.1.5.70961");
    expect(f).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalledWith(
      expect.stringContaining("latest live build is 12.1.5.70961"),
    );
    // an explicit argument still wins over the opt-in
    expect(await resolveBuild("12.1.0.69587")).toBe("12.1.0.69587");
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("没有生成器自己找 build:fetchLatestBuild 不导出、datagen 脚本里不出现", () => {
    const dir = join(__dirname, "../../scripts/datagen");
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(40);
    const offenders = files.filter((f) =>
      /\bfetchLatestBuild\b/.test(readFileSync(join(dir, f), "utf8")),
    );
    expect(offenders).toEqual([]);
    expect(readFileSync(join(dir, "lib/wagoCsv.ts"), "utf8")).not.toMatch(
      /export\s+async\s+function\s+fetchLatestBuild/,
    );
  });
});

describe("不是 build 号的 build 永远到不了 wago(T453 第 2 轮)", () => {
  const saved = process.env.DATAGEN_BUILD;
  afterEach(() => {
    if (saved === undefined) delete process.env.DATAGEN_BUILD;
    else process.env.DATAGEN_BUILD = saved;
    vi.unstubAllGlobals();
  });
  const noFetch = () => {
    const f = vi.fn(async () => {
      throw new Error("fetch must not be called");
    });
    vi.stubGlobal("fetch", f);
    return f;
  };

  it("fetchTable:空串 / undefined / latest-live / 旗标都在请求前拒掉", async () => {
    const f = noFetch();
    for (const b of ["", "undefined", LATEST_LIVE, "--help", "12.1.5"])
      await expect(fetchTable("SpellName", b)).rejects.toThrow(
        /Not a build number \(fetchTable SpellName\)/,
      );
    expect(f).not.toHaveBeenCalled();
    expect(assertBuild("12.1.5.70391", "x")).toBe("12.1.5.70391");
    expect(() => assertBuild(undefined, "where")).toThrow(/\(where\)/);
  });

  it("pinnedOrManifestBuild:清单里没有 build 号就拒，不发 ?build= / ?build=undefined", async () => {
    delete process.env.DATAGEN_BUILD;
    const f = noFetch();
    const dir = mkdtempSync(join(tmpdir(), "gl-manifest-build-"));
    const put = (name: string, body: string) => {
      const p = join(dir, name);
      writeFileSync(p, body);
      return p;
    };
    const empty = put("empty.json", '{"build":""}');
    const none = put("none.json", "{}");
    const good = put("good.json", '{"build":"12.1.5.70391"}');
    await expect(pinnedOrManifestBuild(empty)).rejects.toThrow(
      new RegExp(`Not a build number \\(${empty}\\)`),
    );
    await expect(pinnedOrManifestBuild(none)).rejects.toThrow(
      /Not a build number/,
    );
    expect(await pinnedOrManifestBuild(good)).toBe("12.1.5.70391");
    // no pin and no manifest: refused like any unpinned run
    await expect(
      pinnedOrManifestBuild(join(dir, "missing.json")),
    ).rejects.toThrow(/No build pinned/);
    // the pin wins over the manifest, even a broken one
    process.env.DATAGEN_BUILD = "12.1.5.70961";
    expect(await pinnedOrManifestBuild(empty)).toBe("12.1.5.70961");
    expect(f).not.toHaveBeenCalled();
  });

  it("DATAGEN_BUILD 只有 wagoCsv 读:eval / analysis 脚本都走 pinnedBuild,latest-live 不会被当字面 build", () => {
    const root = join(__dirname, "../../..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== "node_modules") walk(p);
        } else if (
          /\.(ts|mts)$/.test(e.name) &&
          !p.endsWith("lib/wagoCsv.ts")
        ) {
          if (
            /env\.DATAGEN_BUILD\b|env\[["']DATAGEN_BUILD["']\]/.test(
              readFileSync(p, "utf8"),
            )
          )
            offenders.push(p.slice(root.length + 1));
        }
      }
    };
    for (const pkg of ["analysis", "eval", "parser"])
      walk(join(root, pkg, "scripts"));
    expect(offenders).toEqual([]);
  });
});
