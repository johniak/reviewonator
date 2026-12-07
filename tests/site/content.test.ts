// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readPatch, rowsEndingAt } from "../../site/content";

describe("the patch the page draws", () => {
  const [file] = readPatch([
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1111111..2222222 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -4,3 +4,4 @@ function a() {",
    "   keep();",
    "-  old();",
    "+  fresh();",
    "+  more();",
    "   end();",
    "",
  ].join("\n"));

  it("finds the rows that end at a line of the new file", () => {
    expect(file.rows.slice(...rowsEndingAt(file, 6, 3)).map((row) => row.code)).toEqual(["  old();", "  fresh();", "  more();"]);
    expect(rowsEndingAt(file, 4, 3)).toEqual([0, 1]);
  });

  it("numbers each row on the side it belongs to", () => {
    expect(file.path).toBe("src/a.ts");
    expect(file.rows).toEqual([
      { kind: "context", oldLine: 4, newLine: 4, code: "  keep();" },
      { kind: "del", oldLine: 5, code: "  old();" },
      { kind: "add", newLine: 5, code: "  fresh();" },
      { kind: "add", newLine: 6, code: "  more();" },
      { kind: "context", oldLine: 6, newLine: 7, code: "  end();" },
    ]);
  });
});
