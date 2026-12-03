import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { eq, inArray, sql } from "drizzle-orm";
import { SIGNAGE_FOLDER_LIMITS, signageFolderProblem, sortSignageFolders, type CreateSignageFolderInput, type MoveSignageMediaInput, type SignageFolder, type UpdateSignageFolderInput } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { signageFolders, signageMedia, signagePlaylistItems, signagePlaylists } from "../db/schema";
import { SignageService } from "./signage.service";

/**
 * Folders of the media library (docs/signage.md "Media folders"). What a folder holds decides what a playlist naming it
 * plays, so every change marks the screens to compile.
 */
@Injectable()
export class SignageFolderService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly content: SignageService,
  ) {}

  async list(): Promise<SignageFolder[]> {
    return sortSignageFolders(await this.content.folders());
  }

  private async one(id: string): Promise<SignageFolder> {
    const f = (await this.content.folders()).find((x) => x.id === id);
    if (!f) throw new NotFoundException("Folder not found");
    return f;
  }

  async create(input: CreateSignageFolderInput): Promise<SignageFolder> {
    const all = await this.content.folders();
    if (all.length >= SIGNAGE_FOLDER_LIMITS.maxFolders) throw new BadRequestException(`There can be at most ${SIGNAGE_FOLDER_LIMITS.maxFolders} folders.`);
    const problem = signageFolderProblem({ id: null, ...input }, all);
    if (problem) throw new ConflictException(problem);
    const [r] = await this.db.insert(signageFolders).values(input).returning();
    return { id: r!.id, name: r!.name, parentId: r!.parentId };
  }

  async update(id: string, input: UpdateSignageFolderInput): Promise<SignageFolder> {
    const before = await this.one(id);
    const next = { id, name: input.name ?? before.name, parentId: input.parentId === undefined ? before.parentId : input.parentId };
    const problem = signageFolderProblem(next, await this.content.folders());
    if (problem) throw new ConflictException(problem);
    await this.db.update(signageFolders).set({ name: next.name, parentId: next.parentId }).where(eq(signageFolders.id, id));
    await this.content.markDirty();
    return next;
  }

  /** Only an empty folder that no playlist names: nothing is lost or silently taken off a screen. */
  async remove(id: string): Promise<void> {
    await this.one(id);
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
  }

  async checkExists(id: string | null): Promise<void> {
    if (id) await this.one(id);
  }

  async moveMedia(input: MoveSignageMediaInput): Promise<{ moved: number }> {
    await this.checkExists(input.folderId);
    const moved = await this.db.update(signageMedia).set({ folderId: input.folderId, updatedAt: new Date() }).where(inArray(signageMedia.id, input.mediaIds)).returning({ id: signageMedia.id });
    await this.content.markDirty();
    return { moved: moved.length };
  }
}
