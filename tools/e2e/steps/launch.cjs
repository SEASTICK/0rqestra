// Launch check without accounts: the app's window opens for this instance's user and Electron's safeStorage can use
// the system keyring (needed to store a session). Used by the script check on pull requests; needs no secrets.
module.exports = async ({ inst, app, win, check }) => {
  await win.waitForTimeout(5000);
  const title = await win.title();
  const body = (await win.innerText("body")).trim();
  check(`${inst}: the window opens`, body.length > 0, { title, chars: body.length });
  const keyring = await app.evaluate(({ safeStorage }) => ({ available: safeStorage.isEncryptionAvailable(), backend: safeStorage.getSelectedStorageBackend?.() ?? null }));
  check(`${inst}: the system keyring is available`, keyring.available === true, keyring);
};
