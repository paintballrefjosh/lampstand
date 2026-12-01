/**
 * What `GET /propresenter/status` is showing. ProPresenter answers /v1/status/slide with `{current: {text}, next}` and
 * /v1/presentation/active with `{presentation: {id: {name}}}` (checked against 21.4.2); both are null when nothing is active.
 * The flatter forms (`text`, `name`) are still read in case another version sends them.
 */
export function propresenterNowShowing(status: { slide?: unknown; presentation?: unknown } | null | undefined): {
  presentation: string | null;
  /** null = no slide is showing; "" = the slide has no text. */
  slideText: string | null;
} {
  const slide = status?.slide as { current?: { text?: unknown; uuid?: unknown } | null; text?: unknown } | null | undefined;
  const p = status?.presentation as { name?: unknown; presentation?: { name?: unknown; id?: { name?: unknown } } | null } | null | undefined;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const current = slide?.current;
  // With nothing showing, ProPresenter may still send a `current` whose uuid is empty.
  const text = current && current.uuid !== "" ? str(current.text) : str(slide?.text);
  return { presentation: str(p?.presentation?.id?.name) || str(p?.presentation?.name) || str(p?.name) || null, slideText: text };
}
