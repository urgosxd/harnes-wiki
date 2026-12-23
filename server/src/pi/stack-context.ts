import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The Stack the current REQUEST named, for the duration of that request.
 *
 * ## Why the context is not a field on the runtime
 *
 * The tenant runtime is expensive and therefore cached once per user, then shared by
 * every conversation that user has (`main.ts:87,110-116`). A mutable
 * `runtime.stackId` would be correct for one turn at a time and racy for two: a
 * second turn started while the first is mid-flight would overwrite it, and the
 * first turn's tool calls would then read a Stack its user never named. A
 * cross-tenant read is not a bug anyone notices — it looks like an empty list, or
 * worse, a full one.
 *
 * `AsyncLocalStorage` keeps the value on the async chain instead: two concurrent
 * turns have two chains and cannot see each other's Stack, while a turn's BACKGROUND
 * work still inherits it. That inheritance is the load-bearing detail —
 * `turn-service.ts:88` launches `execute` synchronously inside `start()`, so the
 * whole turn, promises included, stays inside the store its request opened.
 *
 * ## What this is not
 *
 * Not authorisation. The value is a SELECTION of which Stack to read, forwarded by
 * this product's own page to this product's own server, and it is never persisted:
 * no conversation row, no schema, no default to fall back on. Without a context the
 * Stack-scoped tools fail closed rather than going out unscoped.
 *
 * The value is not written down, with one exception: when a tool call carries an
 * explicit `stackId` naming a different Stack, `resolveStackArgument` in
 * `tenant-runtime.ts` records that override once, naming the tool and both Stacks.
 * A Stack id is a tenant identifier, so a divergence from the page's Stack is the
 * only trace this module's value leaves.
 *
 * ## The user identity rides the same chain
 *
 * The store carries `userId` beside `stackId` because it is CROSS-CUTTING request
 * identity: it is loaded once from the authenticated HTTP request
 * (`routes.ts`, `ctx.userId`) and read by tools through `currentUserId()`. It is
 * never taken from a tool's `InputSchema` — a tool parameter is the model's claim
 * about who it is, and a write attributed to a claimed user would be a write
 * attributed to nobody. Like the Stack, it is a context value and not a field on
 * the shared runtime, and there is no default: outside a request both getters
 * answer `undefined`, and a caller that needs the identity must refuse.
 */
const storage = new AsyncLocalStorage<RequestContext>();

/** What the current request carries: the Stack it named and the user it belongs to. */
export interface RequestContext {
  stackId?: string | undefined;
  userId?: string | undefined;
}

/**
 * Run `fn` with the request's Stack and user identity in context.
 *
 * Entering happens whenever EITHER value is present: a turn whose link named no
 * Stack still carries the user, and a turn with no user still names its Stack. Only
 * when both are absent or blank does `fn` run with no context at all, which is what
 * `withStackContext` has always done for a blank Stack.
 */
export function withRequestContext<T>(context: RequestContext, fn: () => T): T {
  const stackId = context.stackId?.trim();
  const userId = context.userId?.trim();
  if (!stackId && !userId) return fn();
  const store: RequestContext = {};
  if (stackId) store.stackId = stackId;
  if (userId) store.userId = userId;
  return storage.run(store, fn);
}

/**
 * Run `fn` with `stackId` as the request's Stack.
 *
 * An absent or blank value is not a Stack — `?stackId=` would otherwise name a Stack
 * called "" — so it runs `fn` with no context at all, and Stack-scoped tools refuse.
 * It names no user: a caller that has one uses `withRequestContext`.
 */
export function withStackContext<T>(stackId: string | undefined, fn: () => T): T {
  return withRequestContext({ stackId }, fn);
}

/** The Stack the current request named, or `undefined` when it named none. */
export function currentStackId(): string | undefined {
  return storage.getStore()?.stackId;
}

/** The user the current request belongs to, or `undefined` outside such a request. */
export function currentUserId(): string | undefined {
  return storage.getStore()?.userId;
}
