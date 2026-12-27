import {
  ArgumentsHost,
  Catch,
  HttpException,
  InternalServerErrorException,
} from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import { db } from "./db";
import { audit } from "./audit";
import { context, failureCode, RequestInfo, log } from "./logging";

@Catch()
export class HttpErrors extends BaseExceptionFilter {
  async catch(error: unknown, host: ArgumentsHost) {
    const req = host.switchToHttp().getRequest<RequestInfo>();
    const route = req.route?.path;
    const state = context();
    if (error instanceof HttpException) {
      const status = error.getStatus();
      const failedLogin = status === 401 && route === "/team/auth/login";
      if (failedLogin || (status === 403 && state?.memberId)) {
        try {
          await audit(db, failedLogin ? "auth.login_failed" : "access.denied", {
            details: { route, method: req.method },
          });
        } catch {
          log("error", "audit.failed", { requestId: state?.requestId });
        }
      }
      return super.catch(error, host);
    }
    if (
      this.isHttpError(error) &&
      error.statusCode >= 400 &&
      error.statusCode < 500
    )
      return super.catch(
        new HttpException("Solicitud inválida", error.statusCode),
        host,
      );
    if (state) state.failure = failureCode(error);
    super.catch(new InternalServerErrorException(), host);
  }
}
