import type { AppLoadContext, EntryContext } from "react-router";
import { ServerRouter } from "react-router";
import { isbot } from "isbot";
import { PassThrough, Readable } from "node:stream";
import { renderToPipeableStream } from "react-dom/server";
import { addDocumentResponseHeaders } from "./shopify.server";

export default function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
  _loadContext: AppLoadContext,
): Promise<Response> {
  addDocumentResponseHeaders(request, responseHeaders);

  const isBot = isbot(request.headers.get("user-agent") ?? "");

  return new Promise((resolve, reject) => {
    let responseStarted = false;

    const startResponse = () => {
      if (responseStarted) return;
      responseStarted = true;

      const nodeStream = new PassThrough();
      responseHeaders.set("Content-Type", "text/html");

      resolve(
        new Response(Readable.toWeb(nodeStream) as ReadableStream, {
          headers: responseHeaders,
          status: responseStatusCode,
        }),
      );

      pipeable.pipe(nodeStream);
    };

    const pipeable = renderToPipeableStream(
      <ServerRouter context={routerContext} url={request.url} />,
      {
        onShellReady() {
          if (!isBot) startResponse();
        },
        onAllReady() {
          if (isBot) startResponse();
        },
        onShellError(error: unknown) {
          reject(error);
        },
        onError(error: unknown) {
          responseStatusCode = 500;
          console.error(error);
        },
      },
    );
  });
}
