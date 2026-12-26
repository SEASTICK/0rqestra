import { findProducts, type Product } from "../preview/products";
import type { SharedArtifacts } from "./artifacts";

// Apps are looked for in the app's own folder, because that is where they can run. A cloud project's files are in its
// cloud workspace, so a server app there is added from this computer's copy. The copy is only read, never run.
function withCloudApps(local: Product[], folder: string | null): Product[] {
  if (!folder) return local;
  let cloud: Product[];
  try {
    cloud = findProducts(folder);
  } catch {
    return local;
  }
  const runsHere = new Set(local.filter((p) => p.kind === "app").map((p) => p.id));
  const added = cloud.filter((p) => p.kind === "app" && !runsHere.has(p.id)).map((p) => ({ ...p, cloudOnly: true }));
  const ids = new Set(added.map((p) => p.id));
  return [...local.filter((p) => !ids.has(p.id)), ...added];
}

// The tree's nodes for one of this computer's projects. A project that is not shared with anyone keeps exactly the products found in its
// folder; a shared one gets the project's shared list merged in, so every member sees the same nodes.
export function sharedProductsFor(
  artifacts: Pick<SharedArtifacts, "products">,
  linkFor: (localProjectId: string) => { sharedProjectId: string } | null,
  cloudCopy: (localProjectId: string) => { kind: "managed" | "remote"; path: string } | null = () => null,
): (localProjectId: string, local: Product[]) => Promise<Product[]> {
  return async (localProjectId, local) => {
    const link = linkFor(localProjectId);
    if (!link) return local;
    // Orqestra Cloud only: that is where the servers that run hosted apps take the files from.
    const copy = cloudCopy(localProjectId);
    return artifacts.products(link.sharedProjectId, withCloudApps(local, copy?.kind === "managed" ? copy.path : null));
  };
}
