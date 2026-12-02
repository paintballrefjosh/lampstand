import { Injectable, Logger } from "@nestjs/common";
import type { NavAlert, NavAlertSource } from "./nav-alerts.types";

/** How long an answer is reused before the next reader asks the source again (in the background). */
const FRESH_MS = 20_000;
/** The first read of a source waits no longer than this; a slow source shows up on the next poll. */
const FIRST_READ_MS = 4_000;

interface Entry {
  at: number;
  alerts: NavAlert[];
  inflight: Promise<void> | null;
}

/**
 * The sources modules have registered, and their answers kept for a few seconds. A stale answer is returned at once
 * while a fresh one is fetched, so a source that has to contact something (ProPresenter) never slows a page down.
 */
@Injectable()
export class NavAlertRegistry {
  private readonly logger = new Logger(NavAlertRegistry.name);
  private readonly sources = new Map<string, NavAlertSource>();
  private readonly entries = new Map<string, Entry>();

  register(source: NavAlertSource): void {
    if (this.sources.has(source.key)) throw new Error(`Menu alert source "${source.key}" is registered twice`);
    this.sources.set(source.key, source);
  }

  list(): NavAlertSource[] {
    return [...this.sources.values()];
  }

  /** The alerts of one source with their ids prefixed by the source's key; null when it has never answered. */
  async read(source: NavAlertSource): Promise<NavAlert[] | null> {
    let entry = this.entries.get(source.key);
    if (!entry) {
      entry = { at: 0, alerts: [], inflight: null };
      this.entries.set(source.key, entry);
      this.refresh(source, entry);
      await Promise.race([entry.inflight, new Promise((r) => setTimeout(r, FIRST_READ_MS))]);
    } else if (Date.now() - entry.at > FRESH_MS) {
      this.refresh(source, entry);
    }
    return entry.at === 0 ? null : entry.alerts;
  }

  private refresh(source: NavAlertSource, entry: Entry): void {
    if (entry.inflight) return;
    entry.inflight = source
      .collect()
      .then((alerts) => {
        entry.alerts = alerts.map((a) => ({ ...a, id: `${source.key}:${a.id}` }));
        entry.at = Date.now();
      })
      .catch((err: unknown) => {
        this.logger.debug(`menu alerts "${source.key}" failed: ${(err as Error).message}`);
      })
      .finally(() => {
        entry.inflight = null;
      });
  }
}
