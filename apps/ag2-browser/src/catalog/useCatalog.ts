import { useEffect, useState } from "react";
import { loadCatalog } from "./catalog";
import type { CatalogDocument } from "./types";

export type CatalogState =
  | { status: "loading" }
  | { status: "ready"; document: CatalogDocument }
  | { status: "failed"; error: string };

/**
 * Fetches the catalog once.
 *
 * The catalog is a static artifact built from the bucket, so this is a plain
 * fetch with an abort on unmount rather than anything cleverer. It is the one
 * request the app makes before a track is selected.
 */
export function useCatalog(url: string): CatalogState {
  const [state, setState] = useState<CatalogState>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    loadCatalog(url, controller.signal).then(
      (document) => setState({ status: "ready", document }),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: "failed",
          error: error instanceof Error ? error.message : "The catalog could not be loaded.",
        });
      },
    );
    return () => controller.abort();
  }, [url]);

  return state;
}
