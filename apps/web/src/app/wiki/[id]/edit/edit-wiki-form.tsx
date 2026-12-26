"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import {
  WIKI_REVIEW_CHOICES,
  normaliseWikiAcl,
  type Attachment,
  type WikiConflict,
  type WikiPage,
  type WikiVisibility,
} from "@lampstand/shared";
import { WikiAccessCard } from "../../wiki-access-card";
import type { AclState } from "../../wiki-access-editor";
import { TagPicker } from "@/components/tag-picker";
import { type TagLike } from "@/components/tag-badge";
import { AttachmentList } from "@/components/attachment-list";
import { WikiBodyEditor, type WikiBodyEditorHandle } from "@/components/wiki-body-editor";
import { WikiLocationPicker, type WikiLocation } from "../../wiki-location-picker";

interface GroupBrief {
  id: string;
  name: string;
}

/**
 * Build the markdown snippet that embeds an attachment in the body. Images,
 * videos and audio render inline via the Markdown component's `img` override
 * (the `?t=` flag tells it which element to emit). Anything else — PDFs,
 * zips, plain text, JSON — has no inline preview, so we drop it as a plain
 * link the user can click in the rendered page.
 */
function attachmentSnippet(pageId: string, a: Attachment): string {
  const url = `/api/wiki/${pageId}/attachments/${a.id}`;
  const safeName = a.filename.replace(/[\[\]()]/g, "");
  if (a.contentType.startsWith("image/")) return `![${safeName}](${url})`;
  if (a.contentType.startsWith("video/")) return `![${safeName}](${url}?t=video)`;
  if (a.contentType.startsWith("audio/")) return `![${safeName}](${url}?t=audio)`;
  return `[${safeName}](${url})`;
}

