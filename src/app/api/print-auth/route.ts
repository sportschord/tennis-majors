import { NextRequest, NextResponse } from "next/server";
import { getPrintExportToken, isPrintToken, PRINT_AUTH_COOKIE } from "@/lib/print/auth";

export const dynamic = "force-dynamic";

function setAuthCookie(response: NextResponse, token: string): NextResponse {
  response.cookies.set(PRINT_AUTH_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 365,
    path: "/",
  });
  return response;
}

/**
 * Unlock form in the Export menu: POST { token }. Keeps the token out of the
 * address bar, browser history and access logs, unlike the GET link below.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const expected = getPrintExportToken();
  if (!expected) return NextResponse.json({ ok: true });

  const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
  const candidate = typeof body?.token === "string" ? body.token.trim() : "";
  if (!isPrintToken(candidate)) {
    return NextResponse.json({ ok: false, error: "That token doesn't match." }, { status: 401 });
  }
  return setAuthCookie(NextResponse.json({ ok: true }), expected);
}

/**
 * One-time browser bootstrap for the print routes:
 * GET /api/print-auth?token=<PRINT_EXPORT_TOKEN> sets the HTTP-only auth
 * cookie and redirects to the app, after which the UI's same-origin
 * fetches to /api/generate-print pass the gate automatically.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const expected = getPrintExportToken();
  if (!expected) {
    return NextResponse.redirect(new URL("/", request.url));
  }

  const candidate = request.nextUrl.searchParams.get("token")?.trim() || "";
  if (!isPrintToken(candidate)) {
    return NextResponse.json({ error: "Invalid token" }, { status: 401 });
  }

  return setAuthCookie(NextResponse.redirect(new URL("/", request.url)), expected);
}
