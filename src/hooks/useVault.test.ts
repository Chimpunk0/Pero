import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listVault } from "../lib/platform";
import type { Vault } from "../types";
import { useVault } from "./useVault";

vi.mock("../lib/platform", () => ({ listVault: vi.fn() }));

const folder = (root: string): Vault => ({
  root,
  name: root.slice(1),
  files: [],
  truncated: false,
});

describe("useVault", () => {
  beforeEach(() => {
    vi.mocked(listVault).mockImplementation(async (path) => folder(path));
  });

  it("opens another folder even if the old one is refreshed meanwhile", async () => {
    const { result } = renderHook(() => useVault(vi.fn()));
    await act(() => result.current.open("/old"));

    let finish = (_vault: Vault) => {};
    vi.mocked(listVault).mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    await act(async () => {
      const opened = result.current.open("/new");
      // The window gets the focus back when the folder dialog closes.
      window.dispatchEvent(new Event("focus"));
      finish(folder("/new"));
      await opened;
    });
    expect(result.current.vault?.root).toBe("/new");
    expect(result.current.loading).toBe(false);
  });
});
