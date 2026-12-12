import type { ApprovalRequest, Approver } from "../../desktop/src/main/tool-engine/permissions";
import type { CloudQueue } from "./queue";

// The permission system of the desktop app (permissions.ts), for a run nobody is watching: what the person allowed
// when they started the run is yes at once; anything else is asked through the queue (the app shows the question,
// in the web app or on the phone), and the agent waits for the answer. No answer in time is no. Pushing and GitHub
// writes are never done by agents in the cloud: Orqestra's GitHub step does them after the run.

export interface CloudApproverOptions {
  queue: CloudQueue;
  runId: string;
  worker: string;
  preapproved: string[];
  // How long a question waits for the person, and how often the answer is looked for.
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  signal?: AbortSignal;
}

const NEVER = new Set(["push", "github"]);

export function cloudApprover(o: CloudApproverOptions): Approver {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  return async (request: ApprovalRequest) => {
    if (NEVER.has(request.kind)) return false;
    if (o.preapproved.includes(request.kind)) return true;
    const id = await o.queue.ask(o.runId, o.worker, request);
    const until = now() + (o.waitMs ?? 15 * 60_000);
    while (now() < until && !o.signal?.aborted) {
      const answer = await o.queue.answer(o.runId, o.worker, id);
      if (answer !== null) return answer;
      await sleep(o.pollMs ?? 3000);
    }
    return (await o.queue.answer(o.runId, o.worker, id, true)) === true;
  };
}
