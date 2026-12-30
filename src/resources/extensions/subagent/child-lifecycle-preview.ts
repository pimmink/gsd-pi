import { projectChildLifecycleSnapshot, type ChildLifecycleOwner, type NeutralChildLifecycleSnapshot } from "./child-lifecycle-projection.js";

/** Only existing native local TUI capability qualifies; RPC/headless are never a fallback. */
export interface PreviewContext {
  mode: string;
  hasUI: boolean;
  isLocalInteractiveDesktop: boolean;
  sessionManager: { getSessionId(): string };
}
export type PreviewFence = ChildLifecycleOwner & { runId: string };
export type PreviewDisplay = {
  title: string;
  message: string;
  rows?: NeutralChildLifecycleSnapshot["rows"];
  current: () => boolean;
};

function localSession(ctx: PreviewContext): string | undefined {
  try {
    if (ctx.mode !== "tui" || ctx.hasUI !== true || ctx.isLocalInteractiveDesktop !== true) return undefined;
    const id = ctx.sessionManager.getSessionId();
    return typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id) ? id : undefined;
  } catch { return undefined; }
}

/**
 * Local diagnostic only. Opt-in lifetime is the current native TUI owner; the
 * sole retained run reference is ephemeral, not a second run store or Feed.
 * No global scan/backfill, automatic UI, network, notification, model or wake.
 */
export class ChildLifecyclePreview {
  private generation = 0;
  private owner: ChildLifecycleOwner | undefined;
  private latest: PreviewFence | undefined;

  reset(): void {
    this.generation++;
    this.owner = undefined;
    this.latest = undefined;
  }

  private isCurrent(ctx: PreviewContext, owner: ChildLifecycleOwner): boolean {
    return this.generation === owner.generation && localSession(ctx) === owner.sessionId;
  }

  capture(runId: string, ctx: PreviewContext): PreviewFence | undefined {
    const owner = this.owner;
    if (!owner || !this.isCurrent(ctx, owner)) return undefined;
    return { ...owner, runId };
  }

  /** Only the actual dispatcher calls this after its final canonical store write succeeds. */
  finalized(fence: PreviewFence | undefined, ctx: PreviewContext, persisted: unknown): void {
    if (!fence || !this.owner || !this.isCurrent(ctx, fence) || this.owner.generation !== fence.generation) return;
    this.latest = projectChildLifecycleSnapshot(persisted, {enabled:true,interactiveRoot:true,dispatch:fence,currentOwner:this.owner})
      ? fence : undefined;
  }

  /** True only for the explicit preview subcommand. Ordinary /subagent is untouched. */
  async command(
    args: string,
    ctx: PreviewContext,
    getRecord: (runId: string) => unknown,
    display: (value: PreviewDisplay) => Promise<void>,
  ): Promise<boolean> {
    if (typeof args !== "string") return false;
    const words = args.trim().split(/\s+/);
    if (words[0] !== "feed-preview") return false;
    const sessionId = localSession(ctx);
    if (!sessionId) return true; // recognized, but no nonlocal UI or read
    const action = words.length === 1 ? "show" : words.length === 2 ? words[1] : "";
    const title = "Local subagent lifecycle preview";
    let message: string;
    let rows: PreviewDisplay["rows"];
    if (action === "off") {
      this.reset();
      message = "Disabled; ephemeral preview cleared.";
    } else if (action === "on") {
      if (!this.owner || !this.isCurrent(ctx, this.owner)) {
        this.reset();
        this.owner = { sessionId, generation:this.generation };
      }
      message = "Enabled for future child runs in this local session. No Feed or notification writes.";
    } else if (action !== "show") {
      message = "Usage: /subagent feed-preview [on|off]";
    } else if (!this.owner || !this.isCurrent(ctx, this.owner)) {
      message = "Off. Use /subagent feed-preview on to enable in this local session.";
    } else if (!this.latest) {
      message = "No complete child run finalized since enabling.";
    } else {
      let projection: NeutralChildLifecycleSnapshot | null = null;
      try {
        projection = projectChildLifecycleSnapshot(getRecord(this.latest.runId), {
          enabled:true, interactiveRoot:true, dispatch:this.latest, currentOwner:this.owner,
        });
      } catch { /* No scan, repair, retry or error detail. */ }
      if (!projection) message = "Current child run snapshot unavailable or incomplete.";
      else {
        message = "Latest successfully persisted child run · snapshot, not immutable event.";
        rows = projection.rows;
      }
    }
    const displayOwner = { sessionId, generation:this.generation };
    // A user could switch sessions while the overlay is visible. The renderer
    // must recheck this fence on every render and suppress old rows immediately.
    try { await display({title,message,rows,current:()=>this.isCurrent(ctx,displayOwner)}); }
    catch { /* An optional diagnostic UI cannot affect ordinary dispatch. */ }
    return true;
  }
}
