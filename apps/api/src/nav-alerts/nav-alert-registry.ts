import { Injectable, Logger } from "@nestjs/common";
import type { NavAlert, NavAlertSource } from "./nav-alerts.types";

/** How long an answer is reused before the next reader asks the source again. */
const FRESH_MS = 5_000;
/** How long that reader waits for the new answer before being given the old one. */
const REFRESH_WAIT_MS = 1_000;
/** The first read of a source waits no longer than this; a slow source shows up on the next poll. */
const FIRST_READ_MS = 4_000;

interface Entry {
  at: number;
  alerts: NavAlert[];
  inflight: Promise<void> | null;
}

/**
 * The sources modules have registered, and their answers kept for a few seconds. A reader of a stale answer waits
 * briefly for a fresh one, so a problem just fixed is gone from the menu at once; a source that is slower than that
 * (ProPresenter contacting its machine) answers with the old one and never holds a page up for long.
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
      await this.settled(entry, FIRST_READ_MS);
    } else if (Date.now() - entry.at > FRESH_MS) {
      this.refresh(source, entry);
      await this.settled(entry, REFRESH_WAIT_MS);
    }
    return entry.at === 0 ? null : entry.alerts;
  }

  /** Wait for the fetch in progress, but no longer than `ms`. */
  private async settled(entry: Entry, ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([entry.inflight, new Promise<void>((r) => (timer = setTimeout(r, ms)))]);
    clearTimeout(timer);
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
