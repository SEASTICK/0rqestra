// Which app the window belongs to (main/flavor.ts): "dev" is Orqestra Dev, the app used with one's own AI
// subscriptions; "commercial" is Orqestra, the customer app. A browser preview (no app info) counts as Dev.

export function flavorOf(appInfo) {
  const commercial = appInfo?.flavor === 'commercial';
  return { id: commercial ? 'commercial' : 'dev', commercial, dev: !commercial, name: commercial ? 'Orqestra' : 'Orqestra Dev' };
}
