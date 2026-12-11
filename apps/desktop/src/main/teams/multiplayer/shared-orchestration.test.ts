import { describe, expect, it } from "vitest";
import { SharedOrchestration } from "./shared-orchestration";

describe("shared orchestration where the server has none", () => {
  it("does not ask again at every change after a missing-function answer", async () => {
    let t = 1_000;
    const calls: string[] = [];
    const o = new SharedOrchestration({
      link: () => "sp1",
      membership: () => ({ userId: "u1", role: "editor" }) as never,
      rpc: async (fn) => {
        calls.push(fn);
        throw Object.assign(new Error("Could not find the function public.shared_orchestration_view"), { code: "PGRST202" });
      },
      now: () => t,
    });
    await o.refresh("sp1");
    o.invalidate("sp1");
    await o.refresh("sp1");
    expect(calls).toHaveLength(1);
    t += 31 * 60_000;
    await o.refresh("sp1");
    expect(calls).toHaveLength(2);
  });
});
