import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommitsSection } from "./commits-section";
import { CommitRow } from "./commit-row";

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 34, left: 0 }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/git/use-commits-query", () => ({
  useCheckoutCommitsQuery: () => ({ status: "idle" }),
}));

vi.mock("@/git/themed-chevron", () => ({
  ThemedChevron: () => null,
  chevronColorMapping: () => ({}),
}));

const SAMPLE_COMMIT = {
  sha: "rev",
  shortSha: "r",
  subject: "Workspace revision",
  authorDate: "2026-01-08",
  authorName: "Tester",
  isOnBase: false,
  isOnRemote: false,
  files: [],
};

let root: Root | null = null;

beforeEach(() => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("HTMLElement", dom.window.HTMLElement);
  vi.stubGlobal("Node", dom.window.Node);
  vi.stubGlobal("navigator", dom.window.navigator);

  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.unstubAllGlobals();
});

describe("CommitsSection", () => {
  it("shows a revision as text when the provider cannot open its patch", () => {
    act(() => root?.render(<CommitRow commit={SAMPLE_COMMIT} isFirst isLast />));
    const row = document.querySelector('[data-testid="commit-row-r"]');
    expect(row?.textContent).toContain("Workspace revision");
    expect(row?.getAttribute("role")).not.toBe("button");
  });
  it.each([true, false])(
    "keeps its bottom edge above the device safe area (collapsed: %s)",
    (collapsed) => {
      act(() => {
        root?.render(
          <CommitsSection
            serverId="server"
            cwd="/repo"
            onCommitPress={vi.fn()}
            collapsed={collapsed}
          />,
        );
      });

      const header = document.querySelector('[data-testid="commits-section-header"]');
      expect(header?.parentElement?.getAttribute("style")).toContain("padding-bottom: 34px");
    },
  );
});
