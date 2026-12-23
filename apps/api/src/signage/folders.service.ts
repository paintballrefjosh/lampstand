import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { eq, inArray, sql } from "drizzle-orm";
import { SIGNAGE_FOLDER_LIMITS, signageFolderProblem, sortSignageFolders, type CreateSignageFolderInput, type MoveSignageMediaInput, type SignageFolder, type UpdateSignageFolderInput } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { signageFolders, signageMedia, signagePlaylistFolders, signagePlaylistItems, signagePlaylists } from "../db/schema";
import { SignageService } from "./signage.service";

/** Which tree: the media library's folders, or the playlists'. */
export type SignageFolderKind = "media" | "playlist";

/**
 * Folders of the media library and of the playlists (the same rules, two tables). For the media library (docs/signage.md "Media folders"). What a folder holds decides what a playlist naming it
 * plays, so every change marks the screens to compile.
 */
@Injectable()
export class SignageFolderService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly content: SignageService,
  ) {}

  private all(kind: SignageFolderKind): Promise<SignageFolder[]> {
    return kind === "media" ? this.content.folders() : this.content.playlistFolders();
  }

  async list(kind: SignageFolderKind = "media"): Promise<SignageFolder[]> {
    return sortSignageFolders(await this.all(kind));
  }

  async one(id: string, kind: SignageFolderKind = "media"): Promise<SignageFolder> {
    const f = (await this.all(kind)).find((x) => x.id === id);
    if (!f) throw new NotFoundException("Folder not found");
    return f;
  }

  async create(input: CreateSignageFolderInput, kind: SignageFolderKind = "media"): Promise<SignageFolder> {
    const all = await this.all(kind);
    if (all.length >= SIGNAGE_FOLDER_LIMITS.maxFolders) throw new BadRequestException(`There can be at most ${SIGNAGE_FOLDER_LIMITS.maxFolders} folders.`);
    const problem = signageFolderProblem({ id: null, ...input }, all);
    if (problem) throw new ConflictException(problem);
    const [r] = await this.db.insert(kind === "media" ? signageFolders : signagePlaylistFolders).values(input).returning();
    return { id: r!.id, name: r!.name, parentId: r!.parentId };
  }

  async update(id: string, input: UpdateSignageFolderInput, kind: SignageFolderKind = "media"): Promise<SignageFolder> {
    const before = await this.one(id, kind);
    const next = { id, name: input.name ?? before.name, parentId: input.parentId === undefined ? before.parentId : input.parentId };
    const problem = signageFolderProblem(next, await this.all(kind));
    if (problem) throw new ConflictException(problem);
    const table = kind === "media" ? signageFolders : signagePlaylistFolders;
    await this.db.update(table).set({ name: next.name, parentId: next.parentId }).where(eq(table.id, id));
    // A playlist's folder says nothing about what plays.
    if (kind === "media") await this.content.markDirty();
    return next;
  }

  /** Only an empty folder that no playlist names: nothing is lost or silently taken off a screen. */
  async remove(id: string, kind: SignageFolderKind = "media"): Promise<void> {
    await this.one(id, kind);
    if (kind === "playlist") return this.removePlaylistFolder(id);
    const [media] = await this.db.select({ n: sql<number>`count(*)` }).from(signageMedia).where(eq(signageMedia.folderId, id));
    const [sub] = await this.db.select({ n: sql<number>`count(*)` }).from(signageFolders).where(eq(signageFolders.parentId, id));
    if (Number(media?.n ?? 0) + Number(sub?.n ?? 0) > 0) throw new ConflictException("The folder is not empty. Move or delete what is in it first.");
    const users = await this.db
      .selectDistinct({ name: signagePlaylists.name })
      .from(signagePlaylistItems)
      .innerJoin(signagePlaylists, eq(signagePlaylists.id, signagePlaylistItems.playlistId))
      .where(eq(signagePlaylistItems.folderId, id));
    if (users.length) throw new ConflictException(`These playlists use the folder: ${users.map((u) => u.name).join(", ")}. Take it out of them first.`);
    await this.db.delete(signageFolders).where(eq(signageFolders.id, id));
    await this.content.removeAreas("media_folder", id);
  }

  private async removePlaylistFolder(id: string): Promise<void> {
    const [lists] = await this.db.select({ n: sql<number>`count(*)` }).from(signagePlaylists).where(eq(signagePlaylists.folderId, id));
    const [sub] = await this.db.select({ n: sql<number>`count(*)` }).from(signagePlaylistFolders).where(eq(signagePlaylistFolders.parentId, id));
    if (Number(lists?.n ?? 0) + Number(sub?.n ?? 0) > 0) throw new ConflictException("The folder is not empty. Move or delete what is in it first.");
    await this.db.delete(signagePlaylistFolders).where(eq(signagePlaylistFolders.id, id));
    await this.content.removeAreas("playlist_folder", id);
  }

  async checkExists(id: string | null, kind: SignageFolderKind = "media"): Promise<void> {
    if (id) await this.one(id, kind);
  }

  async moveMedia(input: MoveSignageMediaInput): Promise<{ moved: number }> {
    await this.checkExists(input.folderId);
    const moved = await this.db.update(signageMedia).set({ folderId: input.folderId, updatedAt: new Date() }).where(inArray(signageMedia.id, input.mediaIds)).returning({ id: signageMedia.id });
    await this.content.markDirty();
    return { moved: moved.length };
  }
}
