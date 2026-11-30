import {
  Activity,
  BookOpen,
  Boxes,
  Cable,
  GitBranch,
  Globe,
  Image,
  Layers,
  LifeBuoy,
  ListVideo,
  Monitor,
  Network,
  Package,
  Route,
  Scale,
  Server,
  StickyNote,
  Tag,
  Wifi,
  type LucideIcon,
} from "lucide-react";

/**
 * Every result kind the global search can return. Kept in one place so the
 * search bar and the command palette render identical labels / icons / colours
 * and route the same way. Mirrors `SearchKind` in the API's search.service.ts.
 */
export type SearchKind =
  | "ticket"
  | "note"
  | "wiki"
  | "monitor"
  | "infra_target"
  | "infra_entity"
  | "unifi_device"
  | "unifi_client"
  | "cisco_switch"
  | "cisco_port"
  | "cisco_mac"
  | "cisco_arp"
  | "cisco_vlan"
  | "ipam_subnet"
  | "ipam_host"
  | "service_instance"
  | "service_group"
  | "dns_record"
  | "asset"
  | "signage_screen"
  | "signage_playlist"
  | "signage_media"
  | "lb_cluster"
  | "lb_backend"
  | "lb_endpoint";

export interface SearchHit {
  id: string;
  kind: SearchKind;
  resourceId: string;
  title: string;
  body: string;
  extra?: Record<string, unknown>;
  /** An archived wiki page (search lists these last). */
  archived?: boolean;
  /** Deep link set by the indexer; preferred over the kind-based fallback. */
  url?: string;
  updatedAt: string;
  _formatted?: { title?: string; body?: string };
}

interface KindMeta {
  label: string;
  Icon: LucideIcon;
  /** Tailwind classes for the small pill badge. */
  pill: string;
  /** Tailwind class for the left accent bar. */
  bar: string;
}

// Colour families: content kinds keep their existing hues; infra = indigo,
// UniFi = cyan, Cisco = teal, so a glance tells you which subsystem a hit is in.
// Class strings must be written out in full — Tailwind's JIT can't see values
// assembled by interpolation, so a `bg-${c}-100` template would never generate.
type Colour = "sky" | "amber" | "emerald" | "rose" | "indigo" | "cyan" | "teal" | "violet" | "orange";
const PILL: Record<Colour, string> = {
  sky: "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200",
  amber: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  emerald: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  rose: "bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200",
  indigo: "bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-200",
  cyan: "bg-cyan-100 text-cyan-800 dark:bg-cyan-900/40 dark:text-cyan-200",
  teal: "bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-200",
  violet: "bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200",
  orange: "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-200",
};
const BAR: Record<Colour, string> = {
  sky: "border-sky-500",
  amber: "border-amber-500",
  emerald: "border-emerald-500",
  rose: "border-rose-500",
  indigo: "border-indigo-500",
  cyan: "border-cyan-500",
  teal: "border-teal-500",
  violet: "border-violet-500",
  orange: "border-orange-500",
};
function meta(label: string, Icon: LucideIcon, colour: Colour): KindMeta {
  return { label, Icon, pill: PILL[colour], bar: BAR[colour] };
}

export const KIND_META: Record<SearchKind, KindMeta> = {
  ticket: meta("Ticket", LifeBuoy, "sky"),
  wiki: meta("Wiki", BookOpen, "amber"),
  note: meta("Note", StickyNote, "emerald"),
  monitor: meta("Monitor", Activity, "rose"),
  infra_target: meta("Host", Server, "indigo"),
  infra_entity: meta("Infra", Boxes, "indigo"),
  unifi_device: meta("Device", Wifi, "cyan"),
  unifi_client: meta("Client", Wifi, "cyan"),
  cisco_switch: meta("Switch", Network, "teal"),
  cisco_port: meta("Port", Cable, "teal"),
  cisco_mac: meta("MAC", Tag, "teal"),
  cisco_arp: meta("ARP", Globe, "teal"),
  cisco_vlan: meta("VLAN", Layers, "teal"),
  ipam_subnet: meta("Subnet", Boxes, "indigo"),
  ipam_host: meta("IP", Network, "indigo"),
  service_instance: meta("Service", Activity, "indigo"),
  service_group: meta("Service group", Activity, "indigo"),
  dns_record: meta("DNS", Globe, "indigo"),
  asset: meta("Item", Package, "emerald"),
  signage_screen: meta("Screen", Monitor, "violet"),
  signage_playlist: meta("Playlist", ListVideo, "violet"),
  signage_media: meta("Signage file", Image, "violet"),
  lb_cluster: meta("Load balancer", Scale, "orange"),
  lb_backend: meta("LB backend", GitBranch, "orange"),
  lb_endpoint: meta("LB route", Route, "orange"),
};

/** Deep link for a hit: the indexer-provided URL, else a kind-based fallback. */
export function hrefForHit(h: SearchHit): string {
  if (h.url) return h.url;
  switch (h.kind) {
    case "ticket":
      return `/tickets/${h.resourceId}`;
    case "wiki":
      return `/wiki/${h.resourceId}`;
    case "note":
      return `/notes`;
    case "monitor":
      return `/monitoring/${h.resourceId}`;
    case "infra_target":
      return `/monitoring/infra/${h.resourceId}`;
    case "infra_entity":
      return `/monitoring/infra`;
    case "unifi_device":
    case "unifi_client":
      return `/monitoring/network`;
    case "cisco_switch":
    case "cisco_port":
      return `/monitoring/network-cisco`;
    case "cisco_mac":
    case "cisco_arp":
      return `/monitoring/network-cisco/lookup`;
    case "cisco_vlan":
      return `/monitoring/network-cisco/vlans`;
    case "ipam_subnet":
    case "ipam_host":
      return `/ipam`;
    case "service_instance":
      return `/monitoring/infra`;
    case "service_group":
      return `/monitoring/infra/service-groups/${h.resourceId}`;
    case "dns_record":
      return `/dns?view=records`;
    case "asset":
      return `/assets/${h.resourceId}`;
    case "signage_screen":
      return `/signage/screens/${h.resourceId}`;
    case "signage_playlist":
      return `/signage/playlists/${h.resourceId}`;
    case "signage_media":
      return `/signage/media`;
    case "lb_cluster":
      return `/load-balancers/${h.resourceId}`;
    case "lb_backend":
    case "lb_endpoint":
      return `/load-balancers`;
    default:
      return `/`;
  }
}
