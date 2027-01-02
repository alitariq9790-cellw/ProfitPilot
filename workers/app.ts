import { createRequestHandler } from "react-router";

type WorkerEnv = Record<string, unknown>;
type WorkerExecutionContext = {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
};

declare module "react-router" {
  interface AppLoadContext {
    cloudflare: { env: WorkerEnv; ctx: WorkerExecutionContext };
  }
}

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

function getSafeErrorMessage(error: unknown): string {
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Unknown runtime error";

  return rawMessage
    .replace(/(?:postgres(?:ql)?|mysql|redis):\/\/[^\s"'<>]+/gi, "[database URL redacted]")
    .replace(/\b(password|token|secret|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
    .slice(0, 800);
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: WorkerExecutionContext) {
    const requestId = crypto.randomUUID();

    try {
      return await requestHandler(request, { cloudflare: { env, ctx } } as any);
    } catch (error) {
      // Keep the full exception in Cloudflare observability logs, but do not
      // expose stack traces, environment variables, or connection strings.
      console.error("ProfitPilot request failed", {
        requestId,
        url: new URL(request.url).pathname,
        error,
      });

      const message = getSafeErrorMessage(error);
      const body = [
        "ProfitPilot encountered a server error.",
        "",
        `Request ID: ${requestId}`,
        `Error: ${message}`,
        "",
        "Share this error text with the ProfitPilot developer.",
      ].join("\n");

      return new Response(body, {
        status: 500,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Request-ID": requestId,
        },
      });
    }
  },
};
