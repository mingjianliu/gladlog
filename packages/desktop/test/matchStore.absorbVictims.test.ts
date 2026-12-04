import {
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readFileSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { vi } from "vitest";

import { MatchStore } from "../src/main/matchStore";

// GH #256 Pa5: a doc's absorb rows are marked as naming their victims from
// the bytes the open already read (no parse); a doc without any victimId is
// left to the self-heal worker.
describe("打开对局时标记吸收行已带受害者(GH #256 Pa5)", () => {
  const setup = (withVictim: boolean) => {
    const dir = mkdtempSync(join(tmpdir(), "gl-absv-"));
    const id = "m1";
    mkdirSync(join(dir, id));
    const row = {
      lineIndex: 3,
      attackerId: "Player-1-0000AAAA",
      ...(withVictim ? { victimId: "Player-1-0000BBBB" } : {}),
    };
    writeFileSync(
      join(dir, id, "match.json"),
      JSON.stringify({
        schemaVersion: 1,
        kind: "match",
        data: { units: { a: { absorbsIn: [row] } } },
      }),
    );
    const meta = { id, kind: "match", slimmed: true, statedInstant: true };
    writeFileSync(join(dir, id, "meta.json"), JSON.stringify(meta));
    const s = new MatchStore(dir);
    (s as unknown as { index: Map<string, unknown> }).index.set(id, meta);
    const healed: string[] = [];
    (s as unknown as { queueSlimHeal: (x: string) => void }).queueSlimHeal = (
      x,
    ) => healed.push(x);
    return { s, dir, id, healed };
  };

  it("字节里有 victimId:当场标记、写进 meta.json,不排自愈", async () => {
    const { s, dir, id, healed } = setup(true);
    await s.get(id);
    const meta = JSON.parse(readFileSync(join(dir, id, "meta.json"), "utf8"));
    expect(meta.absorbVictims).toBe(true);
    expect(healed).toEqual([]);
  });

  it("一个 victimId 都没有：不标记，交给自愈", async () => {
    const { s, dir, id, healed } = setup(false);
    await s.get(id);
    const meta = JSON.parse(readFileSync(join(dir, id, "meta.json"), "utf8"));
    expect(meta.absorbVictims).toBeUndefined();
    expect(healed).toEqual([id]);
  });

  it("悬停预取已在补(本会话已试过):点击照样等它，拿到补好的字节(codex T469-1c)", async () => {
    const { s, dir, id } = setup(false);
    writeFileSync(join(dir, id, "raw.txt"), "x\n");
    const file = join(dir, id, "match.json");
    const inner = s as unknown as {
      queueSlimHeal: (x: string) => Promise<void> | undefined;
      index: Map<string, Record<string, unknown>>;
      statedTried: Set<string>;
      rawHealing: Set<string>;
    };
    // the prefetch's pass is running: attempt recorded, raw-backed, in flight
    inner.statedTried.add(id);
    inner.rawHealing.add(id);
    const running = new Promise<void>((resolve) =>
      setTimeout(() => {
        writeFileSync(
          file,
          readFileSync(file, "utf8").replace(
            '"lineIndex":3,',
            '"lineIndex":3,"victimId":"Player-1-0000BBBB",',
          ),
        );
        inner.index.set(id, { ...inner.index.get(id)!, absorbVictims: true });
        inner.rawHealing.delete(id);
        resolve();
      }, 30),
    );
    inner.queueSlimHeal = () => running;
    const bytes = await s.get(id);
    expect(bytes!.toString()).toContain('"victimId":"Player-1-0000BBBB"');
  });

  it("自愈恰在这次读文件期间做完：照样等它、重读，拿到补好的字节(codex T469-1d)", async () => {
    const { s, dir, id } = setup(false);
    writeFileSync(join(dir, id, "raw.txt"), "x\n");
    const file = join(dir, id, "match.json");
    const inner = s as unknown as {
      index: Map<string, Record<string, unknown>>;
      statedTried: Set<string>;
      rawHealing: Set<string>;
      healing: Map<string, Promise<void>>;
    };
    // a prefetch's pass is running
    let finish!: () => void;
    const running = new Promise<void>((r) => (finish = r));
    inner.statedTried.add(id);
    inner.rawHealing.add(id);
    inner.healing.set(id, running);
    const oldBytes = readFileSync(file);
    const real = fsp.readFile.bind(fsp);
    let first = true;
    const fake = async (...args: unknown[]): Promise<Buffer> => {
        if (first) {
          first = false;
          // the pass completes while this open reads the old file
          writeFileSync(
            file,
            oldBytes
              .toString()
              .replace(
                '"lineIndex":3,',
                '"lineIndex":3,"victimId":"Player-1-0000BBBB",',
              ),
          );
          inner.index.set(id, { ...inner.index.get(id)!, absorbVictims: true });
          inner.rawHealing.delete(id);
          inner.healing.delete(id);
          finish();
          return oldBytes;
        }
        return (real as (...a: unknown[]) => Promise<Buffer>)(...args);
    };
    const spy = vi
      .spyOn(fsp, "readFile")
      .mockImplementation(fake as unknown as typeof fsp.readFile);
    try {
      const bytes = await s.get(id);
      expect(bytes!.toString()).toContain('"victimId":"Player-1-0000BBBB"');
    } finally {
      spy.mockRestore();
    }
  });

  it("没有 raw.txt(补不了):不等自愈，直接返回(codex T469-1b #2/#3)", async () => {
    const { s, id } = setup(false);
    let waited = false;
    (s as unknown as { queueSlimHeal: () => Promise<void> }).queueSlimHeal =
      () =>
        new Promise<void>((r) =>
          setTimeout(() => {
            waited = true;
            r();
          }, 50),
        );
    await s.get(id);
    expect(waited).toBe(false);
  });

  it("没有 victimId 且自愈在跑：这次打开等它，返回补好的字节(codex T469-1 #1)", async () => {
    const { s, dir, id } = setup(false);
    writeFileSync(join(dir, id, "raw.txt"), "x\n");
    const file = join(dir, id, "match.json");
    const inner = s as unknown as {
      queueSlimHeal: (x: string) => Promise<void> | undefined;
      index: Map<string, Record<string, unknown>>;
    };
    inner.queueSlimHeal = async (x) => {
      // the worker's effect: the doc rewritten with victims, the meta marked
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace(
          '"lineIndex":3,',
          '"lineIndex":3,"victimId":"Player-1-0000BBBB",',
        ),
      );
      inner.index.set(x, { ...inner.index.get(x)!, absorbVictims: true });
    };
    const bytes = await s.get(id);
    expect(bytes!.toString()).toContain('"victimId":"Player-1-0000BBBB"');
  });
});
