/** Let unchanged legacy fixtures exercise the native Request/Response boundary. */
type LegacyEvent = {
  httpMethod: string;
  body?: string | null;
  headers?: Record<string, string>;
  url?: string;
};
type NativeFactory = (options: any) => (request: Request, env: any) => Promise<Response>;
export function legacyFixtureAdapter(factory: NativeFactory) {
  return (options: Record<string, any> = {}) => async (event: LegacyEvent) => {
    const adapted = { ...options };
    for (const name of ["requireUser", "requireIdentity"]) {
      if (options[name]) adapted[name] = (_request: Request, client: unknown) => options[name](event, client);
    }
    const request = new Request(event.url || "https://candidate.example/api/fixture", {
      method: event.httpMethod,
      headers: event.headers,
      ...(!["GET", "HEAD"].includes(event.httpMethod) ? { body: event.body } : {}),
    });
    const response = await factory(adapted)(request, options.env || {});
    return { statusCode: response.status, body: await response.text(), headers: Object.fromEntries(response.headers) };
  };
}
