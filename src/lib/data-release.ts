// The public release exposes neither the operator desk nor signed report restoration,
// including when it is run locally or inherits private deployment settings.
export function privateDeskDenied(): Response {
  return Response.json({
    error: "Private research and receipt restoration are unavailable in this public release. The SEC filing review is available at /.",
    publicPath: "/",
  }, { status: 403, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
