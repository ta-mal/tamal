/** What `page.request` and `APIRequestContext` both offer: a GET that answers with JSON. */
export interface OrderReader {
  get(
    url: string,
    options: { headers: Record<string, string> },
  ): Promise<{ json(): Promise<unknown> }>;
}

/**
 * The ids of every order the server lists for `query` (e.g. `status=open`), oldest first,
 * read page by page (#787). The mock is long-lived and never resets and its orders stay open, so
 * one `limit=200` read stops seeing a test's new order after about 25 runs.
 */
export async function listOrderIds(
  request: OrderReader,
  headers: Record<string, string>,
  query: string,
): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const next: string = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
    const answer = await request.get(`/v1/orders?${query}&limit=200${next}`, { headers });
    const body = (await answer.json()) as {
      items: { id: string }[];
      next_cursor?: string | null;
    };
    for (const { id } of body.items) ids.push(id);
    cursor = body.next_cursor ?? null;
  } while (cursor !== null);
  return ids;
}
