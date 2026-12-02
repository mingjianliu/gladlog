import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, vi } from "vitest";

import {
  assertColumns,
  assertMinRows,
  LATEST_LIVE,
  latestLiveBuild,
  parseCsv,
  pinnedBuild,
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
