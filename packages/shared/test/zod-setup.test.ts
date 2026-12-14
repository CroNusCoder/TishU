import { config } from "zod";
import { describe, expect, it } from "vitest";
import "../src";

describe("Zod setup", () => {
  it("loading the package turns off Zod's eval-built parser, which the CSP would refuse", () => {
    expect(config().jitless).toBe(true);
  });
});
