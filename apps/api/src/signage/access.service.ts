import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import {
  PERMISSIONS,
  SIGNAGE_NO_WRITE,
  SIGNAGE_WRITE_ALL,
  mayChangeInSignageFolder,
  mayChangeSignageEntry,
  mayChangeSignageFolder,
  mayChangeSignageTarget,
  signageWriteScope,
  type SignageAccessGroup,
  type SignageArea,
  type SignageAreaType,
  type SignageFolder,
  type SignageWriteScope,
} from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { AuthService } from "../auth/auth.service";
import type { AuthenticatedUser } from "../auth/current-user.decorator";
import { groupMemberships, groupModuleAccess, groups, signageAccess, signageFolders, signageGroups, signageMedia, signagePlaylistFolders, signageScreenGroups, signageScreens } from "../db/schema";
import { SignageService } from "./signage.service";
import { SignageFolderService, type SignageFolderKind } from "./folders.service";

/**
 * Who may change what in Signage (docs/signage.md "Editing only some screens"). Every route behind `signage:write:area` asks
 * here before it writes: the permission alone only says that the person may change something somewhere.
 */
@Injectable()
export class SignageAccess {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auth: AuthService,
    private readonly content: SignageService,
    private readonly folders: SignageFolderService,
  ) {}

  async scope(user: Pick<AuthenticatedUser, "permissions" | "groupIds">): Promise<SignageWriteScope> {
    if (user.permissions.includes(PERMISSIONS.SIGNAGE_WRITE_ANY)) return SIGNAGE_WRITE_ALL;
    if (!user.permissions.includes(PERMISSIONS.SIGNAGE_WRITE_AREA) || !user.groupIds.length) return SIGNAGE_NO_WRITE;
    const rows = await this.db.select({ type: signageAccess.targetType, id: signageAccess.targetId }).from(signageAccess).where(inArray(signageAccess.groupId, user.groupIds));
    if (!rows.length) return SIGNAGE_NO_WRITE;
    const [screens, screenGroups, members, playlistFolders, mediaFolders] = await Promise.all([
      this.db.select({ id: signageScreens.id }).from(signageScreens),
      this.db.select({ id: signageGroups.id }).from(signageGroups),
      this.db.select().from(signageScreenGroups),
      this.content.playlistFolders(),
      this.content.folders(),
    ]);
    return signageWriteScope(rows as SignageArea[], { screenIds: screens.map((s) => s.id), groupIds: screenGroups.map((g) => g.id), members, playlistFolders, mediaFolders });
  }

  private refuse(what: string): never {
    throw new ForbiddenException(`${what} A Signage admin decides which screens and folders your groups may change.`);
  }

  /** Throws unless every one of the targets is the person's. For `updateSchedule`, and before creating, ending or deleting an entry. */
  async entryCheck(user: AuthenticatedUser): Promise<(items: ReadonlyArray<{ targetType: string; targetId: string | null }>) => void> {
    const scope = await this.scope(user);
    return (items) => {
      if (!mayChangeSignageEntry(scope, items)) this.refuse("You may only change schedule entries whose screens are all yours.");
    };
  }

  async schedule(user: AuthenticatedUser, id: string): Promise<void> {
    (await this.entryCheck(user))((await this.content.scheduleDto(id)).items);
  }

  /** A screen, a screen group, or (null) every screen. */
  async target(user: AuthenticatedUser, targetType: "screen" | "group" | "all", targetId: string | null): Promise<void> {
    if (!mayChangeSignageTarget(await this.scope(user), { targetType, targetId })) this.refuse("That is not one of the screens you may change.");
  }

  /** Things may be put into each of these folders and taken out of them (undefined = not part of the request). */
  async inFolders(user: AuthenticatedUser, kind: SignageFolderKind, ...ids: Array<string | null | undefined>): Promise<void> {
    const scope = await this.scope(user);
    if (ids.every((id) => id === undefined || mayChangeInSignageFolder(scope, kind, id))) return;
    this.refuse(kind === "playlist" ? "You may only change playlists in your own folders." : "You may only change media in your own folders.");
  }

  /** The folder itself, and the folder it would move to. */
  async folder(user: AuthenticatedUser, kind: SignageFolderKind, id: string, newParentId?: string | null): Promise<void> {
    const scope = await this.scope(user);
    if (scope.all) return;
    if (!mayChangeSignageFolder(scope, kind, await this.folders.one(id, kind))) this.refuse("You may change folders inside the ones you were given, not those themselves.");
    if (newParentId !== undefined && !mayChangeInSignageFolder(scope, kind, newParentId)) this.refuse("You may only move folders within your own.");
  }

  async playlist(user: AuthenticatedUser, id: string, newFolderId?: string | null): Promise<void> {
    if ((await this.scope(user)).all) return;
    await this.inFolders(user, "playlist", (await this.content.getPlaylist(id)).folderId, newFolderId);
  }

  /** Deleting a playlist also takes it away from the screens that fall back to it, which may be other people's. */
  async deletePlaylist(user: AuthenticatedUser, id: string): Promise<void> {
    const scope = await this.scope(user);
    if (scope.all) return;
    await this.playlist(user, id);
    const others = (await this.content.screenRows()).filter((s) => s.fallbackPlaylistId === id && !scope.screens.includes(s.id));
    if (others.length) this.refuse(`${others.map((s) => s.name).join(", ")} fall${others.length === 1 ? "s" : ""} back to this playlist, and you may not change ${others.length === 1 ? "that screen" : "those screens"}.`);
  }

  async media(user: AuthenticatedUser, ids: string[], newFolderId?: string | null): Promise<void> {
    if ((await this.scope(user)).all) return;
    const rows = await this.db.select({ folderId: signageMedia.folderId }).from(signageMedia).where(inArray(signageMedia.id, ids));
    if (rows.length !== new Set(ids).size) throw new NotFoundException("Media not found");
    await this.inFolders(user, "media", newFolderId, ...rows.map((r) => r.folderId));
  }

  // ------------------------------------------------------------ giving areas (Signage admin)

  /** Every group that can open Signage. The site's admin group is left out: it changes everything. */
  async list(): Promise<SignageAccessGroup[]> {
    const [rows, counts, areas] = await Promise.all([
      this.db
        .select({ id: groups.id, name: groups.name, tier: groupModuleAccess.tier })
        .from(groups)
        .innerJoin(groupModuleAccess, and(eq(groupModuleAccess.groupId, groups.id), eq(groupModuleAccess.moduleKey, "signage")))
        .where(ne(groups.name, "admin"))
        .orderBy(asc(groups.name)),
      this.db.select({ groupId: groupMemberships.groupId, n: sql<number>`count(*)` }).from(groupMemberships).groupBy(groupMemberships.groupId),
      this.db.select().from(signageAccess),
    ]);
    const members = new Map(counts.map((c) => [c.groupId, Number(c.n)]));
    return rows.map((g) => ({
      id: g.id,
      name: g.name,
      tier: g.tier as SignageAccessGroup["tier"],
      memberCount: members.get(g.id) ?? 0,
      areas: areas.filter((a) => a.groupId === g.id).map((a) => ({ type: a.targetType as SignageAreaType, id: a.targetId })),
    }));
  }

  /** Replaces a group's areas. */
  async set(groupId: string, areas: SignageArea[]): Promise<SignageAccessGroup> {
    if (!(await this.list()).some((g) => g.id === groupId)) throw new NotFoundException("No such group, or it cannot open Signage (Admin > Groups gives it the module).");
    const wanted = [...new Map(areas.map((a) => [`${a.type}:${a.id}`, a])).values()];
    await this.checkExist(wanted);
    await this.db.transaction(async (tx) => {
      await tx.delete(signageAccess).where(eq(signageAccess.groupId, groupId));
      if (wanted.length) await tx.insert(signageAccess).values(wanted.map((a) => ({ groupId, targetType: a.type, targetId: a.id })));
    });
    // Holding any area is part of the resolved permissions.
    this.auth.invalidateAllUsers();
    return (await this.list()).find((g) => g.id === groupId)!;
  }

  private async checkExist(areas: SignageArea[]): Promise<void> {
    const tables = { screen: signageScreens, screen_group: signageGroups, playlist_folder: signagePlaylistFolders, media_folder: signageFolders } as const;
    for (const type of Object.keys(tables) as SignageAreaType[]) {
      const ids = areas.filter((a) => a.type === type).map((a) => a.id);
      if (!ids.length) continue;
      const table = tables[type];
      const found: Array<Pick<SignageFolder, "id">> = await this.db.select({ id: table.id }).from(table).where(inArray(table.id, ids));
      if (found.length !== ids.length) throw new BadRequestException("One of the screens, groups or folders no longer exists. Reload the page.");
    }
  }
}
