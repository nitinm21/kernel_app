// Browser-side helpers for calling the app's API.

const KEY = "registry-sweep-access";

/**
 * The invite code for the hosted app. It arrives once in the link (/?k=<code>), is kept in this
 * browser, and is removed from the address bar so that a shared screenshot or URL does not leak it.
 */
export function accessCode(): string {
  if (typeof window === "undefined") return "";
  try {
    const url = new URL(window.location.href);
    const k = url.searchParams.get("k");
    if (k) {
      window.localStorage.setItem(KEY, k);
      url.searchParams.delete("k");
      window.history.replaceState(null, "", url.pathname + url.search);
      return k;
    }
    return window.localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

/** fetch, with the invite code attached when this browser has one. */
export function api(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const code = accessCode();
  if (code) headers.set("x-access-code", code);
  return fetch(input, { ...init, headers });
}
