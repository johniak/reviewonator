import { describe, expect, it } from "vitest";
import { locateDiffLine, summarizePatch, unquotePatchPaths } from "../../src/domain/patch";

const patch = `diff --git a/old name.ts b/new name.ts
similarity index 90%
rename from old name.ts
rename to new name.ts
index 1111111111111111111111111111111111111111..2222222222222222222222222222222222222222 100644
--- a/old name.ts
+++ b/new name.ts
@@ -10,4 +10,5 @@
 one
-two
+TWO
+two and a half
 three
 four
@@ -40,2 +41,3 @@
 forty
+forty and a half
 forty-one
diff --git a/pure-rename-a.txt b/pure-rename-b.txt
similarity index 100%
rename from pure-rename-a.txt
rename to pure-rename-b.txt
diff --git a/logo.png b/logo.png
index 3333333333333333333333333333333333333333..4444444444444444444444444444444444444444 100644
Binary files a/logo.png and b/logo.png differ
diff --git a/gone.ts b/gone.ts
deleted file mode 100644
index 5555555555555555555555555555555555555555..0000000000000000000000000000000000000000
--- a/gone.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-a
-b
diff --git a/fresh.ts b/fresh.ts
new file mode 100644
index 0000000000000000000000000000000000000000..6666666666666666666666666666666666666666
--- /dev/null
+++ b/fresh.ts
@@ -0,0 +1,2 @@
+a
+b
`;

describe("summarizePatch", () => {
  it("lists every file with its line counts, also a rename, a binary file, a deleted and a new file", () => {
    expect(summarizePatch(patch)).toEqual([
      { path: "new name.ts", previousPath: "old name.ts", additions: 3, deletions: 1 },
      { path: "pure-rename-b.txt", previousPath: "pure-rename-a.txt", additions: 0, deletions: 0 },
      { path: "logo.png", additions: 0, deletions: 0 },
      { path: "gone.ts", additions: 0, deletions: 2 },
      { path: "fresh.ts", additions: 2, deletions: 0 },
    ]);
  });
});

describe("locateDiffLine", () => {
  const renamed = { path: "new name.ts", previousPath: "old name.ts" };

  it("gives an added line only its new number", () => {
    expect(locateDiffLine(patch, { path: "new name.ts", side: "RIGHT", line: 11 })).toEqual({ ...renamed, newLine: 11 });
    expect(locateDiffLine(patch, { path: "new name.ts", side: "RIGHT", line: 12 })).toEqual({ ...renamed, newLine: 12 });
    expect(locateDiffLine(patch, { path: "fresh.ts", side: "RIGHT", line: 2 }))
      .toEqual({ path: "fresh.ts", previousPath: "fresh.ts", newLine: 2 });
  });

  it("gives a removed line only its old number", () => {
    expect(locateDiffLine(patch, { path: "new name.ts", side: "LEFT", line: 11 })).toEqual({ ...renamed, oldLine: 11 });
    expect(locateDiffLine(patch, { path: "gone.ts", side: "LEFT", line: 2 }))
      .toEqual({ path: "gone.ts", previousPath: "gone.ts", oldLine: 2 });
  });

  it("gives an unchanged line both numbers, whichever side it was picked on", () => {
    expect(locateDiffLine(patch, { path: "new name.ts", side: "RIGHT", line: 10 })).toEqual({ ...renamed, oldLine: 10, newLine: 10 });
    expect(locateDiffLine(patch, { path: "new name.ts", side: "RIGHT", line: 13 })).toEqual({ ...renamed, oldLine: 12, newLine: 13 });
    expect(locateDiffLine(patch, { path: "new name.ts", side: "LEFT", line: 13 })).toEqual({ ...renamed, oldLine: 13, newLine: 14 });
    expect(locateDiffLine(patch, { path: "new name.ts", side: "RIGHT", line: 43 })).toEqual({ ...renamed, oldLine: 41, newLine: 43 });
    expect(locateDiffLine(patch, { path: "new name.ts", side: "LEFT", line: 40 })).toEqual({ ...renamed, oldLine: 40, newLine: 41 });
  });

  it("finds nothing outside the hunks or in a file the patch does not have", () => {
    expect(locateDiffLine(patch, { path: "new name.ts", side: "RIGHT", line: 15 })).toBeUndefined();
    expect(locateDiffLine(patch, { path: "new name.ts", side: "RIGHT", line: 9 })).toBeUndefined();
    expect(locateDiffLine(patch, { path: "new name.ts", side: "LEFT", line: 14 })).toBeUndefined();
    expect(locateDiffLine(patch, { path: "logo.png", side: "RIGHT", line: 1 })).toBeUndefined();
    expect(locateDiffLine(patch, { path: "missing.ts", side: "RIGHT", line: 1 })).toBeUndefined();
  });
});

