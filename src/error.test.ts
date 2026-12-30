import { formatError } from "./error";

describe("formatError", () => {
  it("joins the messages of an array of errors, as rejected by forceFlush", () => {
    expect(formatError([new Error("Unauthorized"), new Error("timeout")])).toBe("Unauthorized; timeout");
  });

  it("unwraps an AggregateError", () => {
    expect(formatError(new AggregateError([new Error("a"), new Error("b")], "export failed"))).toBe("a; b");
  });

  it("keeps strings and serializes other values", () => {
    expect(formatError("boom")).toBe("boom");
    expect(formatError({ code: 14 })).toBe('{"code":14}');
  });
});
