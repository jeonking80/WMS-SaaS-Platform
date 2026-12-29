import { apiError, DomainError, requireMutationOrigin } from "@/server/api";
import { getAuth } from "@/server/auth/config";
import { withRequestLog } from "@/server/request-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Opt-in demo sign-in for public preview environments.
 * Disabled unless both DEMO_LOGIN_EMAIL and DEMO_LOGIN_PASSWORD are explicitly configured on the server,
 * so credentials are never embedded in source code or client bundles.
 */
export const POST = withRequestLog("auth.demo_login", async (request: Request) => {
  try {
    requireMutationOrigin(request);
    const email = process.env.DEMO_LOGIN_EMAIL?.trim();
    const password = process.env.DEMO_LOGIN_PASSWORD?.trim();
    if (!email || !password) throw new DomainError(404, "DEMO_LOGIN_DISABLED");
    const response = await getAuth().api.signInEmail({
      body: { email, password },
      headers: request.headers,
      asResponse: true,
    });
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(response.body, { status: response.status, headers });
  } catch (error) {
    return apiError(error);
  }
});
