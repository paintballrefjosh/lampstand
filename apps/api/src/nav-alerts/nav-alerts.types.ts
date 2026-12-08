/** One problem a page wants flagged in the top-bar menu. */
export interface NavAlert {
  /** Stable for as long as the problem is the same one (a subnet's id, "primary-unreachable"); the source's key is put in front. */
  id: string;
  /** `notice` is "something to do when convenient" (an update waiting), shown as a blue circle; it is never an outage. */
  severity: "notice" | "warning" | "critical";
  /** One short line for the menu. No credentials. */
  text: string;
  /** A person may dismiss it for themselves. Leave false for what has its own acknowledge (incidents). */
  dismissible: boolean;
  /** The tab of the module's own tab row this belongs to (any string the tab row also uses), so the tab can carry the dots too. Optional. */
  tab?: string;
}

/**
 * A module's way to flag problems in the menu. Register one with `NavAlertRegistry.register` from `onModuleInit` and the
 * page shows up with dots and a list; nothing in the web app changes.
 *
 * `collect` is cached for a few seconds and shared by everyone, and must read the database or a cache: a menu is drawn on
 * every page. It must never throw for a problem it has found (return it as an alert); a throw means "could not tell" and
 * the last answer stays.
 */
export interface NavAlertSource {
  /** Unique, short, kebab-case. */
  key: string;
  /** The menu entry that carries the dots: its page address, as in the menu ("/dns"). */
  href: string;
  /** Who may see these alerts: a permission string. */
  permission: string;
  collect(): Promise<NavAlert[]>;
}

export interface NavAlertView extends NavAlert {
  dismissed: boolean;
}

export interface NavAlertPage {
  notice: number;
  warning: number;
  critical: number;
  items: NavAlertView[];
}
