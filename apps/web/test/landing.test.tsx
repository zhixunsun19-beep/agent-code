import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { CodeErrorView } from "../src/components/CodeErrorView";

afterEach(() => {
  cleanup();
});

describe("扫码落地错误提示", () => {
  it("无效码显示友好提示，不白屏", () => {
    render(<CodeErrorView kind="invalid" />);
    expect(screen.getByText("这个二维码无效，请联系服务员")).toBeTruthy();
  });

  it("停用码显示停用提示", () => {
    render(<CodeErrorView kind="disabled" />);
    expect(screen.getByText("这个二维码已停用，请联系服务员")).toBeTruthy();
  });
});
