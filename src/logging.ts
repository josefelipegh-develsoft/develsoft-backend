import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { IncomingMessage, ServerResponse } from "node:http";

type Context = { requestId: string; memberId?: string; failure?: string };
const current = new AsyncLocalStorage<Context>();
export const context = () => current.getStore();
export function identify(id: string) {
  const state = context();
  if (state) state.memberId = id;
}
export function log(
  level: "info" | "warn" | "error",
  event: string,
  fields: Record<string, unknown> = {},
) {
  console.log(
    JSON.stringify({ time: new Date().toISOString(), level, event, ...fields }),
  );
}
// No incluir mensajes ni stacks de excepciones que pueden contener SQL o datos enviados.
export function failureCode(e: unknown) {
  const code = (e as { code?: unknown } | null)?.code;
  if (
    typeof code === "string" &&
    /^(?:[0-9A-Z]{5}|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EPIPE)$/.test(
      code,
    )
  )
    return code;
  return e instanceof Error && e.name === "TimeoutError"
    ? "timeout"
    : "unexpected";
}
export type RequestInfo = IncomingMessage & { route?: { path?: string } };
export function requestLog(
  req: RequestInfo,
  res: ServerResponse,
  next: () => void,
) {
  const state: Context = { requestId: randomUUID() };
  res.setHeader("X-Request-Id", state.requestId);
  const start = performance.now();
  let done = false;
  function report() {
    if (done) return;
    done = true;
    // Express proporciona la plantilla definida en el controlador, sin valores de ruta ni consulta.
    const route = req.route?.path ?? "unmatched";
    const status = res.writableFinished ? res.statusCode : 499;
    if (status < 400 && (route === "/health/live" || route === "/health/ready"))
      return;
    log(status >= 500 ? "error" : status >= 400 ? "warn" : "info", "http", {
      ...state,
      method: req.method,
      route,
      status,
      durationMs: Math.round(performance.now() - start),
    });
  }
  res.once("finish", report);
  res.once("close", report);
  current.run(state, next);
}
