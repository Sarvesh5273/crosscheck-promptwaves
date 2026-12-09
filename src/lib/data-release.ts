// The public release exposes neither the operator desk nor signed report restoration,
// including when it is run locally or inherits private deployment settings.
export function privateDeskDenied(): Response {
  return Response.json({
    error: "Private research and private receipt restoration are unavailable here. Open the public desk at / or the standalone filing reader at /filings.",
    publicPath: "/",
  }, { status: 403, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
