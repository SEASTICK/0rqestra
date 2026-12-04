import { denyAll, type Approver } from "./permissions";

// Who answers the Tool Engine's questions (install this, push that): the app's window, set by the main process
// (main.ts asks the person in a dialog). Until it is set, and in tests, every answer is no.

let current: Approver = denyAll;

export function setApprover(approver: Approver): void {
  current = approver;
}

export const approve: Approver = (request) => current(request);
