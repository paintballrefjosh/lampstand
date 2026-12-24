import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException, type OnModuleInit } from "@nestjs/common";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import {
  PROPRESENTER_DEFAULT_PORT,
  PROPRESENTER_MAX_MACHINES,
  PROPRESENTER_SAVED,
  proPresenterHostProblem,
  type CreateProPresenterInput,
  type ProPresenterHealth,
  type ProPresenterMachineInfo,
  type SignageLiveTimerSource,
  type SignageLiveTimers,
  type TestProPresenterInput,
  type UpdateProPresenterInput,
} from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { locations, propresenters, signageScreens } from "../db/schema";
import { ClusterJobs } from "../cluster/cluster-jobs.service";
import { SettingsService } from "../settings/settings.service";
import { decryptStoredSecret, encryptSecret } from "../settings/crypto";
import { ProPresenterMachine } from "./propresenter-machine";

type Row = typeof propresenters.$inferSelect;

/** The row made from the old one-computer settings: always this id, so making it twice is one row. */
export const ADOPTED_PROPRESENTER_ID = "0119a000-0000-4000-8000-000000000001";

/**
 * The ProPresenter computers: their list, and `machine(id)` to talk to one. **Which one is never guessed:** a request that
 * names none is answered only while there is exactly one, because a command changes what a room full of people sees.
 */
