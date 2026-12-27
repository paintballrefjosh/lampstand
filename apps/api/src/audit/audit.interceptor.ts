import {
  Injectable,
  type NestInterceptor,
  type ExecutionContext,
  type CallHandler,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { concatMap, tap } from "rxjs/operators";
import { from, of, type Observable } from "rxjs";
import { AuditService, type AuditWrite } from "./audit.service";
import { describeChange } from "./audit-state";
import {
  AUDIT_KEY,
  AUDIT_ENTRIES_KEY,
  SKIP_AUDIT_KEY,
  type AuditMeta,
  type DynamicAuditEntry,
} from "./audit.decorator";
import type { AuthenticatedUser } from "../auth/current-user.decorator";

const METHOD_VERB: Record<string, string> = {
  POST: "create",
  PUT: "update",
  PATCH: "update",
  DELETE: "delete",
};

/**
 * Audit every mutating request by default. Explicit @Audited gives a nice
 * "user.create"-style action name and a captured response body; routes
 * without one still get a row with a derived action so nothing slips
 * through. @SkipAudit opts out for high-volume reads-pretending-to-be-writes
 * (notification mark-read etc).
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector, private readonly audit: AuditService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest();
    const method: string = (req.method ?? "GET").toUpperCase();

    // GET/HEAD/OPTIONS are reads — never audited.
    if (!(method in METHOD_VERB)) return next.handle();

    const skip = this.reflector.getAllAndOverride<boolean>(SKIP_AUDIT_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (skip) return next.handle();

    const explicit = this.reflector.get<AuditMeta | undefined>(AUDIT_KEY, ctx.getHandler());
    const meta: AuditMeta = explicit ?? deriveMeta(method, req.url ?? "");

    const user: AuthenticatedUser | undefined = req.user;
    const ip: string | null = req.ip ?? req.headers?.["x-forwarded-for"] ?? null;
    const userAgent: string | null = req.headers?.["user-agent"] ?? null;
    const write = (e: Omit<AuditWrite, "ip" | "userAgent" | "apiTokenId" | "actorUserId" | "actorEmail">, actor?: { id: string; email: string }) =>
      void this.audit
        .write({
          ...e,
          actorUserId: user?.id ?? actor?.id ?? null,
          actorEmail: user?.email ?? actor?.email ?? null,
          ip: typeof ip === "string" ? ip : null,
          userAgent,
          apiTokenId: user?.apiToken?.id ?? null,
        })
        .catch(() => undefined);

    // A handler that multiplexes several operations over one request (the MCP endpoint: a tool call might be a read or
    // a page edit) records what it actually changed via recordAuditEntry(); those entries replace the route-level row,
    // and an empty list writes nothing.
    const writeRecorded = (): boolean => {
      const entries = (req as { [AUDIT_ENTRIES_KEY]?: DynamicAuditEntry[] })[AUDIT_ENTRIES_KEY];
      if (!Array.isArray(entries)) return false;
      for (const { actor, ...e } of entries) write({ ...e, resourceId: e.resourceId ?? null, before: e.before ?? null, after: e.after ?? null }, actor);
      return true;
    };

    const params: Record<string, string> = req.params ?? {};
    const answerId = (response: unknown): string | null =>
      (typeof response === "object" && response !== null && "id" in response ? String((response as { id: unknown }).id) : null) ??
      meta.resourceIdFromParams?.(params) ??
      null;
    const answered = (response: unknown) => redact(meta.captureAfter ? response : req.body ?? null, meta.redactKeys);

    const reader = this.audit.stateReader(meta.action);
    if (!reader) {
      return next.handle().pipe(
        tap({
          next: (response) => {
            if (writeRecorded()) return;
            write({ action: meta.action, resourceType: meta.resourceType, resourceId: answerId(response), before: null, after: answered(response) });
          },
          error: () => void writeRecorded(),
        }),
      );
    }

    // The thing is read before the handler runs and again before the answer goes out, so another edit right after this
    // one cannot slip into its "after".
    const state = { params, body: req.body, userId: user?.id ?? null };
    return from(this.audit.readState(reader, state)).pipe(
      concatMap((before) =>
        next.handle().pipe(
          tap({ error: () => void writeRecorded() }),
          concatMap((response) => {
            if (writeRecorded()) return of(response);
            const base = { action: meta.action, resourceType: meta.resourceType, resourceId: answerId(response) ?? reader.id(state.params, state.userId) };
            return from(
              this.audit.readState(reader, state).then((after) => {
                const change = before === undefined || after === undefined ? null : describeChange(before, after, reader.present);
                write({ ...base, ...(change ?? { before: null, after: answered(response) }) });
                return response;
              }),
            );
          }),
        ),
      ),
    );
  }
}

/** Shallow copy of an object snapshot without the given keys. */
function redact(snapshot: unknown, keys: readonly string[] | undefined): unknown {
  if (!keys?.length || typeof snapshot !== "object" || snapshot === null || Array.isArray(snapshot)) {
    return snapshot;
  }
  const copy: Record<string, unknown> = { ...(snapshot as Record<string, unknown>) };
  for (const k of keys) delete copy[k];
  return copy;
}

/**
 * Derive an action key and resource type from the HTTP method + URL when no
 * @Audited decorator is present. Example: `POST /api/v1/tickets/abc/comments`
 * becomes `{ action: "tickets.create", resourceType: "tickets" }`. Crude but
 * better than dropping the row entirely.
 */
function deriveMeta(method: string, url: string): AuditMeta {
  const path = url.split("?")[0] ?? "";
  const segments = path.replace(/^\/api\/v\d+\//, "").split("/").filter(Boolean);
  const resource = segments[0] ?? "unknown";
  const verb = METHOD_VERB[method] ?? method.toLowerCase();
  return { action: `${resource}.${verb}`, resourceType: resource, captureAfter: true };
}
