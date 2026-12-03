import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createTestDir, REPO_ROOT, runPython } from "../support/index.js";

const SCRIPT = path.join(
  REPO_ROOT,
  "skills/pc-method-trial/scripts/activate_release.py",
);

function makeRelease(root: string, name: string): string {
  const release = path.join(root, name);
  fs.mkdirSync(release);
  fs.writeFileSync(path.join(release, "result.txt"), name);
  return release;
}

function switchRelease(pointer: string, ...args: string[]) {
  return runPython(SCRIPT, ["--pointer", pointer, ...args], { timeout: 5_000 });
}

describe("local method release activation", () => {
  it("refuses a stale attempt after publication and allows a guarded rollback", () => {
    const { dir, cleanup } = createTestDir();
    try {
      const publication = path.join(dir, "publication");
      fs.mkdirSync(publication);
      const current = path.join(publication, "current");
      const previous = makeRelease(dir, "previous");
      const candidate = makeRelease(dir, "candidate");
      const stale = makeRelease(dir, "stale");
      fs.symlinkSync(previous, current);

      expect(
        switchRelease(current, "--expect", previous, "--activate", candidate)
          .status,
      ).toBe(0);
      const rejected = switchRelease(
        current,
        "--expect",
        previous,
        "--activate",
        stale,
      );
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain("Release drift");
      expect(
        switchRelease(current, "--expect", current, "--activate", stale).status,
      ).toBe(1);
      expect(fs.readFileSync(path.join(current, "result.txt"), "utf8")).toBe(
        "candidate",
      );
      expect(fs.readFileSync(path.join(previous, "result.txt"), "utf8")).toBe(
        "previous",
      );

      expect(
        switchRelease(current, "--expect", candidate, "--activate", previous)
          .status,
      ).toBe(0);
      expect(fs.readFileSync(path.join(current, "result.txt"), "utf8")).toBe(
        "previous",
      );
    } finally {
      cleanup();
    }
  });

  it("publishes and restores an initially unpublished state without deleting release files", () => {
    const { dir, cleanup } = createTestDir();
    try {
      const publication = path.join(dir, "publication");
      const alias = path.join(dir, "alias");
      fs.mkdirSync(publication);
      fs.symlinkSync(publication, alias);
      const current = path.join(alias, "current");
      const first = makeRelease(publication, "first");

      const activated = switchRelease(
        current,
        "--expect-unpublished",
        "--activate",
        path.join(alias, "first"),
      );
      expect(activated.status).toBe(0);
      expect(fs.readFileSync(path.join(current, "result.txt"), "utf8")).toBe(
        "first",
      );
      expect(
        switchRelease(current, "--expect", first, "--unpublish").status,
      ).toBe(0);
      expect(() => fs.lstatSync(current)).toThrow(
        expect.objectContaining({ code: "ENOENT" }),
      );
      expect(fs.readFileSync(path.join(first, "result.txt"), "utf8")).toBe(
        "first",
      );
    } finally {
      cleanup();
    }
  });
});
