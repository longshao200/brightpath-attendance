"use client";
import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/** Renders "no" on the server and "yes" once client hydration has run. */
export function HydrationMarker() {
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  return <p data-hydrated={hydrated ? "yes" : "no"}>{hydrated ? "Client hydrated" : "Server rendered"}</p>;
}
