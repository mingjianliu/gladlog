// @vitest-environment jsdom
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { GladlogApi } from "../src/preload/api";
import { CharacterDetail } from "../src/renderer/src/components/CharacterStats";
import { useIconDataUrl } from "../src/renderer/src/report/components/useIconDataUrl";

afterEach(() => {
  delete (window as { __gladlogFixture?: GladlogApi }).__gladlogFixture;
});

describe("角色页切换下拉跟着周期收窄(GH #255 M8)", () => {
  it("当前角色在本周期没打过：下拉仍列出它并选中，选别的角色能触发切换", () => {
    const onPick = vi.fn();
    render(
      <CharacterDetail
        metas={[]}
        period="today"
        character="Alpha-Realm-US"
        characters={["Beta-Realm-US"]}
        bracket={undefined}
        onBracket={() => {}}
        onBack={() => {}}
        onPick={onPick}
      />,
    );
    const select = screen.getByTestId("cs-switch") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual([
      "Alpha-Realm-US",
      "Beta-Realm-US",
    ]);
    expect(select.value).toBe("Alpha-Realm-US");
    fireEvent.change(select, { target: { value: "Beta-Realm-US" } });
    expect(onPick).toHaveBeenCalledWith("Beta-Realm-US");
  });

  it("当前角色在列表里：不重复加", () => {
    render(
      <CharacterDetail
        metas={[]}
        period="all"
        character="Beta-Realm-US"
        characters={["Alpha-Realm-US", "Beta-Realm-US"]}
        bracket={undefined}
        onBracket={() => {}}
        onBack={() => {}}
        onPick={() => {}}
      />,
    );
    const select = screen.getByTestId("cs-switch") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual([
      "Alpha-Realm-US",
      "Beta-Realm-US",
    ]);
  });
});

describe("图标换名加载中不返回上一个名字的图标(GH #255 M9)", () => {
  it("A 已加载、换成 B 还在取：返回 null + loading,B 到了才返回 B", async () => {
    const pending = new Map<string, (url: string) => void>();
    (window as { __gladlogFixture?: unknown }).__gladlogFixture = {
      icon: {
        get: (name: string) =>
          name === "m9-icon-a"
            ? Promise.resolve("data:a")
            : new Promise<string>((res) => pending.set(name, res)),
      },
    };
    const { result, rerender } = renderHook(
      ({ icon }: { icon: string | null }) => useIconDataUrl(icon),
      { initialProps: { icon: "m9-icon-a" as string | null } },
    );
    await act(async () => {});
    expect(result.current).toEqual({ dataUrl: "data:a", loading: false });

    rerender({ icon: "m9-icon-b" });
    expect(result.current).toEqual({ dataUrl: null, loading: true });

    await act(async () => pending.get("m9-icon-b")!("data:b"));
    expect(result.current).toEqual({ dataUrl: "data:b", loading: false });

    rerender({ icon: null });
    expect(result.current).toEqual({ dataUrl: null, loading: false });
  });
});
