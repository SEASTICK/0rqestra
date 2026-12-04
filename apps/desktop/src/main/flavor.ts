import fs from "node:fs";
import path from "node:path";

// Which app this build is (app-flavor.json, next to the app; set by tools/releasing/prepare-release.mjs):
// - "dev": Orqestra Dev, the app Philip and his friends use with their own AI subscriptions. Its app id, data
//   folder and update channel are the ones the app always had, so an installed app keeps everything.
// - "commercial": Orqestra, the customer app. Its own app id, data folder and update channel; a new customer
//   signs up, gets Orqestra's own AI, and sees only the subscription sign-ins a provider has approved.
// A missing or unreadable file means "dev": that is the app as it was before flavors existed.

export type FlavorId = "dev" | "commercial";
export interface Flavor { flavor: FlavorId; name: string; appUserModelId: string }

export const DEV_FLAVOR: Flavor = { flavor: "dev", name: "Orqestra Dev", appUserModelId: "dev.orqestra.desktop" };

export function parseFlavor(raw: unknown): Flavor {
  if (!raw || typeof raw !== "object") return DEV_FLAVOR;
  const v = raw as Record<string, unknown>;
  if (v.flavor !== "commercial") return DEV_FLAVOR;
  const name = typeof v.name === "string" && /^[A-Za-z0-9 ]{1,40}$/.test(v.name) ? v.name : "Orqestra";
  const id = typeof v.appUserModelId === "string" && /^[a-z0-9.-]{3,80}$/.test(v.appUserModelId) ? v.appUserModelId : "app.orqestra.desktop";
  return { flavor: "commercial", name, appUserModelId: id };
}

export function readFlavor(appPath: string): Flavor {
  try {
    return parseFlavor(JSON.parse(fs.readFileSync(path.join(appPath, "app-flavor.json"), "utf8")));
  } catch {
    return DEV_FLAVOR;
  }
}
