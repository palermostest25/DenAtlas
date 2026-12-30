/** A change DenAtlas turned down, and why. */
export class AtlasRequestError extends Error {
  constructor(readonly status: number) {
    super(`Request failed (${status})`);
  }
}

/** Reads from, or with a body writes to, the owner's atlas. */
export async function atlasRequest<T>(
  query: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`/api/atlas?${query}`, {
    signal,
    cache: "no-store",
    ...(body !== undefined && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok) throw new AtlasRequestError(response.status);
  return response.json();
}

export const webLink = (url: string | null | undefined) =>
  url && /^https?:\/\//i.test(url) ? url : null;