describe("unquotePatchPaths", () => {
  // What `git diff` prints for these files with its default settings, byte for byte.
  const quoted = [
    'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"',
    "index 422c2b7ab3b3c668038da977e4e93a5fc623169c..de980441c3ab03a8c07dda1ad27b8a11f39deb1e 100644",
    '--- "a/caf\\303\\251.txt"',
    '+++ "b/caf\\303\\251.txt"',
    "@@ -1,3 +1,4 @@",
    " a",
    '-- "a/caf\\303\\251.txt"',
    '++ "b/caf\\303\\251.txt"',
    '+rename to "caf\\303\\251.txt"',
    " b",
    'diff --git "a/tab\\tname.txt" "b/za\\305\\274\\303\\263\\305\\202\\304\\207 g\\304\\231\\305\\233l\\304\\205.txt"',
    "similarity index 66%",
    'rename from "tab\\tname.txt"',
    'rename to "za\\305\\274\\303\\263\\305\\202\\304\\207 g\\304\\231\\305\\233l\\304\\205.txt"',
    "index 587be6b4c3f93f93c489c0111bba5596147a26cb..5f2f704f1f0d0c5e4f2dd2f24c0b11f5a0d0e7c5 100644",
    '--- "a/tab\\tname.txt"',
    '+++ "b/za\\305\\274\\303\\263\\305\\202\\304\\207 g\\304\\231\\305\\233l\\304\\205.txt"\t',
    "@@ -1 +1,2 @@",
    " x",
    "+y",
    'diff --git "a/logo\\342\\204\\242.png" "b/logo\\342\\204\\242.png"',
    "index 3333333333333333333333333333333333333333..4444444444444444444444444444444444444444 100644",
    'Binary files "a/logo\\342\\204\\242.png" and "b/logo\\342\\204\\242.png" differ',
    'diff --git "a/latin\\351.txt" "b/latin\\351.txt"',
    "new file mode 100644",
    "index 0000000000000000000000000000000000000000..587be6b4c3f93f93c489c0111bba5596147a26cb",
    "--- /dev/null",
    '+++ "b/latin\\351.txt"',
    "@@ -0,0 +1 @@",
    "+x",
    "",
  ].join("\n");

  it("writes a name with characters outside ASCII the way git does with core.quotePath off", () => {
    const lines = unquotePatchPaths(quoted).split("\n");

    expect(lines[0]).toBe("diff --git a/café.txt b/café.txt");
    expect(lines.slice(2, 4)).toEqual(["--- a/café.txt", "+++ b/café.txt"]);
    expect(lines[13]).toBe("rename to zażółć gęślą.txt");
    expect(lines[16]).toBe("+++ b/zażółć gęślą.txt\t");
    expect(lines[22]).toBe("Binary files a/logo™.png and b/logo™.png differ");
  });

  it("keeps the quotes git needs in every case, and a name that is not UTF-8", () => {
    const lines = unquotePatchPaths(quoted).split("\n");

    expect(lines[10]).toBe('diff --git "a/tab\\tname.txt" b/zażółć gęślą.txt');
    expect(lines[12]).toBe('rename from "tab\\tname.txt"');
    expect(lines[23]).toBe('diff --git "a/latin\\351.txt" "b/latin\\351.txt"');
  });

  it("leaves the changed lines alone, also ones that look like a header", () => {
    const lines = unquotePatchPaths(quoted).split("\n");

    expect(lines.slice(5, 10)).toEqual([
      " a",
      '-- "a/caf\\303\\251.txt"',
      '++ "b/caf\\303\\251.txt"',
      '+rename to "caf\\303\\251.txt"',
      " b",
    ]);
  });

  it("gives every reader of the patch the real names", () => {
    const patch = unquotePatchPaths(quoted);

    expect(summarizePatch(patch).slice(0, 3).map((file) => file.path)).toEqual(["café.txt", "zażółć gęślą.txt", "logo™.png"]);
    expect(locateDiffLine(patch, { path: "zażółć gęślą.txt", side: "RIGHT", line: 2 }))
      .toEqual({ path: "zażółć gęślą.txt", previousPath: '"tab\\tname.txt"', newLine: 2 });
  });

  it("returns a patch without such names as it is", () => {
    expect(unquotePatchPaths(patch)).toBe(patch);
  });
});
