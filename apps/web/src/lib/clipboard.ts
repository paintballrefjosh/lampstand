/**
 * Put text on the clipboard. The clipboard API only exists on HTTPS or localhost, so on a plain HTTP address the older
 * copy command is used, through a hidden text box.
 */
export async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through to the older way */
    }
  }
  const before = document.activeElement as HTMLElement | null;
  const box = document.createElement("textarea");
  box.value = text;
  box.setAttribute("readonly", "");
  box.style.position = "fixed";
  box.style.opacity = "0";
  // Inside an open dialog the focus trap would take the focus straight back from a box outside it.
  (before?.closest('[role="dialog"]') ?? document.body).appendChild(box);
  box.select();
  let done = false;
  try {
    done = document.execCommand("copy");
  } catch {
    done = false;
  }
  box.remove();
  before?.focus();
  return done;
}