export function EditWikiForm({
  page,
  initialAcl,
  groups,
  canManage,
}: {
  page: WikiPage;
  initialAcl: AclState;
  groups: GroupBrief[];
  /** The owner or a wiki admin: only they may change who can see the page and how often it is reviewed. */
  canManage: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [visibility, setVisibility] = useState<WikiVisibility>(page.visibility);
  const [acl, setAcl] = useState<AclState>(initialAcl);
  const [reviewInterval, setReviewInterval] = useState<number | null>(page.reviewIntervalDays ?? null);
  const [location, setLocation] = useState<WikiLocation>({
    parentId: page.parentId,
    parentFolderId: page.parentFolderId,
  });
  const [error, setError] = useState<string | null>(null);
  // The version this edit started from; saving is refused when the page has moved on. `conflict` is the newer version then.
  const [baseUpdatedAt, setBaseUpdatedAt] = useState(page.updatedAt);
  const [conflict, setConflict] = useState<string | null>(null);
  const [tags, setTags] = useState<TagLike[]>([]);
  const [body, setBody] = useState<string>(page.body);
  // Bumped after an editor-side upload so the AttachmentList re-fetches and
  // shows the file the user just dropped/pasted into the body.
  const [attachmentsVersion, setAttachmentsVersion] = useState(0);
  const editorRef = useRef<WikiBodyEditorHandle>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // Tags load lazily from the dedicated endpoint so the wiki update payload
  // doesn't have to carry them. The picker writes back immediately on change
  // (separate from the form's "Save changes") because tag assignments are
  // their own semantic operation.
  useEffect(() => {
    let canceled = false;
    void (async () => {
      const r = await fetch(`/api/tags/for/wiki_page/${page.id}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!r.ok || canceled) return;
      setTags((await r.json()) as TagLike[]);
    })();
    return () => {
      canceled = true;
    };
  }, [page.id]);

  async function saveTags(next: TagLike[]) {
    setTags(next);
    await fetch(`/api/tags/for/wiki_page/${page.id}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tagIds: next.map((t) => t.id) }),
    });
  }

  /**
   * Splice an attachment embed at the editor's current caret. AttachmentList's
   * "+ Insert" button drives this; the editor's own paste/drop path uses
   * uploadAttachment() below (which already inserts).
   */
  function insertAttachment(a: Attachment) {
    editorRef.current?.insertAtCaret(attachmentSnippet(page.id, a));
  }

  /**
   * onUpload bridge for the WikiBodyEditor — POSTs the file to the wiki's
   * attachments endpoint and returns the markdown snippet the editor splices
   * at the caret. Bumps `attachmentsVersion` so AttachmentList re-fetches and
   * shows the new file in its grid.
   */
  async function uploadAttachment(file: File): Promise<string | null> {
    const fd = new FormData();
    fd.append("file", file);
    const r = await fetch(`/api/wiki/${page.id}/attachments`, {
      method: "POST",
      body: fd,
      credentials: "same-origin",
    });
    if (!r.ok) return null;
    const a = (await r.json()) as Attachment;
    setAttachmentsVersion((v) => v + 1);
    return attachmentSnippet(page.id, a);
  }

  function submitForm() {
    formRef.current?.requestSubmit();
  }

  // "Replace it with mine": submit once the newer version is the base in state.
  const [replacing, setReplacing] = useState(false);
  useEffect(() => {
    if (!replacing) return;
    setReplacing(false);
    formRef.current?.requestSubmit();
  }, [replacing]);

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setConflict(null);
    const form = e.currentTarget;
    const data = new FormData(form);
    const title = String(data.get("title") ?? "").trim();
    const summary = String(data.get("summary") ?? "").trim();
    if (!title) {
      setError("Title is required.");
      return;
    }
    if (canManage && visibility === "group" && acl.length === 0) {
      setError("Restricted pages need at least one group.");
      return;
    }
    startTransition(async () => {
      const res = await fetch(`/api/wiki/${page.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title,
          body,
          expectedUpdatedAt: baseUpdatedAt,
          // An editor who is not the owner may change the text, not who can see the page or its review schedule.
          ...(canManage ? { visibility, acl: normaliseWikiAcl(visibility, acl), reviewIntervalDays: reviewInterval } : {}),
          summary: summary || undefined,
          parentId: location.parentId,
          parentFolderId: location.parentFolderId,
        }),
        credentials: "same-origin",
      });
      if (res.ok) {
        window.location.assign(`/wiki/${page.id}`);
        return;
      }
      const r = (await res.json().catch(() => ({}))) as { message?: string } & Partial<WikiConflict>;
      if (res.status === 409 && r.code === "wiki_page_changed" && r.updatedAt) {
        setConflict(r.updatedAt);
        return;
      }
      setError(r.message ?? `Save failed (${res.status})`);
    });
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} className="mt-6 grid gap-6 md:grid-cols-[16rem_1fr]">
      {/* Main column comes first in the DOM so mobile (single-column) stacking
          puts the fields ahead of Save/Cancel; md:order-first below pulls the
          menu column back to the left visually once the two-column grid kicks
          in. */}
      <div className="space-y-4">
        <label className="block">
          <span className="text-sm font-medium text-slate-700 dark:text-slate-300">Title</span>
          <input
            name="title"
            type="text"
            required
            maxLength={200}
            defaultValue={page.title}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-base dark:border-slate-700 dark:bg-slate-950"
          />
        </label>
        <WikiLocationPicker value={location} onChange={setLocation} excludePageId={page.id} />
        <div className="block">
          <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">
            Body
          </span>
          <WikiBodyEditor
            ref={editorRef}
            name="body"
            value={body}
            onChange={setBody}
            onUpload={uploadAttachment}
            onSubmitShortcut={submitForm}
            placeholder={"Start typing… use the toolbar above, or type '/' on a new line for blocks. Drop or paste images to upload."}
          />
        </div>
        <fieldset className="rounded-md border border-slate-300 p-4 dark:border-slate-800">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Attachments
          </legend>
          <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
            Drop a file into the editor to upload + embed in one step, or use the list below to
            manage existing files. The <strong>+</strong> button inserts an embed at your cursor.
          </p>
          {/* `key={attachmentsVersion}` remounts the list (and re-fetches) after
              an editor-side paste/drop upload so the new file appears here too. */}
          <AttachmentList
            key={attachmentsVersion}
            baseUrl={`/api/wiki/${page.id}/attachments`}
            canEdit
            layout="row"
            onInsert={insertAttachment}
            onUploaded={insertAttachment}
          />
        </fieldset>
      </div>
      {/* Menu column: save/cancel + the metadata fields that aren't the page
          body itself. Sticks in place on scroll (md:self-start keeps it from
          stretching to the row height, which is what lets sticky work) so
          it's always reachable while editing a long page. */}
      <aside className="space-y-4 md:sticky md:top-[calc(var(--header-h,0px)+1rem)] md:order-first md:max-h-[calc(100vh-var(--header-h,0px)-var(--footer-h,0px)-2rem)] md:self-start md:overflow-y-auto md:overflow-x-hidden">
        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={pending}
            className="rounded-md bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-60"
          >
            {pending ? "Saving…" : "Save changes"}
          </button>
          <a
            href={`/wiki/${page.id}`}
            className="text-sm text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
          >
            Cancel
          </a>
        </div>
        {conflict ? (
          <div
            role="alert"
            data-testid="wiki-conflict"
            className="space-y-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
          >
            <p className="font-medium">This page was changed while you were editing.</p>
            <p>
              Nothing has been saved and your text is still here. Look at the{" "}
              <a href={`/wiki/${page.id}`} target="_blank" rel="noreferrer" className="underline">
                current version
              </a>{" "}
              (opens a new tab) and copy over what you need. If you replace it, the other version stays in the page&apos;s history.
            </p>
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setBaseUpdatedAt(conflict);
                setReplacing(true);
              }}
              className="rounded-md border border-amber-400 px-2 py-1 text-sm font-medium hover:bg-amber-100 disabled:opacity-60 dark:border-amber-600 dark:hover:bg-amber-900"
            >
              Replace it with mine
            </button>
          </div>
        ) : null}
        {error ? (
          <p
            role="alert"
            className="rounded-md border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-700 dark:bg-rose-950 dark:text-rose-300"
          >
            {error}
          </p>
        ) : null}
        <label className="block">
          <span className="text-sm font-medium text-slate-700 dark:text-slate-300">
            Edit summary <span className="text-xs font-normal text-slate-500 dark:text-slate-400">(optional)</span>
          </span>
          <input
            name="summary"
            type="text"
            maxLength={500}
            placeholder="e.g. fix typo in step 3"
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
          />
        </label>
        <fieldset className="rounded-md border border-slate-300 p-4 dark:border-slate-800">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Tags
          </legend>
          <TagPicker value={tags} onChange={(next) => void saveTags(next)} />
        </fieldset>
        {canManage ? (
        <fieldset className="rounded-md border border-slate-300 p-4 dark:border-slate-800">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Keeping it up to date
          </legend>
          <label className="block text-sm">
            <span className="text-slate-700 dark:text-slate-300">Ask for a check</span>
            <select
              value={reviewInterval === null ? "" : String(reviewInterval)}
              onChange={(e) => setReviewInterval(e.target.value === "" ? null : Number(e.target.value))}
              data-testid="review-interval"
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
            >
              {WIKI_REVIEW_CHOICES.map((c) => (
                <option key={String(c.value)} value={c.value === null ? "" : String(c.value)}>
                  {c.label}
                </option>
              ))}
              {reviewInterval !== null && !WIKI_REVIEW_CHOICES.some((c) => c.value === reviewInterval) ? (
                <option value={String(reviewInterval)}>Every {reviewInterval} days</option>
              ) : null}
            </select>
          </label>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            You are told when nobody has edited or confirmed the page for this long.
          </p>
        </fieldset>
        ) : null}
        {/* A summary here; the two lists open in a dialog, where they have room for long group names. */}
        {canManage ? (
          <WikiAccessCard
            groups={groups}
            visibility={visibility}
            acl={acl}
            onApply={(v, a) => {
              setVisibility(v);
              setAcl(a);
            }}
          />
        ) : null}
      </aside>
    </form>
  );
}
