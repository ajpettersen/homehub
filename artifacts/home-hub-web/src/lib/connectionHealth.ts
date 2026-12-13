import type { QueryClient } from "@tanstack/react-query";

// The reconnect banner's data (components/connections/ConnectionsBanner.tsx)
// is cached for a minute and re-checked every five, so after a parent
// connects, reconnects or disconnects something it has to be told, or "Ring
// needs you to sign in again" stays on every page. Every Settings flow that
// changes a connection calls connectionsChanged() once it succeeds. (OAuth
// flows come back through a full page load, which asks afresh anyway.)

export const CONNECTIONS_QUERY_KEY = ["connections-health"] as const;

let client: QueryClient | null = null;

/** App.tsx hands over its query client once. */
export function setConnectionsClient(queryClient: QueryClient): void {
  client = queryClient;
}

/** A connection changed: ask the server again now. */
export function connectionsChanged(): void {
  void client?.invalidateQueries({ queryKey: CONNECTIONS_QUERY_KEY });
}
