// Which account the window's projects belong to (account sync, main/sync). The projects in PROJECTS_KEY belong to
// one account at a time; another account's projects are kept aside on this computer and come back when it signs
// in again, so one account never sees or syncs another's.
//
//   no owner yet      the projects on this computer become the signing-in account's (they are sent to it)
//   the same account  nothing changes
//   another account   the projects are put aside under the owner, and the signing-in account's come back

import { PROJECTS_KEY } from './storage-keys.mjs';

export const OWNER_KEY = 'orqestra-ui-owner';
export const asideKey = (userId) => `${PROJECTS_KEY}@${userId}`;

const validUser = (userId) => typeof userId === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(userId);

// Returns 'keep', 'adopt' or 'swap' ('swap': the window must load its projects again).
export function bindWorkspace(storage, userId) {
  if (!validUser(userId)) throw new Error('Bad account id.');
  const owner = storage.getItem(OWNER_KEY) || '';
  if (owner === userId) return 'keep';
  const current = storage.getItem(PROJECTS_KEY);
  const mine = storage.getItem(asideKey(userId));
  if (!owner) {
    // Projects put aside at sign-out come back if nothing was made here since.
    if (mine !== null && (current === null || current === '[]')) {
      storage.setItem(PROJECTS_KEY, mine);
      storage.removeItem(asideKey(userId));
      storage.setItem(OWNER_KEY, userId);
      return 'swap';
    }
    storage.setItem(OWNER_KEY, userId);
    return 'adopt';
  }
  if (current !== null) storage.setItem(asideKey(owner), current);
  if (mine !== null) {
    storage.setItem(PROJECTS_KEY, mine);
    storage.removeItem(asideKey(userId));
  } else storage.removeItem(PROJECTS_KEY);
  storage.setItem(OWNER_KEY, userId);
  return 'swap';
}

// Signing out in the browser: the account's projects are put aside, so the next person at this browser starts
// empty. Returns true when the window must load its projects again.
export function setAside(storage) {
  const owner = storage.getItem(OWNER_KEY) || '';
  if (!validUser(owner)) return false;
  const current = storage.getItem(PROJECTS_KEY);
  if (current !== null) storage.setItem(asideKey(owner), current);
  storage.removeItem(PROJECTS_KEY);
  storage.removeItem(OWNER_KEY);
  return true;
}
