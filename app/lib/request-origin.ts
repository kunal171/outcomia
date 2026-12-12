/** Use the browser-facing authority when TLS terminates upstream of Next.
 * Same-origin reads may omit Origin, so derive it from routing headers. */
export function publicRequestOrigin(request: Request): string | null {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  const protocol = request.headers.get("x-forwarded-proto") === "https"
    ? "https:"
    : url.protocol;
  try {
    const source = new URL(`${protocol}//${host}`);
    return source.username || source.password || source.pathname !== "/" || source.search || source.hash
      ? null
      : source.origin;
  } catch {
    return null;
  }
}