@Injectable()
export class PropresenterService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly jobs: ClusterJobs,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ name: "propresenter-adopt", everyMs: 60_000, initialDelayMs: 2_000, run: () => this.adoptSettings() });
  }

  private rows(): Promise<Row[]> {
    return this.db.select().from(propresenters).orderBy(asc(propresenters.name));
  }

  /** The computer a request means, or null when none is set up. */
  async pick(id?: string | null): Promise<{ id: string; name: string; machine: ProPresenterMachine } | null> {
    let row: Row | undefined;
    if (id) {
      [row] = await this.db.select().from(propresenters).where(eq(propresenters.id, id));
      if (!row) throw new NotFoundException("This ProPresenter is no longer set up.");
    } else {
      const rows = await this.rows();
      if (rows.length > 1) throw new BadRequestException(`Several ProPresenters are set up (${rows.map((r) => r.name).join(", ")}): say which one with "propresenter" and its id.`);
      row = rows[0];
    }
    return row ? { id: row.id, name: row.name, machine: this.machineOf(row) } : null;
  }

  async require(id?: string | null): Promise<{ id: string; name: string; machine: ProPresenterMachine }> {
    const m = await this.pick(id);
    if (!m) throw new ServiceUnavailableException("ProPresenter is not configured");
    return m;
  }

  private machineOf(row: Row): ProPresenterMachine {
    return new ProPresenterMachine({ host: row.host, port: row.port, password: () => (row.passwordEnc ? decryptStoredSecret(row.passwordEnc, "ProPresenter password") : "") });
  }

  // ---------------------------------------------------------------- the list

  /** Everyone with ProPresenter access sees every computer; its address is for admins (`full`). */
  async list(full: boolean): Promise<ProPresenterMachineInfo[]> {
    const rows = await this.db
      .select({ m: propresenters, locationName: locations.name })
      .from(propresenters)
      .leftJoin(locations, eq(locations.id, propresenters.locationId))
      .orderBy(asc(propresenters.name));
    return rows.map(({ m, locationName }) => ({
      id: m.id,
      name: m.name,
      locationId: m.locationId,
      locationName: locationName ?? null,
      host: full ? m.host : null,
      port: full ? m.port : null,
      password: full && m.passwordEnc ? PROPRESENTER_SAVED : null,
    }));
  }

  private async one(id: string): Promise<ProPresenterMachineInfo> {
    const m = (await this.list(true)).find((x) => x.id === id);
    if (!m) throw new NotFoundException("This ProPresenter is no longer set up.");
    return m;
  }

  private async check(input: { name?: string; locationId?: string | null }, self?: string): Promise<void> {
    if (input.name !== undefined) {
      const wanted = input.name.toLowerCase();
      if ((await this.rows()).some((r) => r.id !== self && r.name.toLowerCase() === wanted)) throw new ConflictException(`There is already a ProPresenter called "${input.name}".`);
    }
    if (input.locationId) {
      const [room] = await this.db.select({ id: locations.id }).from(locations).where(eq(locations.id, input.locationId));
      if (!room) throw new BadRequestException("That room does not exist.");
    }
  }

  async create(input: CreateProPresenterInput): Promise<ProPresenterMachineInfo> {
    if (input.password === PROPRESENTER_SAVED) throw new BadRequestException("Enter the password.");
    // Before the first one is typed by hand, bring over the one from the old settings: it would never be adopted afterwards.
    await this.adoptSettings();
    if ((await this.rows()).length >= PROPRESENTER_MAX_MACHINES) throw new BadRequestException(`At most ${PROPRESENTER_MAX_MACHINES} ProPresenters can be set up.`);
    await this.check(input);
    const { password, ...rest } = input;
    const [r] = await this.db
      .insert(propresenters)
      .values({ ...rest, passwordEnc: password ? encryptSecret(password) : null })
      .returning({ id: propresenters.id });
    return this.one(r!.id);
  }

  async update(id: string, input: UpdateProPresenterInput): Promise<ProPresenterMachineInfo> {
    const [before] = await this.db.select().from(propresenters).where(eq(propresenters.id, id));
    if (!before) throw new NotFoundException("This ProPresenter is no longer set up.");
    await this.check(input, id);
    const { password, ...rest } = input;
    const typed = password !== undefined && password !== PROPRESENTER_SAVED;
    if (!typed) this.assertSameAddress(before, input.host ?? before.host, input.port ?? before.port);
    await this.db
      .update(propresenters)
      .set({ ...rest, ...(typed ? { passwordEnc: password ? encryptSecret(password) : null } : {}), updatedAt: new Date() })
      .where(eq(propresenters.id, id));
    return this.one(id);
  }

  /** A stored password is never sent to an address it was not typed for. */
  private assertSameAddress(row: Row, host: string, port: number): void {
    if (row.passwordEnc && (host.trim().toLowerCase() !== row.host.toLowerCase() || port !== row.port)) throw new BadRequestException("The address changed: enter the password again (or clear it).");
  }

  /** Refused while a screen follows one of its timers: the TV would silently stop switching. */
  async remove(id: string): Promise<{ ok: true; id: string; name: string }> {
    const [row] = await this.db.select().from(propresenters).where(eq(propresenters.id, id));
    if (!row) throw new NotFoundException("This ProPresenter is no longer set up.");
    const screens = await this.db
      .select({ name: signageScreens.name })
      .from(signageScreens)
      .where(and(eq(signageScreens.liveProPresenterId, id), isNotNull(signageScreens.liveTimerUuid)))
      .orderBy(asc(signageScreens.name));
    if (screens.length) {
      throw new ConflictException(`${screens.map((s) => s.name).join(", ")} follow${screens.length === 1 ? "s" : ""} a timer on this ProPresenter. Choose another timer for ${screens.length === 1 ? "that screen" : "those screens"} first (Signage, Edit).`);
    }
    // The old settings go first: with no computer left they would bring this one back.
    if ((await this.rows()).length === 1 && (await this.settings.get("propresenter.host"))) await this.settings.set("propresenter.host", "", null);
    await this.db.delete(propresenters).where(eq(propresenters.id, id));
    return { ok: true, id, name: row.name };
  }

  async test(input: TestProPresenterInput): Promise<{ ok: boolean; message: string }> {
    const host = input.host.trim();
    const problem = host ? proPresenterHostProblem(host) : "Enter the host name or address.";
    if (problem) return { ok: false, message: problem };
    let password = () => input.password;
    if (input.password === PROPRESENTER_SAVED) {
      const [row] = input.id ? await this.db.select().from(propresenters).where(eq(propresenters.id, input.id)) : [];
      if (!row) return { ok: false, message: "Enter the password." };
      try {
        this.assertSameAddress(row, host, input.port);
      } catch (err) {
        return { ok: false, message: (err as Error).message };
      }
      password = () => (row.passwordEnc ? decryptStoredSecret(row.passwordEnc, "ProPresenter password") : "");
    }
    return new ProPresenterMachine({ host, port: input.port, password }).test();
  }

  /**
   * The computer from before there could be several (the `propresenter.*` settings), while there is none; and the screens that
   * follow a timer without saying on which computer, which can only mean that one (or the only one).
   */
  async adoptSettings(): Promise<void> {
    let rows = await this.rows();
    if (!rows.length) {
      const host = String((await this.settings.get("propresenter.host")) ?? "").trim();
      if (!host || proPresenterHostProblem(host)) return;
      const port = Number((await this.settings.get("propresenter.port")) ?? PROPRESENTER_DEFAULT_PORT);
      const password = (await this.settings.get("propresenter.password")) as string | null | undefined;
      await this.db
        .insert(propresenters)
        .values({
          id: ADOPTED_PROPRESENTER_ID,
          name: "ProPresenter",
          host,
          port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : PROPRESENTER_DEFAULT_PORT,
          passwordEnc: password ? encryptSecret(password) : null,
        })
        .onConflictDoNothing();
      rows = await this.rows();
    }
    const only = rows.find((r) => r.id === ADOPTED_PROPRESENTER_ID) ?? (rows.length === 1 ? rows[0] : undefined);
    if (!only) return;
    await this.db
      .update(signageScreens)
      .set({ liveProPresenterId: only.id })
      .where(and(isNotNull(signageScreens.liveTimerUuid), isNull(signageScreens.liveProPresenterId)));
  }

  // ---------------------------------------------------------------- all of them at once

  async health(): Promise<ProPresenterHealth> {
    const rows = await this.rows();
    const machines = await Promise.all(
      rows.map(async (r) => {
        const error = await this.machineOf(r).problem();
        return { id: r.id, name: r.name, reachable: error === null, error };
      }),
    );
    const bad = machines.find((m) => !m.reachable);
    return { configured: rows.length > 0, reachable: rows.length > 0 && !bad, error: bad ? (rows.length > 1 ? `${bad.name}: ${bad.error}` : bad.error) : null, machines };
  }

  /** The timers of one computer (null = the only one). Never throws for a computer that is away or gone. */
  async timersOf(id: string | null): Promise<SignageLiveTimers> {
    const rows = await this.rows();
    const row = id ? rows.find((r) => r.id === id) : rows.length === 1 ? rows[0] : undefined;
    return row ? this.machineOf(row).timers() : { configured: false, reachable: false, error: null, timers: [] };
  }

  async allTimers(): Promise<SignageLiveTimerSource[]> {
    return Promise.all((await this.rows()).map(async (r) => ({ id: r.id, name: r.name, ...(await this.machineOf(r).timers()) })));
  }

  async nameOf(id: string | null): Promise<string | null> {
    if (!id) return null;
    const [r] = await this.db.select({ name: propresenters.name }).from(propresenters).where(eq(propresenters.id, id));
    return r?.name ?? null;
  }
}
