import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BLOCKS, block } from "./build.mjs";

describe("SQL blocks for the Supabase SQL editor", () => {
  for (const b of BLOCKS) {
    it(`${b.out} matches its migration`, () => {
      const text = fs.readFileSync(path.resolve("supabase/deploy", b.out), "utf8").replace(/\r\n/g, "\n");
      expect(text).toBe(block(b));
      expect(text.match(/^begin;$/gm)).toHaveLength(1);
      expect(text.trimEnd().endsWith("commit;")).toBe(true);
      expect(text).toContain("insert into supabase_migrations.schema_migrations");
    });
    it(`${b.out} is for a project the migration is approved for`, () => {
      const manifest = JSON.parse(fs.readFileSync(path.resolve("supabase/migration-environments.json"), "utf8"));
      expect(manifest.migrations[b.migration].environments).toEqual([b.project.toLowerCase()]);
    });
  }
});
